import { env } from "cloudflare:workers";
import { currentUser } from "../app/route";
import { initializeOnce } from "../../initialize-once.mjs";
import { validRequestOrigin } from "../../request-origin.mjs";
import { supportCategories, type SupportTicket } from "../../support-tickets";
import { normalizeWorkspaceLink } from "../../workspace-link";

async function hasPageLinkColumn() {
  const { results }: { results: { name: string }[] } = await env.DB.prepare("PRAGMA table_info(support_tickets)").all();
  return results.some(column => column.name === "page_link");
}

const setup = initializeOnce(async () => {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS support_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reporter_id INTEGER NOT NULL,
      reporter TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      workspace TEXT NOT NULL,
      page_link TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved')),
      assignee_id INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS support_tickets_reporter ON support_tickets(reporter_id, id DESC)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS support_tickets_status ON support_tickets(status, id DESC)"),
  ]);
  if (!await hasPageLinkColumn()) {
    try {
      await env.DB.prepare("ALTER TABLE support_tickets ADD COLUMN page_link TEXT NOT NULL DEFAULT ''").run();
    } catch (error) {
      // Another Worker instance may have upgraded the table at the same time.
      if (!await hasPageLinkColumn()) throw error;
    }
  }
});

const reply = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  const user = await currentUser(request);
  if (!user) return reply({ error: "Sign in required." }, 401);

  const params = new URL(request.url).searchParams;
  const queue = params.get("scope") === "queue";
  if (queue && user.role !== "admin") return reply({ error: "Administrator access required." }, 403);
  const page = Number(params.get("page") ?? 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) return reply({ error: "Invalid page." }, 400);
  const status = params.get("status") ?? "open";
  if (queue && !["open", "in_progress", "resolved"].includes(status)) {
    return reply({ error: "Invalid status." }, 400);
  }

  await setup();
  const pageSize = 20;
  const result = await env.DB.prepare(`
    SELECT t.id,t.title,t.description,t.category,t.workspace,t.page_link,t.status,t.reporter,
           t.assignee_id,t.created_at,u.name AS assignee
    FROM support_tickets t LEFT JOIN users u ON u.id=t.assignee_id
    WHERE ${queue ? "t.status=?" : "t.reporter_id=?"}
    ORDER BY t.id DESC LIMIT ? OFFSET ?
  `).bind(queue ? status : user.id, pageSize + 1, (page - 1) * pageSize).all<SupportTicket>();
  return reply({ tickets: result.results.slice(0, pageSize), hasMore: result.results.length > pageSize });
}

export async function POST(request: Request) {
  if (!validRequestOrigin(request)) return reply({ error: "Invalid request origin." }, 403);
  const user = await currentUser(request);
  if (!user) return reply({ error: "Sign in required." }, 401);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return reply({ error: "Invalid request." }, 400);

  if (body.action === "report") {
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const workspace = typeof body.workspace === "string" ? body.workspace.trim().slice(0, 80) : "";
    const pageLink = normalizeWorkspaceLink(body.pageLink);
    if (!supportCategories.includes(body.category) || !title || title.length > 120 ||
        !description || description.length > 4000) {
      return reply({ error: "Choose a category and enter a title and description within the form limits." }, 400);
    }
    if (body.pageLink !== undefined && !pageLink) {
      return reply({ error: "The source page link is invalid." }, 400);
    }
    await setup();
    const now = Date.now();
    const ticket = await env.DB.prepare(`
      INSERT INTO support_tickets(reporter_id,reporter,category,title,description,workspace,page_link,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?) RETURNING id
    `).bind(user.id, user.name, body.category, title, description, workspace, pageLink, now, now).first<{ id: number }>();
    return reply({ id: ticket?.id }, 201);
  }

  if (!["claim", "resolve", "release"].includes(body.action)) return reply({ error: "Unknown action." }, 400);
  if (user.role !== "admin") return reply({ error: "Administrator access required." }, 403);
  if (!Number.isSafeInteger(body.id) || body.id < 1) return reply({ error: "Invalid report ID." }, 400);

  await setup();
  const now = Date.now();
  const updates = {
    claim: () => env.DB.prepare(`UPDATE support_tickets SET status='in_progress',assignee_id=?,updated_at=?
      WHERE id=? AND status='open'`).bind(user.id, now, body.id).run(),
    resolve: () => env.DB.prepare(`UPDATE support_tickets SET status='resolved',updated_at=?
      WHERE id=? AND status='in_progress' AND assignee_id=?`).bind(now, body.id, user.id).run(),
    release: () => env.DB.prepare(`UPDATE support_tickets SET status='open',assignee_id=NULL,updated_at=?
      WHERE id=? AND status='in_progress' AND assignee_id=?`).bind(now, body.id, body.assigneeId).run(),
  };
  if (body.action === "release" && (!Number.isSafeInteger(body.assigneeId) || body.assigneeId < 1)) {
    return reply({ error: "Invalid assignee." }, 400);
  }
  const result = await updates[body.action as keyof typeof updates]();
  if (!result.meta.changes) return reply({ error: "That report has changed. Refresh the queue and try again." }, 409);
  return reply({ ok: true });
}

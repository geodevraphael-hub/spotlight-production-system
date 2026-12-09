"use client";

import { LifeBuoy, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { supportCategories, supportStatuses, type SupportTicket } from "./support-tickets";
import "./support-center.css";

type View = "report" | "mine" | "queue";
type TicketPage = { tickets: SupportTicket[]; hasMore: boolean };

async function supportRequest(path: string, options?: RequestInit) {
  const response = await fetch(`/api/support${path}`, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "Support could not be reached. Please try again.");
  return data;
}

export default function SupportCenter({ userId, isAdmin, pageLink }: {
  userId: number;
  isAdmin: boolean;
  pageLink: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [reportLink, setReportLink] = useState(pageLink);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("report");
  const [status, setStatus] = useState<SupportTicket["status"]>("open");
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [results, setResults] = useState<TicketPage | null>(null);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || view === "report") return;
    const controller = new AbortController();
    const query = new URLSearchParams({ scope: view, page: String(page), status });
    supportRequest(`?${query}`, { signal: controller.signal }).then(
      (data: TicketPage) => { if (!controller.signal.aborted) setResults(data); },
      (error: Error) => { if (!controller.signal.aborted) setLoadError(error.message); },
    );
    return () => controller.abort();
  }, [open, view, page, status, revision]);

  function clearResults() {
    setResults(null);
    setLoadError("");
    setActionError("");
  }

  function selectView(next: View) {
    clearResults();
    setNotice("");
    setPage(1);
    setView(next);
  }

  function refresh() {
    clearResults();
    setRevision(value => value + 1);
  }

  async function mutate(body: object, onSuccess: (data: { id?: number }) => void) {
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      const data = await supportRequest("", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      onSuccess(data);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The report could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  function openSupport() {
    const fields = formRef.current && new FormData(formRef.current);
    if (!fields?.get("title") && !fields?.get("description")) {
      setReportLink(pageLink);
    }
    selectView("report");
    setOpen(true);
    dialog.current?.showModal();
  }

  function submitReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    void mutate({ ...fields, action: "report", pageLink: reportLink }, ({ id }) => {
      form.reset();
      selectView("mine");
      setNotice(`Report #${id} submitted.`);
    });
  }

  function updateTicket(ticket: SupportTicket, action: "claim" | "resolve" | "release") {
    void mutate({ id: ticket.id, assigneeId: ticket.assignee_id, action }, () => {
      refresh();
      const messages = { claim: "assigned to you", resolve: "resolved", release: "returned to the open queue" };
      setNotice(`Report #${ticket.id} ${messages[action]}.`);
    });
  }

  return (
    <>
      <button type="button" className="text-button support-trigger" title="Report an issue"
        aria-label="Report an issue" aria-haspopup="dialog"
        onClick={openSupport}>
        <LifeBuoy size={20} aria-hidden="true" />
      </button>
      <dialog ref={dialog} className="support-dialog" aria-labelledby="support-title"
        onCancel={event => { if (busy) event.preventDefault(); }}
        onClose={() => setOpen(false)}>
        <header className="support-heading">
          <h2 id="support-title">Support</h2>
          <button type="button" className="text-button support-trigger" aria-label="Close support" disabled={busy}
            onClick={() => dialog.current?.close()}><X size={20} aria-hidden="true" /></button>
        </header>
        <nav className="support-views" aria-label="Support views">
          <button type="button" aria-pressed={view === "report"} disabled={busy} onClick={() => { if (view !== "report") selectView("report"); }}>Report an issue</button>
          <button type="button" aria-pressed={view === "mine"} disabled={busy} onClick={() => { if (view !== "mine") selectView("mine"); }}>My reports</button>
          {isAdmin && <button type="button" aria-pressed={view === "queue"} disabled={busy} onClick={() => { if (view !== "queue") selectView("queue"); }}>Team queue</button>}
        </nav>
        {notice && <p className="support-notice" role="status">{notice}</p>}
        {actionError && <p className="support-error" role="alert">{actionError}</p>}
        <form ref={formRef} className="support-form" hidden={view !== "report"} onSubmit={submitReport}>
          <a className="support-page-link" href={reportLink} target="_blank" rel="noopener noreferrer">Source page link</a>
          <label>Category
            <select name="category" defaultValue="Bug">
              {supportCategories.map(category => <option key={category}>{category}</option>)}
            </select>
          </label>
          <label>Title<input name="title" required maxLength={120} /></label>
          <label>Description
            <textarea name="description" required maxLength={4000} rows={5}
              placeholder="Tell us what happened, what you expected, and how to reproduce the issue." />
          </label>
          <button type="submit" className="primary-button" disabled={busy}>{busy ? "Submitting…" : "Submit report"}</button>
        </form>
        {view !== "report" && <section aria-label={view === "queue" ? "Team reports" : "Your reports"}>
          <div className="support-toolbar">
            {view === "queue" && <label>Status
              <select value={status} disabled={busy} onChange={event => {
                clearResults();
                setNotice("");
                setPage(1);
                setStatus(event.target.value as SupportTicket["status"]);
              }}>
                {Object.entries(supportStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>}
            <button type="button" className="text-button" disabled={busy} onClick={refresh}>Refresh</button>
          </div>
          {loadError && <p className="support-error" role="alert">{loadError}</p>}
          {!results && !loadError && <p role="status">Loading reports…</p>}
          {results?.tickets.length === 0 && <p>{view === "queue" ? "No reports on this page for the selected status." : "No reports on this page."}</p>}
          <ul className="support-list">
            {results?.tickets.map(ticket => <li key={ticket.id}>
              <h3>#{ticket.id} {ticket.title}</h3>
              <p className="support-meta">
                {[ticket.category, supportStatuses[ticket.status], !ticket.page_link && ticket.workspace,
                  view === "queue" && ticket.reporter, new Date(ticket.created_at).toLocaleDateString()]
                  .filter(Boolean).join(" · ")}
              </p>
              {ticket.page_link && <a className="support-page-link" href={ticket.page_link}
                target="_blank" rel="noopener noreferrer">Open source page</a>}
              <p className="support-description">{ticket.description}</p>
              {ticket.assignee && <p className="support-meta">Assigned to {ticket.assignee}</p>}
              {view === "queue" && ticket.status === "open" &&
                <button type="button" className="primary-button" disabled={busy} onClick={() => updateTicket(ticket, "claim")}>Claim and start</button>}
              {view === "queue" && ticket.status === "in_progress" && <div className="support-toolbar">
                {ticket.assignee_id === userId && <button type="button" className="primary-button" disabled={busy}
                  onClick={() => updateTicket(ticket, "resolve")}>Mark resolved</button>}
                <button type="button" className="text-button" disabled={busy} onClick={() => updateTicket(ticket, "release")}>Release to queue</button>
              </div>}
            </li>)}
          </ul>
          {(page > 1 || results?.hasMore) && <div className="support-toolbar">
            <button type="button" className="text-button" disabled={busy || page === 1}
              onClick={() => { clearResults(); setPage(page - 1); }}>Previous</button>
            <span>Page {page}</span>
            <button type="button" className="text-button" disabled={busy || !results?.hasMore}
              onClick={() => { clearResults(); setPage(page + 1); }}>Next</button>
          </div>}
        </section>}
      </dialog>
    </>
  );
}

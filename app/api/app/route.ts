import {compactInventoryData,inventoryImage,restoreInventoryImages} from '../../inventory-images.mjs';
import {projectInventoryIds} from '../../project-inventory.mjs';
import {locationProgress} from '../../location-progress.mjs';
import {after} from 'next/server';
import {readDictionaries,mutateDictionary} from '../../dictionary-store.mjs';
import { env } from "cloudflare:workers";
import {sharedReport,setupReports} from '../../report-store.mjs';
import {assignPoleGps,submitPoleGps} from '../../pole-verification.mjs';
import {populateLocations} from '../../automatic-location.mjs';
import { auditedDatabase } from '../../activity-audit.mjs';
import { setupOperations, enqueue, deliverJobs, type DeliveryContext } from '../../operations-store';
import {connectivityKind,queueConnectivityTest,sendConnectivityTest} from '../../whatsapp-connectivity.mjs';
import {utilityDispatcher,utilityFlight,utilityKind,utilityPreview,utilityReminder} from '../../whatsapp-utility.mjs';
import { validCoordinates, dayKey } from '../../operations-rules.mjs';
import {setupBillboardRegister,registerProjectImport,billboardRegisterQuality} from '../../billboard-register.mjs';
import {registerAudit,registerAuditDetail,decideRegisterMatch} from '../../register-audit.mjs';
import {previewRegisterMerge,mergeRegisterMatch} from '../../register-merge.mjs';
import {faceVerificationSchema,adminFaceVerification,assignFaceVerification,cancelFaceVerification,fieldFaceVerifications,submitFaceVerification,faceVerificationPhoto} from '../../face-verification.mjs';
import {projectDates,projectDatesTable,insertProjectDates,updateProjectDates} from '../../project-dates.mjs';
import {otherActiveFlights,billboardFlightHistory} from '../../flight-occupancy.mjs';
import {setupProjectTimeline,timelineFields,timelineJoins} from '../../project-timeline.mjs';
import {validRequestOrigin} from '../../request-origin.mjs';
import {setupCampaignTools} from '../../campaign-store.mjs';
import { initializeOnce } from '../../initialize-once.mjs';
import { parseSmsAcknowledgement } from '../../sms-provider.mjs';
import { planningWorkspace, savePlanningWorkspace } from '../../planning-store.mjs';
import { readLocationEvidence, readInventoryGeography, enrichLocation,setupLocationEvidence } from '../../location-evidence.mjs';
import { bulkInventoryEdit } from '../../inventory-bulk.mjs';
import { validateRegisterFields } from '../../asset-register.mjs';
import { assetBookings } from '../../asset-booking.mjs';
import { centralInventory } from '../../central-map.mjs';
import { assignCentralInventory } from '../../central-assignment.mjs';
import { removeProjectInventory, inventoryMembershipBackfill } from '../../project-removal.mjs';
import { validateSharedLampposts } from '../../shared-lampposts.mjs';

type User = { id: number; name: string; email: string; role: string };

const encoder = new TextEncoder();

async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function passwordHash(password: string, salt: string) {
  let value = `${salt}:${password}`;
  for (let index = 0; index < 12000; index += 1) value = await digest(value);
  return `${salt}:${value}`;
}

function shareCode() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

function splitContacts(value: string) {
  return String(value ?? "")
    .split(/[,\n;]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function whatsappDigits(phone: string) {
  const digits = phone.replace(/[^\d]/g, "");
  if (digits.startsWith("0") && digits.length >= 10) return `255${digits.slice(1)}`;
  if (digits.length === 9) return `255${digits}`;
  return digits;
}

function smsDigits(phone: string) {
  const digits = phone.replace(/[^\d]/g, "");
  if (digits.startsWith("0") && digits.length >= 10) return `255${digits.slice(1)}`;
  if (digits.length === 9) return `255${digits}`;
  return digits;
}

function runtimeSecret(name: string) {
  const workerValue = (env as Record<string, unknown>)[name];
  if (workerValue !== undefined && workerValue !== null) return String(workerValue);
  const nodeProcess = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return nodeProcess?.env?.[name] ?? "";
}

function parseProviderResponse(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

async function sendWhatChimpText(to: string, message: string) {
  const apiToken = runtimeSecret("WHATCHIMP_API_TOKEN");
  const phoneNumberId = runtimeSecret("WHATCHIMP_PHONE_NUMBER_ID") || runtimeSecret("WHATSAPP_PHONE_NUMBER_ID");
  const recipient = whatsappDigits(to);
  if (!apiToken || !phoneNumberId || !recipient) {
    return { phone: to, sent: false, skipped: true, provider: "whatchimp" };
  }
  try {
    const response = await fetch("https://app.whatchimp.com/api/v1/whatsapp/send", {
      signal: AbortSignal.timeout(25000),
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        apiToken,
        phone_number_id: phoneNumberId,
        phone_number: recipient,
        message,
      }),
    });
    const text = await response.text();
    const providerResponse = parseProviderResponse(text);
    const sent = response.ok && String(providerResponse.status ?? "") === "1";
    return { phone: to, sent, provider: "whatchimp", status: response.status, response: providerResponse };
  } catch (error) {
    return { phone: to, sent: false, provider: "whatchimp", error: error instanceof Error ? error.message : String(error) };
  }
}

async function sendMetaTemplateText(to: string, message: string) {
  const accessToken = runtimeSecret("WHATSAPP_ACCESS_TOKEN");
  const phoneNumberId = runtimeSecret("WHATSAPP_PHONE_NUMBER_ID");
  const templateName = runtimeSecret("WHATSAPP_TEMPLATE_NAME") || "spotlight_system_notification";
  const templateLanguage = runtimeSecret("WHATSAPP_TEMPLATE_LANGUAGE") || "en_US";
  const recipient = whatsappDigits(to);
  if (!accessToken || !phoneNumberId || !recipient || !templateName) {
    return { phone: to, sent: false, skipped: true, provider: "meta-template" };
  }
  try {
    const response = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      signal: AbortSignal.timeout(25000),
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: recipient,
        type: "template",
        template: {
          name: templateName,
          language: { code: templateLanguage },
          components: [{
            type: "body",
            parameters: [
              { type: "text", text: "the selected billboard" },
              { type: "text", text: message.slice(0, 900) },
            ],
          }],
        },
      }),
    });
    const text = await response.text();
    if (!response.ok) {
      const code = Number(parseProviderResponse(text)?.error?.code);
      return { phone: to, sent: false, provider: "meta-template", error: text,
        permanent: [10,100,190,200,131005,131008,131009,132001,133010].includes(code) };
    }
    const parsed = parseProviderResponse(text);
    const providerId = parsed?.messages?.[0]?.id;
    return { phone: to, sent: Boolean(providerId), provider: "meta-template", providerId, response: parsed,
      ...(!providerId ? {error:'Meta returned no message acknowledgement',ambiguous:true} : {}) };
  } catch (error) {
    return { phone: to, sent: false, provider: "meta-template", error: error instanceof Error ? error.message : String(error) };
  }
}

async function sendWhatChimpMedia(to: string, mediaUrl: string, caption: string, mediaType = "image") {
  const apiToken = runtimeSecret("WHATCHIMP_API_TOKEN");
  const phoneNumberId = runtimeSecret("WHATCHIMP_PHONE_NUMBER_ID") || runtimeSecret("WHATSAPP_PHONE_NUMBER_ID");
  const recipient = whatsappDigits(to);
  if (!apiToken || !phoneNumberId || !recipient || !mediaUrl) {
    return { phone: to, sent: false, skipped: true, provider: "whatchimp" };
  }
  try {
    const response = await fetch("https://app.whatchimp.com/api/v1/whatsapp/send/file", {
      signal: AbortSignal.timeout(25000),
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        apiToken,
        phone_number_id: phoneNumberId,
        phone_number: recipient,
        media_url: mediaUrl,
        media_type: mediaType,
        media_caption_text: caption,
      }),
    });
    const text = await response.text();
    const providerResponse = parseProviderResponse(text);
    const sent = response.ok && String(providerResponse.status ?? "") === "1";
    return { phone: to, sent, provider: "whatchimp", status: response.status, response: providerResponse };
  } catch (error) {
    return { phone: to, sent: false, provider: "whatchimp", error: error instanceof Error ? error.message : String(error) };
  }
}

async function rawWhatsAppText(to: string, message: string, options: { previewUrl?: boolean } = {}) {
  const useWhatChimp = Boolean(runtimeSecret("WHATCHIMP_API_TOKEN")) || runtimeSecret("WHATSAPP_PROVIDER").toLowerCase() === "whatchimp";
  let whatChimpResult: Awaited<ReturnType<typeof sendWhatChimpText>> | null = null;
  if (useWhatChimp) {
    whatChimpResult = await sendWhatChimpText(to, message);
    if (whatChimpResult.sent) return whatChimpResult;
  }
  const templateResult = await sendMetaTemplateText(to, message);
  if (templateResult.sent || !templateResult.skipped) return templateResult;
  if (whatChimpResult && !whatChimpResult.skipped) return whatChimpResult;
  const accessToken = runtimeSecret("WHATSAPP_ACCESS_TOKEN");
  const phoneNumberId = runtimeSecret("WHATSAPP_PHONE_NUMBER_ID");
  const recipient = whatsappDigits(to);
  if (!accessToken || !phoneNumberId || !recipient) {
    return { phone: to, sent: false, skipped: true, provider: "meta" };
  }
  try {
    const response = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      signal: AbortSignal.timeout(25000),
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: recipient,
        type: "text",
        text: { preview_url: Boolean(options.previewUrl), body: message },
      }),
    });
    if (!response.ok) {
      return { phone: to, sent: false, provider: "meta", error: await response.text() };
    }
    return { phone: to, sent: true, provider: "meta", response: parseProviderResponse(await response.text()) };
  } catch (error) {
    return { phone: to, sent: false, provider: "meta", error: error instanceof Error ? error.message : String(error) };
  }
}

async function sendWhatsAppMedia(to: string, mediaUrl: string, caption: string, mediaType = "image") {
  const useWhatChimp = Boolean(runtimeSecret("WHATCHIMP_API_TOKEN")) || runtimeSecret("WHATSAPP_PROVIDER").toLowerCase() === "whatchimp";
  let whatChimpResult: Awaited<ReturnType<typeof sendWhatChimpMedia>> | null = null;
  if (useWhatChimp) {
    whatChimpResult = await sendWhatChimpMedia(to, mediaUrl, caption, mediaType);
    if (whatChimpResult.sent) return whatChimpResult;
  }
  const templateResult = await sendMetaTemplateText(to, `${caption}\nImage: ${mediaUrl}`);
  if (templateResult.sent || !templateResult.skipped) return templateResult;
  if (whatChimpResult && !whatChimpResult.skipped) return whatChimpResult;
  const accessToken = runtimeSecret("WHATSAPP_ACCESS_TOKEN");
  const phoneNumberId = runtimeSecret("WHATSAPP_PHONE_NUMBER_ID");
  const recipient = whatsappDigits(to);
  if (!accessToken || !phoneNumberId || !recipient || !mediaUrl) {
    return { phone: to, sent: false, skipped: true, provider: "meta" };
  }
  try {
    const response = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      signal: AbortSignal.timeout(25000),
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: recipient,
        type: "image",
        image: { link: mediaUrl, caption },
      }),
    });
    const text = await response.text();
    if (!response.ok) {
      return { phone: to, sent: false, provider: "meta", error: text };
    }
    return { phone: to, sent: true, provider: "meta", response: parseProviderResponse(text) };
  } catch (error) {
    return { phone: to, sent: false, provider: "meta", error: error instanceof Error ? error.message : String(error) };
  }
}

async function rawSmsText(to: string, message: string) {
  const user = runtimeSecret("MSHASTRA_USER");
  const password = runtimeSecret("MSHASTRA_PASSWORD");
  const senderId = runtimeSecret("MSHASTRA_SENDER_ID") || "Spotlight";
  const countryCode = runtimeSecret("MSHASTRA_COUNTRY_CODE") || "255";
  const recipient = smsDigits(to);
  if (!user || !password || !recipient) {
    return { phone: to, sent: false, skipped: true, provider:'mshastra', error:'SMS credentials or recipient are missing' };
  }
  const params = new URLSearchParams({
    user,
    pwd: password,
    senderid: senderId,
    mobileno: recipient,
    msgtext: message,
    CountryCode: countryCode,
  });
  try {
    const response = await fetch(`https://mshastra.com/sendurl.aspx?${params.toString()}`, {signal:AbortSignal.timeout(25000)});
    const text = await response.text();
    return { phone: to, ...parseSmsAcknowledgement(response.status,text,recipient) };
  } catch (error) {
    return { phone: to, sent: false, provider:'mshastra', error: error instanceof Error ? error.message : String(error) };
  }
}

async function rawResendEmail(to: string[], subject: string, html: string) {
  const apiKey = runtimeSecret("RESEND_API_KEY");
  if (!apiKey || !to.length) return { sent: 0, skipped: true };
  const response = await fetch("https://api.resend.com/emails", {
    signal: AbortSignal.timeout(25000),
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: "Spotlight Billboard 360 <notifications@spotlight.co.tz>",
      to,
      subject,
      html,
    }),
  });
  const text = await response.text();
  if (!response.ok) return { sent: 0, error: text };
  let providerId = "";
  try {
    providerId = String(JSON.parse(text)?.id ?? "");
  } catch {
    providerId = "";
  }
  return { sent: to.length, providerId, response: text };
}

async function sendWhatsAppUtility(subject: string, phones: string[], payload: ReturnType<typeof utilityFlight> | ReturnType<typeof utilityReminder>, context: DeliveryContext) {
  const message=utilityPreview(payload);
  return Promise.all([...new Set(phones.map(whatsappDigits).filter(Boolean))]
    .map(phone=>enqueue('whatsapp',phone,subject,{...payload,message},context)));
}
async function utilityBillboardPhoto(projectId: number, inventoryId: number) {
  if(!Number.isSafeInteger(projectId)||projectId<1||!Number.isSafeInteger(inventoryId)||inventoryId<1)return '';
  const row=await env.DB.prepare(`SELECT json_extract(i.data,'$.photoUrl') photo, json_extract(i.data,'$.photoOriginalUrl') original
    FROM inventory i WHERE i.id=? AND i.id IN (${projectInventoryIds})`)
    .bind(inventoryId,projectId,projectId).first<{photo:string|null;original:string|null}>();
  for(const value of [row?.photo,row?.original]){
    if(value?.startsWith('data:image/'))return value;
    if(!value?.startsWith('/api/app?action=shared-lamppost-photo&'))continue;
    const photoUrl=new URL(value,'https://spotlight.co.tz');
    const id=Number(photoUrl.searchParams.get('id'));
    if(!Number.isSafeInteger(id)||id<1||Number(photoUrl.searchParams.get('assetId'))!==inventoryId)continue;
    const shared=await env.DB.prepare(`SELECT photo_data FROM shared_lamppost_photos
      WHERE id=? AND project_id=? AND EXISTS(SELECT 1 FROM json_each(asset_ids) WHERE value=?)`)
      .bind(id,projectId,inventoryId).first<{photo_data:string}>();
    if(shared?.photo_data)return shared.photo_data;
  }
  return '';
}
async function sendSmsText(to: string, message: string, context: DeliveryContext = {}) {
  return enqueue('sms',smsDigits(to),'SMS notification',{message},context);
}
async function sendResendEmail(to: string[], subject: string, html: string, context: DeliveryContext = {}) {
  for (const recipient of [...new Set(to.map(value => value.trim().toLowerCase()).filter(Boolean))]) await enqueue('email',recipient,subject,{html},context);
  return {sent:0,queued:to.length,skipped:!to.length};
}
export async function processNotifications() {
  const utility=utilityDispatcher({token:runtimeSecret('WHATSAPP_ACCESS_TOKEN'),loadPhoto:utilityBillboardPhoto});
  return deliverJobs(job => job.channel === 'email' ? rawResendEmail([job.recipient],job.subject,job.payload.html) : job.channel === 'sms' ? rawSmsText(job.recipient,job.payload.message)
    : job.payload?.kind===connectivityKind ? sendConnectivityTest(job,runtimeSecret('WHATSAPP_ACCESS_TOKEN'))
    : job.payload?.kind===utilityKind ? utility(job) : rawWhatsAppText(job.recipient,job.payload.message,job.payload));
}

async function recordNotificationAudit(entry: {
  projectId: number;
  assetId?: number | null;
  notificationType: string;
  channel: string;
  recipients: string[];
  subject: string;
  status: string;
  providerId?: string;
  providerResponse?: unknown;
  createdBy?: number | null;
  createdAt?: number;
}) {
  await env.DB.prepare(`
    INSERT INTO notification_audit
      (project_id,asset_id,notification_type,channel,recipients,recipient_count,subject,status,provider_id,provider_response,created_by,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    entry.projectId,
    entry.assetId ?? null,
    entry.notificationType,
    entry.channel,
    entry.recipients.join(","),
    entry.recipients.length,
    entry.subject,
    JSON.stringify(entry.providerResponse ?? {}).includes('"queued":') ? 'queued' : entry.status,
    entry.providerId ?? "",
    JSON.stringify(entry.providerResponse ?? {}),
    entry.createdBy ?? null,
    entry.createdAt ?? Date.now(),
  ).run();
}

function normalizedFlightStatus(stage: string, requestedStatus: string) {
  if (requestedStatus === "deflighted" || stage === "removed") return "deflighted";
  if (stage === "flighted") return "flighted";
  if (requestedStatus === "flighted") return "flighted";
  return "unflighted";
}

function cookieToken(request: Request) {
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  return bearer ?? request.headers.get("cookie")?.match(/kmk_session=([^;]+)/)?.[1] ?? "";
}

const setup = initializeOnce(async () => {
  const db = env.DB;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'planner', created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS inventory (id INTEGER PRIMARY KEY AUTOINCREMENT, source_id INTEGER, data TEXT NOT NULL, latitude REAL NOT NULL, longitude REAL NOT NULL, created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS inventory_projects (inventory_id INTEGER NOT NULL, project_id INTEGER NOT NULL, assigned_by INTEGER, assigned_at INTEGER NOT NULL, PRIMARY KEY(inventory_id,project_id))"),
    db.prepare("CREATE TABLE IF NOT EXISTS shared_lamppost_photos (id INTEGER PRIMARY KEY AUTOINCREMENT,project_id INTEGER NOT NULL,photo_data TEXT NOT NULL,asset_ids TEXT NOT NULL,request_id TEXT NOT NULL UNIQUE,created_by INTEGER NOT NULL,created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS project_removal_requests (request_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, payload TEXT NOT NULL, result TEXT NOT NULL, created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS central_assignment_requests (request_id TEXT PRIMARY KEY,user_id INTEGER NOT NULL,payload TEXT NOT NULL,result TEXT NOT NULL,created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS plans (user_id INTEGER PRIMARY KEY, data TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, project_type TEXT NOT NULL, share_token TEXT NOT NULL UNIQUE, share_code TEXT NOT NULL DEFAULT '', share_protected INTEGER NOT NULL DEFAULT 1, created_by INTEGER NOT NULL, created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS project_users (project_id INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY(project_id,user_id))"),
    db.prepare("CREATE TABLE IF NOT EXISTS campaign_plans (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, user_id INTEGER NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS user_groups (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_by INTEGER NOT NULL, created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS user_group_members (group_id INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY(group_id, user_id))"),
    db.prepare("CREATE TABLE IF NOT EXISTS missions (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL DEFAULT 1, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', config TEXT NOT NULL DEFAULT '{}', boundary_id INTEGER, assigned_users TEXT NOT NULL DEFAULT '[]', assigned_groups TEXT NOT NULL DEFAULT '[]', created_by INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS field_collections (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL DEFAULT 1, mission_id INTEGER NOT NULL, user_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', data TEXT NOT NULL, latitude REAL NOT NULL, longitude REAL NOT NULL, accuracy REAL DEFAULT 0, validated_by INTEGER, validated_at INTEGER, created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS field_photos (id INTEGER PRIMARY KEY AUTOINCREMENT, collection_id INTEGER NOT NULL, photo_type TEXT NOT NULL DEFAULT 'billboard', photo_data TEXT NOT NULL, caption TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS admin_boundaries (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, boundary_type TEXT NOT NULL DEFAULT 'mainland', geojson TEXT NOT NULL, levels TEXT NOT NULL DEFAULT '[]', uploaded_by INTEGER NOT NULL, created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS project_contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL, emails TEXT NOT NULL DEFAULT '', phones TEXT NOT NULL DEFAULT '', is_default INTEGER NOT NULL DEFAULT 0, created_by INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS flight_schedules (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, asset_id INTEGER NOT NULL, stage TEXT NOT NULL DEFAULT 'design', flight_status TEXT NOT NULL DEFAULT 'unflighted', start_at INTEGER, end_at INTEGER, duration_days INTEGER NOT NULL DEFAULT 0, reminder_days INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', last_notified_at INTEGER, created_by INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(project_id, asset_id))"),
    db.prepare("CREATE TABLE IF NOT EXISTS notification_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL DEFAULT 0, asset_id INTEGER, notification_type TEXT NOT NULL, channel TEXT NOT NULL, recipients TEXT NOT NULL DEFAULT '', recipient_count INTEGER NOT NULL DEFAULT 0, subject TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', provider_id TEXT NOT NULL DEFAULT '', provider_response TEXT NOT NULL DEFAULT '{}', created_by INTEGER, created_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS validation_assignments (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, asset_id INTEGER NOT NULL, assigned_to INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'assigned', report TEXT NOT NULL DEFAULT '{}', assigned_by INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, completed_at INTEGER, UNIQUE(project_id, asset_id, assigned_to))"),
  ]);
  await db.batch([
    db.prepare("CREATE INDEX IF NOT EXISTS idx_validation_assignments_user_status ON validation_assignments(assigned_to,status)"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_validation_assignments_project_asset ON validation_assignments(project_id,asset_id)"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_notification_audit_project_created ON notification_audit(project_id,created_at)"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_notification_audit_type_channel ON notification_audit(notification_type,channel,created_at)"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_inventory_projects_project ON inventory_projects(project_id)"),
  ]);
  try {
    await db.prepare("ALTER TABLE projects ADD COLUMN share_code TEXT NOT NULL DEFAULT ''").run();
  } catch {
    // Existing databases already have this column.
  }
  try {
    await db.prepare("ALTER TABLE projects ADD COLUMN share_protected INTEGER NOT NULL DEFAULT 1").run();
  } catch {
    // Existing databases already have this column.
  }
  try {
    await db.prepare("ALTER TABLE missions ADD COLUMN project_id INTEGER NOT NULL DEFAULT 1").run();
  } catch {
    // Existing databases already have this column.
  }
  try {
    await db.prepare("ALTER TABLE field_collections ADD COLUMN project_id INTEGER NOT NULL DEFAULT 1").run();
  } catch {
    // Existing databases already have this column.
  }
  await setupLocationEvidence(db);
  await db.prepare(projectDatesTable).run();
  await setupProjectTimeline(db);
  await setupBillboardRegister(db);
  await db.batch(faceVerificationSchema(db));
  await setupReports(db);
  const count = await db.prepare("SELECT COUNT(*) AS total FROM users").first<{ total: number }>();
  if (!count?.total) {
    const salt = crypto.randomUUID();
    const hash = await passwordHash("ChangeMe123!", salt);
    await db.prepare("INSERT INTO users (name,email,password_hash,role,created_at) VALUES (?,?,?,?,?)")
      .bind("Spotlight Administrator", "admin@spotlight.local", hash, "admin", Date.now()).run();
  }
  const projectCount = await db.prepare("SELECT COUNT(*) AS total FROM projects").first<{ total: number }>();
  if (!projectCount?.total) {
    const admin = await db.prepare("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1").first<{ id: number }>();
    const token = crypto.randomUUID().replaceAll("-", "");
    const code = shareCode();
    const result = await db.prepare("INSERT INTO projects (name,project_type,share_token,share_code,created_by,created_at) VALUES (?,?,?,?,?,?)")
      .bind("Spotlight OOH", "Outdoor media", token, code, admin?.id ?? 1, Date.now()).run();
    await db.prepare("INSERT OR IGNORE INTO project_users (project_id,user_id) VALUES (?,?)")
      .bind(result.meta.last_row_id, admin?.id ?? 1).run();
  }
  const projects = await db.prepare("SELECT id FROM projects WHERE share_code='' OR share_code IS NULL").all<{ id: number }>();
  for (const project of projects.results) {
    await db.prepare("UPDATE projects SET share_code=? WHERE id=?").bind(shareCode(), project.id).run();
  }
  await db.prepare("UPDATE field_collections SET project_id=COALESCE((SELECT project_id FROM missions WHERE missions.id=field_collections.mission_id), project_id, 1) WHERE project_id IS NOT COALESCE((SELECT project_id FROM missions WHERE missions.id=field_collections.mission_id), project_id, 1)").run();
  await db.prepare(inventoryMembershipBackfill).bind(Date.now()).run();
  await db.prepare("UPDATE flight_schedules SET flight_status='flighted' WHERE stage='flighted' AND flight_status!='flighted'").run();
  await db.prepare("UPDATE flight_schedules SET flight_status='deflighted' WHERE stage='removed' AND flight_status!='deflighted'").run();
  try {
    await db.prepare(`
      UPDATE inventory
      SET data=json_set(
        json_set(data,'$.flightStatus',COALESCE((SELECT flight_status FROM flight_schedules WHERE flight_schedules.project_id=COALESCE(json_extract(inventory.data,'$.projectId'),1) AND flight_schedules.asset_id=CAST(json_extract(inventory.data,'$.id') AS INTEGER)),'unflighted')),
        '$.flightExpiry',
        COALESCE((SELECT end_at FROM flight_schedules WHERE flight_schedules.project_id=COALESCE(json_extract(inventory.data,'$.projectId'),1) AND flight_schedules.asset_id=CAST(json_extract(inventory.data,'$.id') AS INTEGER)), '')
      )
      WHERE EXISTS (
        SELECT 1 FROM flight_schedules
        WHERE flight_schedules.project_id=COALESCE(json_extract(inventory.data,'$.projectId'),1)
        AND flight_schedules.asset_id=CAST(json_extract(inventory.data,'$.id') AS INTEGER)
      )
      AND (json_extract(data,'$.flightStatus') IS NOT COALESCE((SELECT flight_status FROM flight_schedules WHERE flight_schedules.project_id=COALESCE(json_extract(inventory.data,'$.projectId'),1) AND flight_schedules.asset_id=CAST(json_extract(inventory.data,'$.id') AS INTEGER)),'unflighted')
       OR json_extract(data,'$.flightExpiry') IS NOT COALESCE((SELECT end_at FROM flight_schedules WHERE flight_schedules.project_id=COALESCE(json_extract(inventory.data,'$.projectId'),1) AND flight_schedules.asset_id=CAST(json_extract(inventory.data,'$.id') AS INTEGER)),''))
    `).run();
  } catch {
    // Older runtimes without JSON mutation functions can still use flight_schedules directly.
  }
});

export function scheduleLocationEnrichment(){
  if(!runtimeSecret('LOCATIONIQ_KEY')||runtimeSecret('LOCATIONIQ_PAUSED_REASON'))return;
  after(async()=>{try{await populateLocations(env.DB,runtimeSecret('LOCATIONIQ_KEY'),'');}catch{console.error('Background location enrichment deferred to the durable queue.');}});
}

export async function currentUser(request: Request): Promise<User | null> {
  await setup();
  await setupOperations();
  const token = cookieToken(request);
  if (!token) return null;
  return (await env.DB.prepare(
    "SELECT u.id,u.name,u.email,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>?",
  ).bind(token, Date.now()).first<User>()) ?? null;
}

function json(data: unknown, status = 200, headers?: HeadersInit) {
  const responseHeaders = new Headers(headers);
  if(!responseHeaders.has("Cache-Control"))responseHeaders.set("Cache-Control","no-store");
  responseHeaders.set("Access-Control-Allow-Origin", "http://localhost");
  responseHeaders.set("Access-Control-Allow-Credentials", "true");
  responseHeaders.set("Vary", "Origin");
  return Response.json(data, { status, headers: responseHeaders });
}

function xmlEscape(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function excelDate(value?: number | null) {
  return value ? new Date(value).toISOString().slice(0, 10) : "";
}

function attrValue(item: any, keys: string[], fallback: unknown = "") {
  const attrs = item?.sourceAttributes ?? {};
  for (const key of keys) {
    const direct = item?.[key];
    if (direct !== undefined && direct !== null && String(direct).trim() !== "") return direct;
    const found = Object.entries(attrs).find(([attrKey]) => attrKey.trim().toLowerCase() === key.trim().toLowerCase());
    if (found && String(found[1] ?? "").trim() !== "") return found[1];
  }
  return fallback;
}

function billboardSpecificLocation(item: any) {
  return String(attrValue(item, ["SPECIFIC LOCATION", "specificLocation", "location"], item?.street || "the selected location")).trim();
}

function billboardDimension(item: any) {
  const height = attrValue(item, ["HEIGHT (M)", "height"], item?.height ?? "");
  const width = attrValue(item, ["WIDTH (M)", "width"], item?.width ?? "");
  if (height && width) return `${height} * ${width}`;
  return String(attrValue(item, ["TOTAL SQ.M /DURATION", "dimension", "format"], item?.areaSqm ? `${item.areaSqm} sq.m` : "not specified"));
}

function flightNotificationSubject(item: any) {
  return `Notification of Flight for Billboard at ${billboardSpecificLocation(item)} of Dimension ${billboardDimension(item)}`;
}

function flightNotificationHtml(items: any[], projectName: string, startAt: number | null, durationDays: number, endAt: number | null, note: string) {
  const first = items[0] ?? {};
  const location = billboardSpecificLocation(first);
  const dimension = billboardDimension(first);
  const durationText = durationDays ? `${durationDays} day(s)` : "an open duration";
  const expiryText = endAt ? new Date(endAt).toLocaleDateString("en-GB") : "a date to be confirmed";
  const rows = items.map((item) => `
    <tr>
      <td>${xmlEscape(billboardSpecificLocation(item))}</td>
      <td>${xmlEscape(billboardDimension(item))}</td>
      <td>${xmlEscape(item.vendor || item.owner || "UNKNOWN")}</td>
      <td>${xmlEscape(`${item.district || ""}${item.from ? ` - ${item.from}` : ""}${item.to ? ` to ${item.to}` : ""}`.trim())}</td>
      <td>${xmlEscape(startAt ? new Date(startAt).toLocaleDateString("en-GB") : "Not set")}</td>
      <td>${xmlEscape(durationText)}</td>
      <td>${xmlEscape(expiryText)}</td>
    </tr>`).join("");
  return `
    <div style="font-family:Arial,sans-serif;color:#111827;font-size:14px;line-height:1.55">
      <h2 style="margin:0 0 14px;font-size:18px;color:#065f46">Notification of Flight for Billboard at ${xmlEscape(location)} of Dimension ${xmlEscape(dimension)}</h2>
      <p>Dear Team,</p>
      <p>Please be informed that the billboard at <strong>${xmlEscape(location)}</strong> has been successfully flighted. It is expected to stay for about <strong>${xmlEscape(durationText)}</strong> and expire on <strong>${xmlEscape(expiryText)}</strong>.</p>
      <p>The related project is <strong>${xmlEscape(projectName)}</strong>. Kindly take note of the flighting details below for your records and follow-up.</p>
      <table border="1" cellpadding="7" cellspacing="0" style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:13px;width:100%;max-width:980px">
        <thead style="background:#ecfdf5;color:#065f46">
          <tr>
            <th align="left">Specific Location</th>
            <th align="left">Dimension</th>
            <th align="left">Vendor</th>
            <th align="left">Route / Area</th>
            <th align="left">Flighted Date</th>
            <th align="left">Expected Duration</th>
            <th align="left">Expiry Date</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      ${note ? `<p><strong>Note:</strong> ${xmlEscape(note)}</p>` : ""}
      <p>Warm regards,<br/>Spotlight Billboard 360</p>
    </div>`;
}

function flightNotificationText(item: any, projectName: string, startAt: number | null, durationDays: number, endAt: number | null, note: string) {
  const location = billboardSpecificLocation(item);
  const dimension = billboardDimension(item);
  const durationText = durationDays ? `${durationDays} day(s)` : "an open duration";
  const expiryText = endAt ? new Date(endAt).toLocaleDateString("en-GB") : "a date to be confirmed";
  const flightedText = startAt ? new Date(startAt).toLocaleDateString("en-GB") : "Not set";
  const vendor = item.vendor || item.owner || "UNKNOWN";
  const route = `${item.district || ""}${item.from ? ` - ${item.from}` : ""}${item.to ? ` to ${item.to}` : ""}`.trim() || "Not recorded";
  return [
    `Notification of Flight for Billboard at ${location} of Dimension ${dimension}.`,
    `Please be informed that the billboard at ${location} has been successfully flighted.`,
    `Project: ${projectName}. Vendor: ${vendor}. Route/Area: ${route}.`,
    `Flighted date: ${flightedText}. Expected duration: ${durationText}. Expiry date: ${expiryText}.`,
    note ? `Note: ${note}.` : "",
    "Warm regards, Spotlight Billboard 360.",
  ].filter(Boolean).join(" ");
}

function reminderDaysText(remainingDays: number) {
  if (remainingDays > 1) return `expires in ${remainingDays} days`;
  if (remainingDays === 1) return "expires tomorrow";
  if (remainingDays === 0) return "expires today - deflighting is due today";
  if (remainingDays === -1) return "overdue by 1 day - exceeded the approved flight time";
  return `overdue by ${Math.abs(remainingDays)} days - exceeded the approved flight time`;
}

function expiryReminderHtml(items: any[], projectName: string) {
  const rows = items.map((item, index) => {
    const remainingDays = Number(item.remainingDays ?? 0);
    const expiryText = item.end_at ? new Date(Number(item.end_at)).toLocaleDateString("en-GB") : "Not set";
    return `
      <tr>
        <td>${index + 1}</td>
        <td>${xmlEscape(billboardSpecificLocation(item))}</td>
        <td>${xmlEscape(billboardDimension(item))}</td>
        <td>${xmlEscape(item.vendor || item.owner || "UNKNOWN")}</td>
        <td>${xmlEscape(`${item.district || ""}${item.from ? ` - ${item.from}` : ""}${item.to ? ` to ${item.to}` : ""}`.trim() || "Not recorded")}</td>
        <td>${xmlEscape(expiryText)}</td>
        <td><strong>${xmlEscape(reminderDaysText(remainingDays))}</strong></td>
      </tr>`;
  }).join("");
  const urgent = items.filter((item) => Number(item.remainingDays ?? 0) <= 0).length;
  return `
    <div style="font-family:Arial,sans-serif;color:#111827;font-size:14px;line-height:1.55">
      <h2 style="margin:0 0 14px;font-size:18px;color:#065f46">Billboard unflighting reminder - ${xmlEscape(projectName)}</h2>
      <p>Dear Team,</p>
      <p>Please be informed that the billboard(s) listed below are still marked as flighted and have reached, exceeded, or are approaching their expected deflighting date.</p>
      <p>${urgent ? `<strong>${urgent}</strong> billboard(s) are due now or have exceeded the approved flight time. ` : ""}Kindly arrange deflighting/removal where required and update the system to <strong>deflighted</strong> once completed.</p>
      <table border="1" cellpadding="7" cellspacing="0" style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:13px;width:100%;max-width:980px">
        <thead style="background:#ecfdf5;color:#065f46">
          <tr>
            <th align="left">SN</th>
            <th align="left">Specific Location</th>
            <th align="left">Dimension</th>
            <th align="left">Vendor</th>
            <th align="left">Route / Area</th>
            <th align="left">Expected Unflight Date</th>
            <th align="left">Expiry Status</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      <p>Warm regards,<br/>Spotlight Billboard 360</p>
    </div>`;
}

function expiryReminderText(items: any[], projectName: string) {
  const lines = items.slice(0, 12).map((item, index) => {
    const expiryText = item.end_at ? new Date(Number(item.end_at)).toLocaleDateString("en-GB") : "Not set";
    return `${index + 1}. ${billboardSpecificLocation(item)} (${billboardDimension(item)}) - ${reminderDaysText(Number(item.remainingDays ?? 0))}; unflight date: ${expiryText}`;
  });
  const extra = items.length > 12 ? ` Plus ${items.length - 12} more billboard(s).` : "";
  return [
    `Spotlight reminder: ${items.length} flighted billboard(s) in ${projectName} are due, overdue, or near due for deflighting.`,
    ...lines,
    `${extra}Please arrange deflighting/removal and update the system to deflighted once completed.`,
  ].filter(Boolean).join(" ");
}

async function runFlightExpiryReminderCheck(projectId = 0, createdBy: number | null = null) {
  const now = Date.now();
  const todayStart = new Date(`${dayKey(now)}T00:00:00+03:00`);
  const rows = await env.DB.prepare(`
    SELECT fs.*,p.name AS project_name,i.data AS asset_data
    FROM flight_schedules fs
    JOIN projects p ON p.id=fs.project_id
    LEFT JOIN inventory i ON CAST(json_extract(i.data,'$.id') AS INTEGER)=fs.asset_id
    LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=fs.project_id
    WHERE fs.flight_status='flighted'
      AND fs.end_at IS NOT NULL
      AND (?=0 OR fs.project_id=?)
      AND fs.end_at<=?+(MAX(COALESCE(fs.reminder_days,3),0)*86400000)
      AND (fs.last_notified_at IS NULL OR fs.last_notified_at<?)
      AND (i.id IS NULL OR ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=fs.project_id)
    ORDER BY fs.project_id ASC, fs.end_at ASC
  `).bind(projectId, projectId, now, todayStart.getTime()).all<any>();
  const due = (rows.results as any[]).map((row) => {
    const item = row.asset_data ? JSON.parse(row.asset_data) : { id: row.asset_id };
    const remainingDays = Math.round((Date.parse(dayKey(Number(row.end_at)))-Date.parse(dayKey(now)))/86400000);
    return {
      ...item,
      scheduleId: row.id,
      projectId: Number(row.project_id),
      projectName: row.project_name,
      end_at: row.end_at,
      start_at: row.start_at,
      duration_days: row.duration_days,
      remainingDays,
    };
  });

  if (!due.length) {
    return {
      sent: 0,
      projects: [],
      whatsapp: [],
      sms: [],
      email: { skipped: true },
      message: "No flighted billboards are due, overdue, or inside their configured reminder window.",
    };
  }

  const grouped = due.reduce<Record<number, any[]>>((acc, item) => {
    acc[item.projectId] = acc[item.projectId] || [];
    acc[item.projectId].push(item);
    return acc;
  }, {});
  const summaries: any[] = [];
  const allWhatsapp: any[] = [];
  const allSms: any[] = [];
  const emailResults: any[] = [];

  for (const [projectKey, items] of Object.entries(grouped)) {
    const currentProjectId = Number(projectKey);
    const contacts = await env.DB.prepare("SELECT * FROM project_contacts WHERE project_id IN (0, ?)").bind(currentProjectId).all<any>();
    const emails = [...new Set((contacts.results as any[]).flatMap((row) => splitContacts(row.emails)))];
    const phones = [...new Set((contacts.results as any[]).flatMap((row) => splitContacts(row.phones)))];
    const projectName = items[0]?.projectName ?? "project";
    const overdueCount = items.filter((item) => Number(item.remainingDays ?? 0) < 0).length;
    const dueTodayCount = items.filter((item) => Number(item.remainingDays ?? 0) === 0).length;
    const subject = overdueCount
      ? `Overdue billboard deflighting reminder - ${projectName} (${overdueCount} overdue)`
      : `Billboard deflighting reminder - ${projectName} (${dueTodayCount || items.length} due/near due)`;
    const message = expiryReminderText(items, projectName);
    const context = {projectId:currentProjectId,eventKey:`reminder:${currentProjectId}:${dayKey(now)}`};
    const reminderResult: any = await sendResendEmail(emails, subject, expiryReminderHtml(items, projectName),context);
    emailResults.push({ projectId: currentProjectId, result: reminderResult });
    await recordNotificationAudit({
      projectId: currentProjectId,
      assetId: null,
      notificationType: overdueCount ? "deflighting_overdue_reminder" : "expiry_reminder",
      channel: "email",
      recipients: emails,
      subject,
      status: reminderResult.error ? "failed" : reminderResult.skipped ? "skipped" : "sent",
      providerId: reminderResult.providerId,
      providerResponse: reminderResult,
      createdBy,
      createdAt: now,
    });
    const whatsapp = await sendWhatsAppUtility(subject,phones,utilityReminder(projectName,items.map(item=>({
      location:billboardSpecificLocation(item), days:Number(item.remainingDays),endAt:item.end_at,
    }))),context);
    allWhatsapp.push(...whatsapp.map((item) => ({ ...item, projectId: currentProjectId })));
    const sms = await Promise.all(phones.map(async (phone) => {
      const smsResult: any = await sendSmsText(phone, message,context);
      return { phone, api: smsResult };
    }));
    allSms.push(...sms.map((item) => ({ ...item, projectId: currentProjectId })));
    await recordNotificationAudit({
      projectId: currentProjectId,
      assetId: null,
      notificationType: overdueCount ? "deflighting_overdue_reminder" : "expiry_reminder",
      channel: "sms",
      recipients: phones,
      subject: `SMS ${subject}`,
      status: sms.some((item) => item.api?.sent) ? "sent" : sms.some((item) => item.api?.skipped) ? "skipped" : "failed",
      providerResponse: sms,
      createdBy,
      createdAt: now,
    });
    await env.DB.batch(items.map((row) => env.DB.prepare("UPDATE flight_schedules SET last_notified_at=? WHERE id=?").bind(now, row.scheduleId)));
    summaries.push({ projectId: currentProjectId, projectName, billboards: items.length, overdue: overdueCount, dueToday: dueTodayCount, contacts: { emails: emails.length, phones: phones.length } });
  }

  return {
    sent: due.length,
    projects: summaries,
    whatsapp: allWhatsapp,
    sms: allSms,
    email: emailResults,
    message: `${due.length} flighted billboard(s) are due, overdue, or inside their configured reminder window.`,
  };
}

function unflightNotificationSubject(item: any) {
  return `Notification of Deflighting for Billboard at ${billboardSpecificLocation(item)} of Dimension ${billboardDimension(item)}`;
}

function unflightNotificationHtml(items: any[], projectName: string, unflightedAt: number, note: string) {
  const rows = items.map((item) => `
    <tr>
      <td>${xmlEscape(billboardSpecificLocation(item))}</td>
      <td>${xmlEscape(billboardDimension(item))}</td>
      <td>${xmlEscape(item.vendor || item.owner || "UNKNOWN")}</td>
      <td>${xmlEscape(`${item.district || ""}${item.from ? ` - ${item.from}` : ""}${item.to ? ` to ${item.to}` : ""}`.trim() || "Not recorded")}</td>
      <td>${xmlEscape(new Date(unflightedAt).toLocaleDateString("en-GB"))}</td>
    </tr>`).join("");
  const first = items[0] ?? {};
  return `
    <div style="font-family:Arial,sans-serif;color:#111827;font-size:14px;line-height:1.55">
      <h2 style="margin:0 0 14px;font-size:18px;color:#065f46">${xmlEscape(unflightNotificationSubject(first))}</h2>
      <p>Dear Team,</p>
      <p>Please be informed that the billboard at <strong>${xmlEscape(billboardSpecificLocation(first))}</strong> has been successfully deflighted and marked as deflighted in the system.</p>
      <p>The related project is <strong>${xmlEscape(projectName)}</strong>. Kindly take note of the deflighting details below for your records and follow-up.</p>
      <table border="1" cellpadding="7" cellspacing="0" style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:13px;width:100%;max-width:980px">
        <thead style="background:#ecfdf5;color:#065f46">
          <tr>
            <th align="left">Specific Location</th>
            <th align="left">Dimension</th>
            <th align="left">Vendor</th>
            <th align="left">Route / Area</th>
            <th align="left">Deflighted Date</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      ${note ? `<p><strong>Note:</strong> ${xmlEscape(note)}</p>` : ""}
      <p>Warm regards,<br/>Spotlight Billboard 360</p>
    </div>`;
}

function unflightNotificationText(item: any, projectName: string, unflightedAt: number, note: string) {
  const location = billboardSpecificLocation(item);
  const dimension = billboardDimension(item);
  const vendor = item.vendor || item.owner || "UNKNOWN";
  const route = `${item.district || ""}${item.from ? ` - ${item.from}` : ""}${item.to ? ` to ${item.to}` : ""}`.trim() || "Not recorded";
  return [
    `Notification of Deflighting for Billboard at ${location} of Dimension ${dimension}.`,
    `Please be informed that the billboard at ${location} has been successfully deflighted and marked as deflighted in the system.`,
    `Project: ${projectName}. Vendor: ${vendor}. Route/Area: ${route}.`,
    `Deflighted date: ${new Date(unflightedAt).toLocaleDateString("en-GB")}.`,
    note ? `Note: ${note}.` : "",
    "Warm regards, Spotlight Billboard 360.",
  ].filter(Boolean).join(" ");
}

function excelColumnName(index: number) {
  let name = "";
  let value = index + 1;
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function excelColumnWidth(header: unknown) {
  const text = String(header ?? "").toUpperCase();
  if (["SN", "FACES"].includes(text)) return 42;
  if (text.includes("LATITUDE") || text.includes("LONGITUDE")) return 78;
  if (text.includes("DATE") || text.includes("START")) return 84;
  if (text.includes("COST") || text.includes("TOTAL") || text.includes("PRINTING") || text.includes("RENTAL") || text.includes("TRANSPORT")) return 98;
  if (text.includes("STATUS") || text.includes("APPROVAL") || text.includes("DELIVER")) return 118;
  if (text.includes("SPECIFIC") || text.includes("LOCATION") || text.includes("REMARK") || text.includes("COMMENT") || text.includes("REASON")) return 180;
  if (text.includes("TRAFFIC") || text.includes("ROAD")) return 145;
  if (text.includes("VENDOR") || text.includes("MATERIAL") || text.includes("ORIENTATION")) return 115;
  return 96;
}

function excelValueStyle(value: unknown, header: unknown, rowIndex: number, colIndex: number, sheetName: string) {
  const text = String(value ?? "").trim().toLowerCase();
  const heading = String(header ?? "").trim().toUpperCase();
  if (rowIndex === 0) return "Header";
  if (sheetName === "Summary" && colIndex === 0 && value) return "SummaryLabel";
  if (sheetName === "Summary" && colIndex === 1 && value) return "SummaryValue";
  if (text === "flighted" || text === "deflighted" || text === "received" || text === "approved" || text === "sent" || text === "complete") return "StatusGood";
  if (text === "ok" || text === "validated" || text === "selected") return "StatusGood";
  if (text === "pending" || text === "in progress" || text === "not started" || text === "unflighted") return "StatusPending";
  if (text === "expired" || text === "not received" || text === "not found" || text === "returned" || text === "rejected") return "StatusBad";
  if (text === "cxd" || text === "cancelled" || text === "canceled") return "StatusNeutral";
  if (heading.includes("COST") || heading === "TOTAL" || heading.includes("RENTAL") || heading.includes("PRINTING") || heading.includes("TRANSPORT")) return rowIndex % 2 ? "Currency" : "CurrencyAlt";
  if (heading.includes("DATE") || heading.includes("START")) return rowIndex % 2 ? "Date" : "DateAlt";
  if (typeof value === "number" && Number.isFinite(value)) return rowIndex % 2 ? "Number" : "NumberAlt";
  return rowIndex % 2 ? "Text" : "TextAlt";
}

function excelDataCell(value: unknown, header: unknown, styleId: string, formula = "") {
  const formulaAttr = formula ? ` ss:Formula="${xmlEscape(formula)}"` : "";
  const headerText = String(header ?? "").toUpperCase();
  if (typeof value === "number" && Number.isFinite(value)) {
    return `<Cell ss:StyleID="${styleId}"${formulaAttr}><Data ss:Type="Number">${value}</Data></Cell>`;
  }
  const text = String(value ?? "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(text) && (headerText.includes("DATE") || headerText.includes("START"))) {
    return `<Cell ss:StyleID="${styleId}"${formulaAttr}><Data ss:Type="DateTime">${text}T00:00:00.000</Data></Cell>`;
  }
  return `<Cell ss:StyleID="${styleId}"${formulaAttr}><Data ss:Type="String">${xmlEscape(value)}</Data></Cell>`;
}

function rowsToExcelSheet(name: string, rows: Array<Array<unknown>>, formulas: Record<string, string> = {}) {
  const colCount = Math.max(rows[0]?.length ?? 1, 1);
  const headers = rows[0] ?? [];
  const title = name === "Summary" ? "Spotlight Project Report" : name;
  const columns = Array.from({ length: colCount }, (_, index) => `<Column ss:AutoFitWidth="0" ss:Width="${excelColumnWidth(headers[index])}"/>`).join("");
  const titleRows = `
    <Row ss:Height="30"><Cell ss:MergeAcross="${Math.max(colCount - 1, 0)}" ss:StyleID="Title"><Data ss:Type="String">${xmlEscape(title)}</Data></Cell></Row>
    <Row ss:Height="22"><Cell ss:MergeAcross="${Math.max(colCount - 1, 0)}" ss:StyleID="Subtitle"><Data ss:Type="String">Generated ${new Date().toISOString().slice(0, 10)} · Clean operational workbook for planning, execution, cost and flighting review</Data></Cell></Row>
    <Row ss:Height="8"/>
  `;
  const body = rows.map((row, rowIndex) => {
    const cells = row.map((value, colIndex) => {
      const ref = `${rowIndex + 1}:${colIndex + 1}`;
      const style = excelValueStyle(value, headers[colIndex], rowIndex, colIndex, name);
      return excelDataCell(value, headers[colIndex], style, formulas[ref]);
    }).join("");
    return `<Row ss:AutoFitHeight="${rowIndex === 0 ? 0 : 1}"${rowIndex === 0 ? ' ss:Height="24"' : ""}>${cells}</Row>`;
  }).join("");
  const lastRow = Math.max(rows.length + 3, 4);
  const lastCol = excelColumnName(colCount - 1);
  return `<Worksheet ss:Name="${xmlEscape(name).slice(0, 31)}">
    <Table ss:ExpandedColumnCount="${colCount}" ss:ExpandedRowCount="${rows.length + 3}" x:FullColumns="1" x:FullRows="1">${columns}${titleRows}${body}</Table>
    <WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel">
      <PageSetup><Layout x:Orientation="Landscape"/><Header x:Margin="0.3"/><Footer x:Margin="0.3"/><PageMargins x:Bottom="0.45" x:Left="0.25" x:Right="0.25" x:Top="0.45"/></PageSetup>
      <FitToPage/><Print><FitWidth>1</FitWidth><FitHeight>0</FitHeight><ValidPrinterInfo/></Print>
      <FreezePanes/><FrozenNoSplit/><SplitHorizontal>4</SplitHorizontal><TopRowBottomPane>4</TopRowBottomPane><ActivePane>2</ActivePane>
      <DisplayGridlines>False</DisplayGridlines>
    </WorksheetOptions>
    <AutoFilter x:Range="R4C1:R${lastRow}C${colCount}" xmlns="urn:schemas-microsoft-com:office:excel"/>
  </Worksheet>`;
}

function excelWorkbook(sheets: string[]) {
  return `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Styles>
  <Style ss:ID="Default" ss:Name="Normal"><Alignment ss:Vertical="Center"/><Font ss:FontName="Calibri" ss:Size="10" ss:Color="#111827"/></Style>
  <Style ss:ID="Title"><Alignment ss:Vertical="Center"/><Font ss:FontName="Calibri" ss:Size="18" ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#064E3B" ss:Pattern="Solid"/></Style>
  <Style ss:ID="Subtitle"><Alignment ss:Vertical="Center"/><Font ss:FontName="Calibri" ss:Size="9" ss:Color="#D1FAE5"/><Interior ss:Color="#047857" ss:Pattern="Solid"/></Style>
  <Style ss:ID="Header"><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:WrapText="1"/><Font ss:FontName="Calibri" ss:Size="9" ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#0F766E" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="2" ss:Color="#064E3B"/></Borders></Style>
  <Style ss:ID="Text"><Alignment ss:Vertical="Center" ss:WrapText="1"/><Interior ss:Color="#FFFFFF" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E5E7EB"/></Borders></Style>
  <Style ss:ID="TextAlt"><Alignment ss:Vertical="Center" ss:WrapText="1"/><Interior ss:Color="#F8FAFC" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E5E7EB"/></Borders></Style>
  <Style ss:ID="Number"><Alignment ss:Horizontal="Right" ss:Vertical="Center"/><NumberFormat ss:Format="#,##0"/><Interior ss:Color="#FFFFFF" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E5E7EB"/></Borders></Style>
  <Style ss:ID="NumberAlt"><Alignment ss:Horizontal="Right" ss:Vertical="Center"/><NumberFormat ss:Format="#,##0"/><Interior ss:Color="#F8FAFC" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E5E7EB"/></Borders></Style>
  <Style ss:ID="Currency"><Alignment ss:Horizontal="Right" ss:Vertical="Center"/><NumberFormat ss:Format="#,##0"/><Interior ss:Color="#FFFFFF" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E5E7EB"/></Borders></Style>
  <Style ss:ID="CurrencyAlt"><Alignment ss:Horizontal="Right" ss:Vertical="Center"/><NumberFormat ss:Format="#,##0"/><Interior ss:Color="#F8FAFC" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E5E7EB"/></Borders></Style>
  <Style ss:ID="Date"><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><NumberFormat ss:Format="yyyy-mm-dd"/><Interior ss:Color="#FFFFFF" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E5E7EB"/></Borders></Style>
  <Style ss:ID="DateAlt"><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><NumberFormat ss:Format="yyyy-mm-dd"/><Interior ss:Color="#F8FAFC" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E5E7EB"/></Borders></Style>
  <Style ss:ID="StatusGood"><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Font ss:Bold="1" ss:Color="#065F46"/><Interior ss:Color="#D1FAE5" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#A7F3D0"/></Borders></Style>
  <Style ss:ID="StatusPending"><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Font ss:Bold="1" ss:Color="#92400E"/><Interior ss:Color="#FEF3C7" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FDE68A"/></Borders></Style>
  <Style ss:ID="StatusBad"><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Font ss:Bold="1" ss:Color="#7F1D1D"/><Interior ss:Color="#FEE2E2" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FECACA"/></Borders></Style>
  <Style ss:ID="StatusNeutral"><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Font ss:Bold="1" ss:Color="#374151"/><Interior ss:Color="#E5E7EB" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1D5DB"/></Borders></Style>
  <Style ss:ID="SummaryLabel"><Alignment ss:Vertical="Center"/><Font ss:Bold="1" ss:Color="#065F46"/><Interior ss:Color="#ECFDF5" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1FAE5"/></Borders></Style>
  <Style ss:ID="SummaryValue"><Alignment ss:Vertical="Center"/><Font ss:Bold="1" ss:Color="#111827"/><Interior ss:Color="#FFFFFF" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1FAE5"/></Borders></Style>
</Styles>
${sheets.join("\n")}
</Workbook>`;
}

function exportResponse(xml: string, filename: string) {
  return new Response(xml, {
    headers: {
      "Content-Type": "application/vnd.ms-excel; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}

function trackerRows(inventoryRows: any[], schedulesByAsset: Map<number, any>) {
  const executionHeader = [
    "SN", "REGION", "DISTRICT", "ROAD/STREET", "SPECIFIC LOCATION", "Traffic Visibility (From)", "Traffic Visibility (To)",
    "MEDIA TYPE", "MEDIA GROUP", "MATERIAL", "ORIENTATION", "HEIGHT (M)", "WIDTH (M)", "TOTAL SQ.M /DURATION", "INSTALLATION",
    "FACES", "VENDOR", "ARTWORK DELIVERY", "ARTWORK APPROVAL", "ARTWORK TO VENDOR", "PRINTING STATUS", "REMARKS FROM PRINTER",
    "REASONS FOR RE-PRINT", "COMMENT OF CHANGE", "DELIVERED TO DESTINATION", "FLIGHTING STATUS", "FLIGHT START", "END DATE", "REMAINING DAYS", "NOTE",
  ];
  const costHeader = [
    "SN", "REGION", "DISTRICT", "ROAD/STREET", "SPECIFIC LOCATION", "Traffic Visibility (From)", "Traffic Visibility (To)",
    "MEDIA TYPE", "MEDIA GROUP", "MATERIAL", "ORIENTATION", "HEIGHT (M)", "WIDTH (M)", "TOTAL SQ.M /DURATION", "INSTALLATION",
    "FACES", "VENDOR", "Latitude", "Longitude", "DURATION 1 MONTH", "RENTAL COST", "PRINTING", "FLIGHTING COST", "TRANSPORT COSTS", "TOTAL",
  ];
  const execFormulas: Record<string, string> = {};
  const costFormulas: Record<string, string> = {};
  const execution = [executionHeader];
  const cost = [costHeader];
  inventoryRows.forEach((item, index) => {
    const rowNumber = index + 2;
    const schedule = schedulesByAsset.get(Number(item.id));
    const endAt = schedule?.end_at ? Number(schedule.end_at) : null;
    const remaining = endAt ? Math.ceil((endAt - Date.now()) / 86400000) : "";
    const region = attrValue(item, ["REGION", "region"], "Zanzibar");
    const district = attrValue(item, ["DISTRICT", "district"], item.district);
    const road = attrValue(item, ["ROAD/STREET", "ROAD (From - To)", "road", "street"], item.street);
    const location = attrValue(item, ["SPECIFIC LOCATION", "specificLocation", "location"], item.street);
    const material = attrValue(item, ["MATERIAL", "material"], item.mediaType === "digital-screen" ? "MP4" : "Blockout");
    const installation = Number(attrValue(item, ["INSTALLATION", "installation"], item.lampPosts || 1)) || 1;
    const faces = Number(item.faces || attrValue(item, ["FACES", "faces"], 1)) || 1;
    execution.push([
      index + 1, region, district, road, location, item.from, item.to, attrValue(item, ["MEDIA TYPE", "mediaType"], item.mediaType ? item.mediaType : ""),
      attrValue(item, ["MEDIA GROUP", "mediaGroup"], "Billboard"), material, item.orientation || attrValue(item, ["ORIENTATION", "orientation"], ""),
      item.height || attrValue(item, ["HEIGHT (M)", "height"], ""), item.width || attrValue(item, ["WIDTH (M)", "width"], ""), item.areaSqm || "",
      installation, faces, item.vendor || item.owner || attrValue(item, ["VENDOR", "vendor"], "UNKNOWN"),
      attrValue(item, ["ARTWORK DELIVERY", "artworkDelivery"], "PENDING"), attrValue(item, ["ARTWORK APPROVAL", "artworkApproval"], "PENDING"),
      attrValue(item, ["ARTWORK TO VENDOR", "artworkToVendor"], "PENDING"), attrValue(item, ["PRINTING STATUS", "printingStatus"], "NOT STARTED"),
      attrValue(item, ["REMARKS FROM PRINTER", "printerRemarks"], ""), attrValue(item, ["REASONS FOR RE-PRINT", "reprintReason"], ""),
      attrValue(item, ["COMMENT OF CHANGE", "changeComment"], ""), attrValue(item, ["DELIVERED TO DESTINATION", "deliveredToDestination"], "PENDING"),
      schedule?.flight_status ?? "unflighted", excelDate(schedule?.start_at), excelDate(endAt), remaining, schedule?.note ?? "",
    ]);
    if (!item.areaSqm && Number(item.height) && Number(item.width)) execFormulas[`${rowNumber}:14`] = `=RC[-2]*RC[-1]`;
    cost.push([
      index + 1, region, district, road, location, item.from, item.to, attrValue(item, ["MEDIA TYPE", "mediaType"], item.mediaType ? item.mediaType : ""),
      attrValue(item, ["MEDIA GROUP", "mediaGroup"], "Billboard"), material, item.orientation || attrValue(item, ["ORIENTATION", "orientation"], ""),
      item.height || "", item.width || "", item.areaSqm || "", installation, faces, item.vendor || item.owner || "UNKNOWN", item.lat, item.lng,
      schedule?.duration_days ? Math.ceil(Number(schedule.duration_days) / 30) : 1, Number(item.rentalPrice || 0), Number(item.printingPrice || 0),
      Number(item.flightingPrice || 0), Number(item.transportPrice || 0), "",
    ]);
    if (!item.areaSqm && Number(item.height) && Number(item.width)) costFormulas[`${rowNumber}:14`] = `=RC[-2]*RC[-1]`;
    costFormulas[`${rowNumber}:22`] = `=RC[-8]*RC[-6]*15000`;
    costFormulas[`${rowNumber}:24`] = `=RC[-10]*RC[-8]*RC[-4]*3000`;
    costFormulas[`${rowNumber}:25`] = `=SUM(RC[-4]:RC[-1])`;
  });
  return { execution, cost, execFormulas, costFormulas };
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "http://localhost",
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      Vary: "Origin",
    },
  });
}

export async function GET(request: Request) {
  await setup();
  const url = new URL(request.url);
  const action = url.searchParams.get("action") ?? "me";
  if (action === "auto-flight-reminders" || action === 'process-notifications' || action==='populate-locations') {
    const configuredSecret = runtimeSecret("AUTOMATION_SECRET") || runtimeSecret("SESSION_SECRET");
    const suppliedSecret = request.headers.get("x-automation-secret") || url.searchParams.get("secret") || "";
    if (!configuredSecret || suppliedSecret !== configuredSecret) return json({ error: "Unauthorized" }, 401);
    if(action==='populate-locations')return json(await populateLocations(env.DB,runtimeSecret('LOCATIONIQ_KEY'),runtimeSecret('LOCATIONIQ_PAUSED_REASON')));
    const projectId = Number(url.searchParams.get("projectId") || 0) || 0;
    await setupOperations();
    const reminders = action === 'auto-flight-reminders' ? await runFlightExpiryReminderCheck(projectId, null) : null;
    return json({reminders,delivery:await processNotifications()});
  }
  if (action === "shared-lamppost-photo") {
    const id = Number(url.searchParams.get("id"));
    const assetId = Number(url.searchParams.get("assetId"));
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(assetId) || assetId <= 0) return new Response("Image not found", { status: 404 });
    const photo = await env.DB.prepare("SELECT project_id,photo_data,asset_ids FROM shared_lamppost_photos WHERE id=?").bind(id).first<{project_id:number;photo_data:string;asset_ids:string}>();
    if (!photo) return new Response("Image not found", { status: 404 });
    let photoAssetIds:number[]=[];try{photoAssetIds=JSON.parse(photo.asset_ids);}catch{}
    if(!photoAssetIds.includes(assetId))return new Response("Image not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    const viewer = await currentUser(request);
    let allowed = viewer?.role === "admin";
    if (viewer && !allowed) allowed = Boolean(await env.DB.prepare(`SELECT 1 FROM inventory i WHERE i.id=? AND (EXISTS(SELECT 1 FROM inventory_projects ip JOIN project_users pu ON pu.project_id=ip.project_id WHERE ip.inventory_id=i.id AND pu.user_id=?) OR EXISTS(SELECT 1 FROM project_users pu WHERE pu.project_id=COALESCE(json_extract(i.data,'$.projectId'),1) AND pu.user_id=?))`).bind(assetId,viewer.id,viewer.id).first());
    if (!allowed) {
      const token = String(url.searchParams.get("token") || "");
      const code = String(url.searchParams.get("code") || "").trim().toUpperCase();
      const project = await env.DB.prepare("SELECT id,share_code,share_protected FROM projects WHERE share_token=?").bind(token).first<{id:number;share_code:string;share_protected:number}>();
      const containsAsset=project?Boolean(await env.DB.prepare(`SELECT 1 FROM inventory i WHERE i.id=? AND (EXISTS(SELECT 1 FROM inventory_projects ip WHERE ip.inventory_id=i.id AND ip.project_id=?) OR COALESCE(json_extract(i.data,'$.projectId'),1)=?)`).bind(assetId,project.id,project.id).first()):false;
      allowed = Boolean(project && containsAsset && (project.share_protected === 0 || (code && code === project.share_code.toUpperCase())));
    }
    if (!allowed) return new Response("Image not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    const match = /^data:image\/(jpeg|png|webp);base64,([a-z0-9+/=\s]+)$/i.exec(photo.photo_data || "");
    if (!match) return new Response("Image unavailable", { status: 422, headers: { "Cache-Control": "no-store" } });
    let bytes: Uint8Array;
    try { bytes = Uint8Array.from(atob(match[2]), character => character.charCodeAt(0)); }
    catch { return new Response("Image unavailable", { status: 422, headers: { "Cache-Control": "no-store" } }); }
    return new Response(bytes as BodyInit, { headers: { "Content-Type": `image/${match[1]}`, "Cache-Control": "private, max-age=3600", "Vary": "Cookie, Authorization", "X-Content-Type-Options": "nosniff" } });
  }
  if (action === "shared-project") {
    const token = String(url.searchParams.get("token") ?? "");
    const code = String(url.searchParams.get("code") ?? "").trim().toUpperCase();
    if(token.startsWith('r_')){try{return json(await sharedReport(env.DB,token,code));}catch(e:any){return json({error:e.status?e.message:'Report map unavailable',protected:e.protected===true},e.status||500);}}
    const project = await env.DB.prepare("SELECT id,name,project_type,share_token,share_code,share_protected FROM projects WHERE share_token=?")
      .bind(token).first<{ id: number; name: string; project_type: string; share_token: string; share_code: string; share_protected: number }>();
    if (!project) return json({ error: "Shared map not found" }, 404);
    if (project.share_protected !== 0 && (!code || code !== project.share_code.toUpperCase())) {
      return json({ error: "Secret code required", protected: true }, 401);
    }
    const [rows,schedules]=await Promise.all([env.DB.prepare(`
      SELECT i.id AS inventory_id,i.data
      FROM inventory i
      LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=?
      WHERE ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=?
      ORDER BY i.id
    `).bind(project.id, project.id).all<{ inventory_id: number; data: string }>(),
    env.DB.prepare("SELECT asset_id,stage,flight_status,start_at,end_at,duration_days FROM flight_schedules WHERE project_id=?").bind(project.id).all<any>()]);
    const schedulesByAsset=new Map(schedules.results.map(row=>[Number(row.asset_id),row]));
    return json({
      project: {
        id: project.id,
        name: project.name,
        project_type: project.project_type,
        share_token: project.share_token,
        share_code: project.share_code,
        share_protected: project.share_protected,
      },
      inventory: rows.results.map((row) => {
        const item = JSON.parse(row.data);
        for (const field of ["photoUrl", "photoOriginalUrl"]) {
          if (typeof item[field] === "string" && item[field].includes("action=shared-lamppost-photo")) {
            const imageUrl = new URL(item[field], request.url);
            imageUrl.searchParams.set("token", project.share_token);
            if (project.share_protected !== 0) imageUrl.searchParams.set("code", code);
            item[field] = `${imageUrl.pathname}${imageUrl.search}`;
          }
        }
        const schedule=schedulesByAsset.get(Number(item.id));
        const own=Number(item.projectId??1)===project.id;
        return { ...item,flightStatus:schedule?schedule.flight_status??"unflighted":own?item.flightStatus??"unflighted":"unflighted",
          flightStage:schedule?schedule.stage??"design":own?item.flightStage??"design":"design",
          flightExpiry:schedule?schedule.end_at??"":own?item.flightExpiry??"":"",
          flightStart:schedule?schedule.start_at??"":own?item.flightStart??"":"",
          flightDurationDays:schedule?schedule.duration_days??0:own?item.flightDurationDays??0:0,
          inventoryDbId: row.inventory_id, projectId: project.id };
      }).filter((item:any) => validCoordinates(item.lat,item.lng)),
    });
  }
  const user = await currentUser(request);
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (action === "me") return json({ user });
  if(action==="face-verification-admin"||action==="face-verification-tasks"||action==="face-verification-photo"){
    try{
      if(action==="face-verification-admin")return json(await adminFaceVerification(env.DB,user,{leftId:Number(url.searchParams.get('leftId')),rightId:Number(url.searchParams.get('rightId'))}));
      if(action==="face-verification-tasks")return json(await fieldFaceVerifications(env.DB,user));
      return await faceVerificationPhoto(env.DB,user,Number(url.searchParams.get('id')),Number(url.searchParams.get('recordId')))
        ||json({error:"Evidence photo not available."},404);
    }catch(error:any){
      if(!error?.status)console.error('Face verification read failed:',error instanceof Error?error.message:'Unknown error');
      return json({error:error?.status?error.message:"The field verification could not be loaded. Try again."},error?.status||500);
    }
  }
  if(action==="register-audit"||action==="register-audit-detail"){
    if(user.role!=="admin")return json({error:"Only administrators can review the central register."},403);
    try{
      if(action==="register-audit"){
        return json(await registerAudit(env.DB,user,{
          page:url.searchParams.get('page'),tier:url.searchParams.get('tier'),state:url.searchParams.get('state'),query:url.searchParams.get('q'),fresh:url.searchParams.get('fresh')==='1',
        }),200,{'Cache-Control':'private, no-store'});
      }
      const id=Number(url.searchParams.get('id'));
      if(!Number.isSafeInteger(id)||id<1)return json({error:"Choose a billboard record."},400);
      const details=await registerAuditDetail(env.DB,user,id);
      return details?json(details,200,{'Cache-Control':'private, no-store'}):json({error:"This record is no longer available."},404);
    }catch(error){
      console.error('Register audit could not be read:',error instanceof Error?error.message:'Unknown error');
      return json({error:"The register review could not be loaded. Try again."},500);
    }
  }
  if(action==="billboard-register-quality"){
    if(user.role!=="admin")return json({error:"Only administrators can check the central register."},403);
    try{return json(await billboardRegisterQuality(env.DB));}
    catch{return json({error:"The register check could not be completed. Try again."},500);}
  }
  if(action==="billboard-flight-history"){
    const id=Number(url.searchParams.get("inventoryId")),scope=Number(url.searchParams.get("projectId"));
    if(!Number.isSafeInteger(id)||id<=0||!Number.isSafeInteger(scope)||scope<0)return json({error:"Choose a billboard."},400);
    const result=await billboardFlightHistory(env.DB,user,id,scope);
    return result?json(result):json({error:"Billboard not accessible."},403);
  }
  if(action === "inventory-image")return inventoryImage(env.DB,user,url.searchParams);
  if(action === "location-status"){
    try{const progress=await locationProgress(env.DB,user,Number(url.searchParams.get('projectId')),Number(url.searchParams.get('since')));const enabled=Boolean(runtimeSecret('LOCATIONIQ_KEY')&&!runtimeSecret('LOCATIONIQ_PAUSED_REASON'));if(progress.pending&&enabled&&progress.blockedUntil<=Date.now())scheduleLocationEnrichment();return json({...progress,enabled});}
    catch(error:any){return json({error:error.status?error.message:'Location status unavailable.'},error.status||500);}
  }
  if(action === "inventory-dictionaries") return json(await readDictionaries(env.DB));
  if(action === "inventory-geography"){
    const requested=Number(url.searchParams.get('projectId'));
    if(!Number.isSafeInteger(requested)||requested<0)return json({error:'Invalid project.'},400);
    try{return json(await readInventoryGeography(env.DB,user,requested||null));}
    catch(error:any){return json({error:error.status?error.message:'Location filters are unavailable.'},error.status||500);}
  }
  if (action === "planning-evidence") {
    try {
      const data=await readLocationEvidence(env.DB,user,Number(url.searchParams.get("radius")),Boolean(runtimeSecret("LOCATIONIQ_KEY")),url.searchParams.has("id")?Number(url.searchParams.get("id")):null);
      const paused=runtimeSecret("LOCATIONIQ_PAUSED_REASON");
      return json(paused?{...data,blocked:true,message:paused}:data);
    }
    catch(error:any) { return json({error:error.status ? error.message : "Unable to load location evidence."},error.status || 500); }
  }
  if (action === "planner-workspace") {
    try { return json(await planningWorkspace(env.DB,user,url.searchParams.get("compact")==="1")); }
    catch (error: any) { return json({error:error.status ? error.message : 'Unable to load planning inventory.'},error.status || 500); }
  }
  if (action === "inventory") {
    const projectId = Number(url.searchParams.get("projectId")) || 1;
    const inventoryData=url.searchParams.get("compact")==="1"?compactInventoryData(user.id):"i.data";
    const allProjects = url.searchParams.get("allProjects") === "1";
    if (allProjects) {
      // Admins see every project; other roles see only projects they are assigned to.
      const scoped = user.role !== "admin";
      const rowsStmt = env.DB.prepare(`
        SELECT i.id AS inventory_id,${inventoryData} AS data,p.id AS project_id,p.name AS project_name,${timelineFields}
        FROM inventory i
        LEFT JOIN projects p ON p.id=COALESCE(json_extract(i.data,'$.projectId'),1)
          OR p.id IN (SELECT ip.project_id FROM inventory_projects ip WHERE ip.inventory_id=i.id)
        ${timelineJoins}
        ${scoped ? "WHERE p.id IN (SELECT project_id FROM project_users WHERE user_id=?)" : ""}
        ORDER BY p.name,i.id
      `);
      const scheduleFields = 'asset_id,project_id,stage,flight_status,start_at,end_at,duration_days';
      const [rows,schedules,bookings] = await Promise.all([
        (scoped ? rowsStmt.bind(user.id) : rowsStmt).all(),
        scoped
          ? env.DB.prepare(`SELECT ${scheduleFields} FROM flight_schedules WHERE project_id IN (SELECT project_id FROM project_users WHERE user_id=?)`).bind(user.id).all()
          : env.DB.prepare(`SELECT ${scheduleFields} FROM flight_schedules`).all(),
        assetBookings(env.DB),
      ]);
      return json({
        inventory: centralInventory(rows.results as any[],schedules.results as any[]).filter(item=>validCoordinates(item.lat,item.lng)).map(item=>({...item,...bookings.get(item.inventoryDbId)})),
      });
    }
    const allowed = user.role === "admin" || Boolean(await env.DB.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
    if (!allowed) return json({ error: "Forbidden" }, 403);
    const rowsPromise = env.DB.prepare(`
      SELECT i.id AS inventory_id,${inventoryData} AS data
      FROM inventory i
      WHERE i.id IN (${projectInventoryIds})
      ORDER BY i.id
    `).bind(projectId, projectId).all<{ inventory_id: number; data: string }>();
    const [rows,schedules,bookingByInventory,external] = await Promise.all([rowsPromise,env.DB.prepare("SELECT asset_id,stage,flight_status,start_at,end_at,duration_days FROM flight_schedules WHERE project_id=?").bind(projectId).all<any>(),assetBookings(env.DB,Date.now(),projectId),otherActiveFlights(env.DB,projectId)]);
    const schedulesByAsset = new Map((schedules.results as any[]).map((row) => [Number(row.asset_id), row]));

    return json({
      inventory: rows.results.map((row: { inventory_id: number; data: string }) => {
        const item = JSON.parse(row.data);
        const scopeDefaults=Number(item.projectId??1)===projectId?{}:{flightStatus:"unflighted",flightStage:"design",flightExpiry:"",flightStart:"",flightDurationDays:0};
        const baseItem = { ...item,...scopeDefaults, ...bookingByInventory.get(row.inventory_id),activeFlightElsewhere:external.has(row.inventory_id), inventoryDbId: row.inventory_id, projectId, originalAssetId: Number(item.id) };
        const schedule = schedulesByAsset.get(Number(item.id));
        if (!schedule) return baseItem;
        return {
          ...baseItem,
          flightStage: schedule.stage ?? "design",
          flightStatus: schedule.flight_status ?? "unflighted",
          flightExpiry: schedule.end_at ?? "",
          flightStart: schedule.start_at ?? "",
          flightDurationDays: schedule.duration_days ?? 0,
        };
      }).filter((item: any) => validCoordinates(item.lat,item.lng)),
    });
  }
  if (action === "projects") {
    const query = user.role === "admin"
      ? "SELECT p.*,d.starts_on,d.ends_on FROM projects p LEFT JOIN project_dates d ON d.project_id=p.id ORDER BY p.created_at DESC"
      : "SELECT p.*,d.starts_on,d.ends_on FROM projects p JOIN project_users pu ON pu.project_id=p.id LEFT JOIN project_dates d ON d.project_id=p.id WHERE pu.user_id=? ORDER BY p.created_at DESC";
    const rows = user.role === "admin"
      ? await env.DB.prepare(query).all()
      : await env.DB.prepare(query).bind(user.id).all();
    return json({ projects: rows.results });
  }
  if (action === "account-overview") {
    const account = await env.DB.prepare("SELECT id,name,email,role,created_at AS createdAt FROM users WHERE id=?").bind(user.id).first();
    const projects = user.role === "admin"
      ? (await env.DB.prepare("SELECT id,name,created_at AS createdAt FROM projects ORDER BY created_at DESC").all()).results
      : (await env.DB.prepare("SELECT p.id,p.name,p.created_at AS createdAt FROM projects p JOIN project_users pu ON pu.project_id=p.id WHERE pu.user_id=? ORDER BY p.created_at DESC").bind(user.id).all()).results;
    const groups = (await env.DB.prepare("SELECT g.id,g.name FROM user_groups g JOIN user_group_members m ON m.group_id=g.id WHERE m.user_id=? ORDER BY g.name").bind(user.id).all()).results;
    const token = cookieToken(request);
    const sessionRows = (await env.DB.prepare("SELECT token,expires_at AS expiresAt FROM sessions WHERE user_id=? AND expires_at>? ORDER BY expires_at DESC").bind(user.id, Date.now()).all()).results as any[];
    const sessions = sessionRows.map((row) => ({ current: row.token === token, expiresAt: row.expiresAt }));
    return json({ account, projects, groups, sessions });
  }
  if (action === "plans") {
    const projectId = Number(url.searchParams.get("projectId")) || 1;
    const rows = await env.DB.prepare(
      user.role === "admin"
        ? "SELECT cp.*,u.name AS creator FROM campaign_plans cp JOIN users u ON u.id=cp.user_id WHERE cp.project_id=? ORDER BY cp.updated_at DESC"
        : "SELECT cp.*,u.name AS creator FROM campaign_plans cp JOIN users u ON u.id=cp.user_id WHERE cp.project_id=? AND cp.user_id=? ORDER BY cp.updated_at DESC",
    ).bind(...(user.role === "admin" ? [projectId] : [projectId, user.id])).all<{ data: string }>();
    return json({ plans: rows.results.map((row) => ({ ...row, data: JSON.parse(row.data) })) });
  }
  if (action === "plan") {
    const plan = await env.DB.prepare("SELECT data,note FROM plans WHERE user_id=?").bind(user.id).first<{ data: string; note: string }>();
    return json({ plan: plan ? JSON.parse(plan.data) : { shortlist: [], prices: {} }, note: plan?.note ?? "" });
  }
  if (action === "users" && (user.role === "admin" || user.role === "creator" || user.role === "viewer")) {
    const rows = await env.DB.prepare(
      user.role === "admin"
        ? "SELECT id,name,email,role,created_at AS createdAt FROM users ORDER BY name"
        : "SELECT id,name,email,role,created_at AS createdAt FROM users WHERE role='field_user' ORDER BY name",
    ).all();
    if (user.role === "admin") {
      const links = (await env.DB.prepare("SELECT user_id AS userId, project_id AS projectId FROM project_users").all()).results as any[];
      const byUser = new Map<number, number[]>();
      for (const link of links) byUser.set(link.userId, [...(byUser.get(link.userId) ?? []), link.projectId]);
      for (const row of rows.results as any[]) row.projectIds = byUser.get(row.id) ?? [];
    }
    return json({ users: rows.results });
  }
  if (action === "user-groups" && (user.role === "admin" || user.role === "creator" || user.role === "viewer")) {
    const rows = await env.DB.prepare("SELECT * FROM user_groups ORDER BY name").all();
    const groups = [];
    for (const g of rows.results as any[]) {
      const members = await env.DB.prepare("SELECT u.id,u.name,u.email,u.role FROM user_group_members gm JOIN users u ON u.id=gm.user_id WHERE gm.group_id=?").bind(g.id).all();
      groups.push({ ...g, members: members.results });
    }
    return json({ groups });
  }
  if (action === "missions" && (user.role === "admin" || user.role === "creator" || user.role === "field_user" || user.role === "viewer")) {
    const projectId = Number(url.searchParams.get("projectId")) || 0;
    let rows;
    if (user.role === "field_user") {
      rows = projectId
        ? await env.DB.prepare("SELECT * FROM missions WHERE status='active' AND project_id=? ORDER BY updated_at DESC").bind(projectId).all()
        : await env.DB.prepare("SELECT * FROM missions WHERE status='active' ORDER BY updated_at DESC").all();
      const memberships = await env.DB.prepare("SELECT group_id FROM user_group_members WHERE user_id=?").bind(user.id).all<{ group_id: number }>();
      const groupIds = new Set(memberships.results.map((row) => row.group_id));
      const mine = (rows.results as any[]).filter((m) => {
        const users = JSON.parse(m.assigned_users || '[]');
        const groups = JSON.parse(m.assigned_groups || '[]');
        return users.includes(user.id) || groups.some((groupId: number) => groupIds.has(groupId));
      });
      return json({ missions: mine });
    }
    if (projectId) {
      const allowed = user.role === "admin" || Boolean(await env.DB.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
      if (!allowed) return json({ error: "Forbidden" }, 403);
      rows = await env.DB.prepare("SELECT * FROM missions WHERE project_id=? ORDER BY updated_at DESC").bind(projectId).all();
    } else {
      rows = user.role === "admin"
        ? await env.DB.prepare("SELECT * FROM missions ORDER BY updated_at DESC").all()
        : await env.DB.prepare("SELECT m.* FROM missions m JOIN project_users pu ON pu.project_id=m.project_id WHERE pu.user_id=? ORDER BY m.updated_at DESC").bind(user.id).all();
    }
    return json({ missions: rows.results });
  }
  if (action === "field-collections") {
    const missionId = Number(url.searchParams.get("missionId")) || 0;
    const projectId = Number(url.searchParams.get("projectId")) || 0;
    const ownOnly = user.role === "field_user";
    const conditions: string[] = [];
    const args: Array<number> = [];
    if (missionId) {
      conditions.push("fc.mission_id=?");
      args.push(missionId);
    }
    if (projectId) {
      const allowed = user.role === "admin" || Boolean(await env.DB.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
      if (!allowed) return json({ error: "Forbidden" }, 403);
      conditions.push("COALESCE(fc.project_id,m.project_id,1)=?");
      args.push(projectId);
    }
    if (ownOnly) {
      conditions.push("fc.user_id=?");
      args.push(user.id);
    }
    const where = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
    const q = `SELECT fc.*,u.name AS collector,m.name AS mission_name,m.project_id AS mission_project_id FROM field_collections fc JOIN users u ON u.id=fc.user_id LEFT JOIN missions m ON m.id=fc.mission_id${where} ORDER BY fc.created_at DESC`;
    const rows = await env.DB.prepare(q).bind(...args).all();
    return json({ collections: (rows.results as any[]).filter((r) => validCoordinates(r.latitude,r.longitude)).map((r) => ({ ...r, data: JSON.parse(r.data) })) });
  }
  if (action === "collection-photos") {
    const collectionId = Number(url.searchParams.get("collectionId")) || 0;
    if (!collectionId) return json({ photos: [] });
    const rows = await env.DB.prepare("SELECT id,collection_id,photo_type,caption,created_at FROM field_photos WHERE collection_id=? ORDER BY id").bind(collectionId).all();
    return json({ photos: rows.results });
  }
  if (action === "validation-assignments") {
    const projectId = Number(url.searchParams.get("projectId")) || 0;
    if (user.role === "field_user") {
      const rows = await env.DB.prepare(`
        SELECT va.*,p.name AS project_name,i.data AS asset_data,i.latitude,i.longitude
        FROM validation_assignments va
        JOIN projects p ON p.id=va.project_id
        LEFT JOIN inventory i ON CAST(json_extract(i.data,'$.id') AS INTEGER)=va.asset_id
        LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=va.project_id
        WHERE va.assigned_to=?
          AND (i.id IS NULL OR ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=va.project_id)
        ORDER BY CASE va.status WHEN 'assigned' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'issue' THEN 2 WHEN 'ok' THEN 3 ELSE 4 END, va.updated_at DESC
      `).bind(user.id).all<any>();
      return json({ assignments: (rows.results as any[]).filter(row=>{try{const asset=JSON.parse(row.asset_data||'null');return asset&&validCoordinates(asset.lat,asset.lng);}catch{return false;}}).map(({asset_data,report,...row}) => ({ ...row, report: JSON.parse(report || "{}"), asset: asset_data ? JSON.parse(asset_data) : null })) });
    }
    if (user.role !== "admin" && user.role !== "creator") return json({ error: "Forbidden" }, 403);
    if (!projectId) return json({ assignments: [] });
    const allowed = user.role === "admin" || Boolean(await env.DB.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
    if (!allowed) return json({ error: "Forbidden" }, 403);
    const assetId = Number(url.searchParams.get("assetId")) || 0;
    const rows = await env.DB.prepare(`
      SELECT va.*,u.name AS assignee_name,u.email AS assignee_email,i.data AS asset_data
      FROM validation_assignments va
      JOIN users u ON u.id=va.assigned_to
      LEFT JOIN inventory i ON CAST(json_extract(i.data,'$.id') AS INTEGER)=va.asset_id
      LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=va.project_id
      WHERE va.project_id=?
        ${assetId ? 'AND va.asset_id=?' : ''}
        AND (i.id IS NULL OR ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=va.project_id)
      ORDER BY va.updated_at DESC
    `).bind(projectId,...(assetId?[assetId]:[])).all<any>();
    return json({ assignments: (rows.results as any[]).filter(row=>{try{const asset=JSON.parse(row.asset_data||'null');return asset&&validCoordinates(asset.lat,asset.lng);}catch{return false;}}).map(({asset_data,report,...row}) => ({ ...row, report: JSON.parse(report || "{}"), asset: asset_data ? JSON.parse(asset_data) : null })) });
  }
  if (action === "photo") {
    const photoId = Number(url.searchParams.get("id")) || 0;
    const photo = await env.DB.prepare("SELECT photo_data,photo_type FROM field_photos WHERE id=?").bind(photoId).first<{ photo_data: string; photo_type: string }>();
    if (!photo) return json({ error: "Not found" }, 404);
    return json({ photo: photo.photo_data, type: photo.photo_type });
  }
  if (action === "boundaries" && (user.role === "admin" || user.role === "creator" || user.role === "field_user")) {
    const rows = await env.DB.prepare("SELECT id,name,boundary_type,levels,uploaded_by,created_at FROM admin_boundaries ORDER BY created_at DESC").all();
    return json({ boundaries: (rows.results as any[]).map((r) => ({ ...r, levels: JSON.parse(r.levels) })) });
  }
  if (action === "boundary-geojson") {
    const id = Number(url.searchParams.get("id")) || 0;
    const row = await env.DB.prepare("SELECT geojson FROM admin_boundaries WHERE id=?").bind(id).first<{ geojson: string }>();
    if (!row) return json({ error: "Not found" }, 404);
    return json({ geojson: JSON.parse(row.geojson) });
  }
  if (action === "project-contacts" && (user.role === "admin" || user.role === "creator")) {
    const projectId = Number(url.searchParams.get("projectId")) || 0;
    const rows = await env.DB.prepare("SELECT * FROM project_contacts WHERE project_id IN (0, ?) ORDER BY is_default DESC, name").bind(projectId).all();
    return json({ contacts: rows.results });
  }
  if (action === "flight-schedules") {
    const projectId = Number(url.searchParams.get("projectId")) || 0;
    if (!projectId) return json({ schedules: [] });
    const allowed = user.role === "admin" || Boolean(await env.DB.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
    if (!allowed) return json({ error: "Forbidden" }, 403);
    const assetId = Number(url.searchParams.get("assetId")) || 0;
    const rows = await env.DB.prepare(`SELECT * FROM flight_schedules WHERE project_id=? ${assetId?'AND asset_id=?':''} ORDER BY updated_at DESC`).bind(projectId,...(assetId?[assetId]:[])).all();
    return json({ schedules: rows.results });
  }
  if (action === "notification-audit" && (user.role === "admin" || user.role === "creator")) {
    const projectId = Number(url.searchParams.get("projectId")) || 0;
    const from = Number(url.searchParams.get("from")) || 0;
    const to = Number(url.searchParams.get("to")) || Date.now();
    if (!projectId && user.role !== 'admin') return json({error:'Select an accessible project'},403);
    if (projectId) {
      const allowed = user.role === "admin" || Boolean(await env.DB.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
      if (!allowed) return json({ error: "Forbidden" }, 403);
    }
    if (url.searchParams.get('summaryOnly') === '1') {
      const summary = await env.DB.prepare(`SELECT COUNT(*) AS records,
        COALESCE(SUM(CASE WHEN channel='email' THEN recipient_count ELSE 0 END),0) AS recipientEmails,
        COALESCE(SUM(status IN ('sent','accepted','delivered','read')),0) AS sent,
        COALESCE(SUM(status='failed'),0) AS failed,COALESCE(SUM(status='skipped'),0) AS skipped
        FROM (
          SELECT channel,recipient_count,status FROM notification_audit WHERE (?=0 OR project_id=?) AND created_at BETWEEN ? AND ? AND status!='queued'
          UNION ALL SELECT channel,1,status FROM notification_jobs WHERE (?=0 OR project_id=?) AND created_at BETWEEN ? AND ?
        )`).bind(projectId,projectId,from,to,projectId,projectId,from,to).first();
      return json({summary});
    }
    const rows = projectId
      ? await env.DB.prepare("SELECT * FROM notification_audit WHERE project_id=? AND created_at BETWEEN ? AND ? ORDER BY created_at DESC").bind(projectId, from, to).all<any>()
      : await env.DB.prepare("SELECT * FROM notification_audit WHERE created_at BETWEEN ? AND ? ORDER BY created_at DESC").bind(from, to).all<any>();
    const jobs = projectId
      ? await env.DB.prepare('SELECT id,project_id,asset_id,event_key AS notification_type,channel,recipient AS recipients,1 AS recipient_count,subject,status,provider_id,last_error AS provider_response,created_at FROM notification_jobs WHERE project_id=? AND created_at BETWEEN ? AND ? ORDER BY created_at DESC').bind(projectId,from,to).all<any>()
      : await env.DB.prepare('SELECT id,project_id,asset_id,event_key AS notification_type,channel,recipient AS recipients,1 AS recipient_count,subject,status,provider_id,last_error AS provider_response,created_at FROM notification_jobs WHERE created_at BETWEEN ? AND ? ORDER BY created_at DESC').bind(from,to).all<any>();
    const results = [...(rows.results as any[]).filter(row=>row.status!=='queued'),...(jobs.results as any[])].sort((a,b)=>b.created_at-a.created_at);
    return json({
      audit: results,
      summary: {
        records: results.length,
        recipientEmails: results.filter((row) => row.channel === "email").reduce((sum, row) => sum + Number(row.recipient_count || 0), 0),
        sent: results.filter((row) => ["sent", "accepted", "delivered", "read"].includes(String(row.status))).length,
        failed: results.filter((row) => row.status === "failed").length,
        skipped: results.filter((row) => row.status === "skipped").length,
      },
    });
  }
  if (action === "export-tracker") {
    const projectId = Number(url.searchParams.get("projectId")) || 0;
    const type = String(url.searchParams.get("type") ?? "comprehensive");
    if (!projectId) return json({ error: "Project required" }, 400);
    const allowed = user.role === "admin" || Boolean(await env.DB.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
    if (!allowed) return json({ error: "Forbidden" }, 403);
    const project = await env.DB.prepare("SELECT name FROM projects WHERE id=?").bind(projectId).first<{ name: string }>();
    const inventory = await env.DB.prepare(`
      SELECT i.id AS inventory_id,i.data
      FROM inventory i
      LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=?
      WHERE ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=?
      ORDER BY i.id
    `).bind(projectId, projectId).all<{ inventory_id: number; data: string }>();
    const schedules = await env.DB.prepare("SELECT * FROM flight_schedules WHERE project_id=? ORDER BY updated_at DESC").bind(projectId).all<any>();
    const contacts = await env.DB.prepare("SELECT * FROM project_contacts WHERE project_id IN (0, ?) ORDER BY is_default DESC, name").bind(projectId).all<any>();
    const items = inventory.results.map((row) => ({ ...JSON.parse(row.data), inventoryDbId: row.inventory_id, projectId })).filter((item) => validCoordinates(item.lat,item.lng));
    const allowedAssetIds=new Set(items.map(item=>Number(item.id)));
    const validSchedules=(schedules.results as any[]).filter(row=>allowedAssetIds.has(Number(row.asset_id)));
    const scheduleMap = new Map(validSchedules.map((row) => [Number(row.asset_id), row]));
    const { execution, cost, execFormulas, costFormulas } = trackerRows(items, scheduleMap);
    const flightRows = [[
      "SN", "Billboard", "Location", "Vendor", "Stage", "Flight Status", "Start Date", "End Date", "Duration Days", "Remaining Days", "Reminder Days", "Note",
    ], ...items.map((item, index) => {
      const schedule = scheduleMap.get(Number(item.id));
      const remaining = schedule?.end_at ? Math.ceil((Number(schedule.end_at) - Date.now()) / 86400000) : "";
      return [
        index + 1, item.street, `${item.district} - ${item.from || ""} ${item.to ? `to ${item.to}` : ""}`.trim(),
        item.vendor || item.owner || "UNKNOWN", schedule?.stage ?? "design", schedule?.flight_status ?? "unflighted",
        excelDate(schedule?.start_at), excelDate(schedule?.end_at), schedule?.duration_days ?? "", remaining,
        schedule?.reminder_days ?? "", schedule?.note ?? "",
      ];
    })];
    const summaryRows = [
      ["Metric", "Value"],
      ["Project", project?.name ?? `Project ${projectId}`],
      ["Generated", new Date().toISOString().slice(0, 19).replace("T", " ")],
      ["Total Billboards", items.length],
      ["Large Format", items.filter((item) => item.mediaType === "large-format").length],
      ["Digital Screen", items.filter((item) => item.mediaType === "digital-screen").length],
      ["Lamp Post", items.filter((item) => item.mediaType === "lamp-post").length],
      ["Fabricated Banner", items.filter((item) => item.mediaType === "fabricated-banner").length],
      ["Flighted", validSchedules.filter((row: any) => row.flight_status === "flighted").length],
      ["Due / Expired", validSchedules.filter((row: any) => row.flight_status === "flighted" && row.end_at && Number(row.end_at) <= Date.now()).length],
      ["Report sections", type === "comprehensive" ? "Summary, Execution Tracker, Cost Tracker, Flighting Schedule, Contacts" : type === "design" ? "Summary, Execution Tracker" : "Summary, Cost Tracker"],
      ["Status dropdowns", "Artwork delivery: RECEIVED, PENDING, NOT RECEIVED, CXD; Approval: APPROVED, RETURNED, CXD; Printing: COMPLETE, IN PROGRESS, PENDING, CXD, NOT STARTED, N/A"],
    ];
    const contactRows = [["Name", "Scope", "Emails", "WhatsApp Phones"], ...(contacts.results as any[]).map((contact) => [contact.name, contact.project_id === 0 ? "Global" : "Project", contact.emails, contact.phones])];
    const sheets = [rowsToExcelSheet("Summary", summaryRows)];
    if (type === "design" || type === "comprehensive") sheets.push(rowsToExcelSheet("Execution Tracker", execution, execFormulas));
    if (type === "cost" || type === "comprehensive") sheets.push(rowsToExcelSheet("Cost Tracker", cost, costFormulas));
    if (type === "comprehensive") {
      sheets.push(rowsToExcelSheet("Flighting Schedule", flightRows));
      sheets.push(rowsToExcelSheet("Contacts", contactRows));
    }
    const safeProject = String(project?.name ?? "project").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
    return exportResponse(excelWorkbook(sheets), `${safeProject}-${type}-tracker.xls`);
  }
  return json({ error: "Not found" }, 404);
}

export async function POST(request: Request) {
  await setup();
  const url = new URL(request.url);
  const action = url.searchParams.get("action");
  const body = (await request.json()) as Record<string, any>;
  if (action === "login") {
    const record = await env.DB.prepare("SELECT id,name,email,role,password_hash AS passwordHash FROM users WHERE lower(email)=lower(?)")
      .bind(String(body.email ?? "")).first<User & { passwordHash: string }>();
    if (!record) return json({ error: "Invalid email or password" }, 401);
    const [salt] = record.passwordHash.split(":");
    if ((await passwordHash(String(body.password ?? ""), salt)) !== record.passwordHash)
      return json({ error: "Invalid email or password" }, 401);
    const token = `${crypto.randomUUID()}${crypto.randomUUID()}`;
    await env.DB.prepare("INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)")
      .bind(token, record.id, Date.now() + 604800000).run();
    const user = { id: record.id, name: record.name, email: record.email, role: record.role };
    return json({ user, token }, 200, { "Set-Cookie": `kmk_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800` });
  }
  const user = await currentUser(request);
  if (!user) return json({ error: "Unauthorized" }, 401);
  const db = auditedDatabase(env.DB,user);
  if(action==="face-verification-assign"||action==="face-verification-cancel"||action==="face-verification-submit"){
    if(!validRequestOrigin(request))return json({error:"Invalid request origin."},403);
    try{
      return json(action==="face-verification-assign"?await assignFaceVerification(db,user,body)
        :action==="face-verification-cancel"?await cancelFaceVerification(db,user,body.id):await submitFaceVerification(db,user,body));
    }catch(error:any){
      if(!error?.status)console.error('Face verification write failed:',error instanceof Error?error.message:'Unknown error');
      return json({error:error?.status?error.message:"The field verification could not be saved. Try again."},error?.status||500);
    }
  }
  if(action==="register-review-decision"||action==="register-merge-preview"||action==="register-merge-confirm"){
    if(user.role!=="admin")return json({error:"Only administrators can review or merge billboards."},403);
    if(!validRequestOrigin(request))return json({error:"Invalid request origin."},403);
    try{
      const result=action==="register-review-decision"?await decideRegisterMatch(db,user,body)
        :action==="register-merge-preview"?await previewRegisterMerge(env.DB,user,body)
        :await mergeRegisterMatch(db,user,body);
      return json(result,200,{'Cache-Control':'private, no-store'});
    }catch(error:any){
      if(!error?.status)console.error('Register workflow failed:',error instanceof Error?error.message:'Unknown error');
      return json({error:error?.status?error.message:"The register operation could not be completed. Reload the review and try again."},error?.status||500);
    }
  }
  if (action === "shared-lamppost-photo") {
    if (!['admin','creator'].includes(user.role)) return json({error:'Forbidden'},403);
    const projectId=Number(body.projectId),requestId=String(body.requestId||'');
    const ids=Array.isArray(body.assetIds)?[...new Set(body.assetIds.map(Number))]:[];
    const photo=String(body.photo||'');
    if(!Number.isSafeInteger(projectId)||projectId<=0||!/^[-a-zA-Z0-9]{16,80}$/.test(requestId))return json({error:'Refresh the form and try again.'},400);
    if(user.role!=='admin'&&!await env.DB.prepare('SELECT 1 FROM project_users WHERE project_id=? AND user_id=?').bind(projectId,user.id).first())return json({error:'You do not have access to this project.'},403);
    if(ids.length<2||ids.length>200||ids.some(id=>!Number.isSafeInteger(id)||id<=0))return json({error:'Select between 2 and 200 lamp posts.'},400);
    if(photo.length>4_000_000||!/^data:image\/(jpeg|png|webp);base64,[a-z0-9+/=\s]+$/i.test(photo))return json({error:'Upload a JPG, PNG or WebP image that is small enough to share.'},400);
    try{atob(photo.slice(photo.indexOf(',')+1));}catch{return json({error:'The uploaded photo could not be read. Choose it again.'},400);}
    const placeholders=ids.map(()=>'?').join(',');
    const rows=await env.DB.prepare(`SELECT i.id,i.data FROM inventory i WHERE i.id IN (${placeholders}) AND (EXISTS(SELECT 1 FROM inventory_projects ip WHERE ip.inventory_id=i.id AND ip.project_id=?) OR COALESCE(json_extract(i.data,'$.projectId'),1)=?)`).bind(...ids,projectId,projectId).all<{id:number;data:string}>() as {results:Array<{id:number;data:string}>};
    if(rows.results.length!==ids.length)return json({error:'Some selected poles are no longer in this project. Refresh inventory and try again.'},409);
    const assets:Array<Record<string,any>>=rows.results.map((row:{id:number;data:string})=>({...JSON.parse(row.data),inventoryDbId:row.id}));
    let road:{key:string;label:string};
    try{road=validateSharedLampposts(assets);}catch(error:any){return json({error:error.message},error.status||400);}
    const existing=await env.DB.prepare('SELECT id,project_id,photo_data,asset_ids FROM shared_lamppost_photos WHERE request_id=?').bind(requestId).first<{id:number;project_id:number;photo_data:string;asset_ids:string}>();
    let photoId=0;
    if(existing){
      let priorIds:number[]=[];try{priorIds=JSON.parse(existing.asset_ids);}catch{}
      if(existing.project_id!==projectId||existing.photo_data!==photo||JSON.stringify([...priorIds].sort((a,b)=>a-b))!==JSON.stringify([...ids].sort((a,b)=>a-b)))return json({error:'This upload request was already used for a different selection. Close and start again.'},409);
      photoId=existing.id;
    }else{
      try{
        const inserted=await env.DB.prepare('INSERT INTO shared_lamppost_photos(project_id,photo_data,asset_ids,request_id,created_by,created_at) VALUES(?,?,?,?,?,?)').bind(projectId,photo,JSON.stringify(ids),requestId,user.id,Date.now()).run();
        photoId=Number(inserted.meta.last_row_id);
      }catch{
        const raced=await env.DB.prepare('SELECT id,project_id,photo_data,asset_ids FROM shared_lamppost_photos WHERE request_id=?').bind(requestId).first<{id:number;project_id:number;photo_data:string;asset_ids:string}>();
        if(!raced)return json({error:'Photo could not be stored. Please retry.'},500);
        let racedIds:number[]=[];try{racedIds=JSON.parse(raced.asset_ids);}catch{}
        if(raced.project_id!==projectId||raced.photo_data!==photo||JSON.stringify([...racedIds].sort((a,b)=>a-b))!==JSON.stringify([...ids].sort((a,b)=>a-b)))return json({error:'This upload request was already used for a different selection. Close and start again.'},409);
        photoId=raced.id;
      }
    }
    const updatedAt=Date.now();
    const writes=assets.map(asset=>{
      const photoUrl=`/api/app?action=shared-lamppost-photo&id=${photoId}&assetId=${asset.inventoryDbId}`;
      const next:Record<string,any>={...asset,photoUrl,photoSharedRoad:road.label,photoSharedAt:updatedAt,lastEditedBy:user.id,lastEditedAt:updatedAt};
      delete next.photoOriginalUrl;
      return db.prepare('UPDATE inventory SET data=? WHERE id=?').bind(JSON.stringify(next),asset.inventoryDbId);
    });
    await db.batch(writes);
    return json({ok:true,updated:assets.length,assetIds:ids,road:road.label});
  }
  if(action === "inventory-dictionaries"){
    try{return json(await mutateDictionary(env.DB,user,body));}
    catch(error:any){return json({error:error.message},error.status||400);}
  }
  if (action === "change-password") {
    const currentPassword = String(body.currentPassword ?? "");
    const newPassword = String(body.newPassword ?? "");
    if (newPassword.length < 8) return json({ error: "New password must be at least 8 characters" }, 400);
    const record = await env.DB.prepare("SELECT password_hash AS passwordHash FROM users WHERE id=?").bind(user.id).first<{ passwordHash: string }>();
    if (!record) return json({ error: "Account not found" }, 404);
    const [salt] = record.passwordHash.split(":");
    if ((await passwordHash(currentPassword, salt)) !== record.passwordHash) return json({ error: "Your current password is incorrect" }, 403);
    // Keep the current session alive so changing a password does not sign the user out.
    await db.prepare("UPDATE users SET password_hash=? WHERE id=?").bind(await passwordHash(newPassword, crypto.randomUUID()), user.id).run();
    return json({ ok: true });
  }
  if (action === "profile") {
    const name = String(body.name ?? "").trim();
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!name || !email.includes("@")) return json({ error: "Name and a valid email are required" }, 400);
    const duplicate = await db.prepare("SELECT id FROM users WHERE lower(email)=? AND id<>?").bind(email, user.id).first();
    if (duplicate) return json({ error: "A user with this email already exists" }, 409);
    await db.prepare("UPDATE users SET name=?,email=? WHERE id=?").bind(name, email, user.id).run();
    return json({ ok: true, user: { id: user.id, name, email, role: user.role } });
  }
  if(action === "remove-project-inventory"){
    try{return json(await removeProjectInventory(db,user,body));}
    catch(error:any){return json({error:error.status?error.message:"Unable to remove billboards from the project."},error.status||500);}
  }
  if(action === "assign-central-inventory"){
    try{if(body.newProjectName)projectDates(body);return json(await assignCentralInventory(db,user,body));}
    catch(error:any){return json({error:error.status?error.message:"Unable to assign billboards."},error.status||500);}
  }
  if (action === "inventory-bulk-preview" || action === "inventory-bulk-save") {
    try { return json(await bulkInventoryEdit(db,user,body,action === "inventory-bulk-save")); }
    catch(error:any) { return json({error:error.status ? error.message : "Unable to process the bulk edit. Review again before retrying."},error.status || 500); }
  }
  if (action === "planning-enrich") {
    try {
      if(!["admin","creator","planner"].includes(user.role))return json({error:"Forbidden"},403);
      if(runtimeSecret("LOCATIONIQ_PAUSED_REASON"))return json({error:runtimeSecret("LOCATIONIQ_PAUSED_REASON")},503);
      return json(await enrichLocation(env.DB,user,body,runtimeSecret("LOCATIONIQ_KEY")));
    }
    catch(error:any) { return json({error:error.status ? error.message : "Unable to enrich this billboard. No inventory data was changed."},error.status || 500); }
  }
  if (action === "planner-save") {
    try {if(body.newProjectName)projectDates(body);return json(await savePlanningWorkspace(db,user,body)); }
    catch (error: any) { return json({error:error.status ? error.message : 'Unable to save the plan. No partial changes were applied.'},error.status || 500); }
  }
  if (action === "logout") {
    await db.prepare("DELETE FROM sessions WHERE token=?").bind(cookieToken(request)).run();
    return json({ ok: true }, 200, { "Set-Cookie": "kmk_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
  }
  if(action==="whatsapp-connectivity-test"){
    if(user.role!=="admin"||!validRequestOrigin(request))return json({error:"Only an administrator can send this WhatsApp test."},403);
    try{return json(await queueConnectivityTest({db,actor:user,body,token:runtimeSecret('WHATSAPP_ACCESS_TOKEN')}),202);}
    catch(error:any){return json({error:error.status?error.message:'WhatsApp test preparation did not complete. Check the delivery log before retrying.'},error.status||502);}
  }
  if (action === "whatsapp-demo" && user.role === "admin") {
    const phone = String(body.phone ?? "").trim();
    const mediaUrl = String(body.mediaUrl ?? "").trim();
    const message = String(body.message ?? "").trim() || [
      "Spotlight demo notification.",
      "Billboard: Demo asset",
      "Location: Demo location",
      "Status: Flighted",
      "Map: https://spotlight.co.tz/",
    ].join("\n");
    if (!phone) return json({ error: "Phone number is required" }, 400);
    const result = mediaUrl
      ? await sendWhatsAppMedia(phone, mediaUrl, message, String(body.mediaType ?? "image"))
      : await sendWhatsAppText(phone, message, { previewUrl: true });
    await recordNotificationAudit({
      projectId: Number(body.projectId) || 0,
      assetId: body.assetId ? Number(body.assetId) : null,
      notificationType: "whatsapp_demo",
      channel: "whatsapp",
      recipients: [phone],
      subject: "WhatsApp demo notification",
      status: result.sent ? "sent" : result.skipped ? "skipped" : "failed",
      providerId: result.provider,
      providerResponse: result,
      createdBy: user.id,
      createdAt: Date.now(),
    });
    return json({ ok: result.sent, result });
  }
  if (action === "inventory") {
    const items = Array.isArray(body.items) ? body.items : [];
    const projectId=Number(body.projectId);
    if(!Number.isSafeInteger(projectId)||projectId<=0)return json({error:'Choose a destination project.'},400);
    if(!['admin','creator','planner'].includes(user.role)||!await db.prepare("SELECT id FROM projects WHERE id=? AND (?='admin' OR created_by=? OR EXISTS(SELECT 1 FROM project_users WHERE project_id=projects.id AND user_id=?))").bind(projectId,user.role,user.id,user.id).first())return json({error:'Forbidden'},403);
    const {dictionaries}=await readDictionaries(env.DB);
    let valid;
    try {
      valid = items.filter((item) => validCoordinates(item.lat,item.lng))
        .map((item) => ({ ...validateRegisterFields(item,dictionaries.priority.map(([code]:any)=>code)), projectId,lastEditedBy:user.id,lastEditedAt:Date.now() }));
    } catch(error) { return json({error:error instanceof Error?error.message:'Invalid asset registration fields'},400); }
    if(valid.length!==items.length) return json({error:'Every asset must have valid latitude and longitude coordinates. No records were saved.'},400);
    if (body.importMode || body.previewImport) {
      if(!validRequestOrigin(request))return json({error:"Invalid request origin."},403);
      for (const [index,item] of valid.entries()) {
        if(!String(item.street||'').trim())return json({error:`Row ${index+2} needs a name`},400);
        if(!dictionaries.mediaType.some(([code]:any)=>code===item.mediaType))return json({error:`Row ${index+2} needs a supported board type`},400);
      }
      try{
        const result=await registerProjectImport(db,user,projectId,valid,body.previewImport===true);
        if("created" in result&&result.created)scheduleLocationEnrichment();
        return json(result);
      }catch(error:any){return json({error:error.status?error.message:"The billboard register could not be checked. Try again."},error.status||500);}
    }
    for (const candidate of valid) {
      let item=candidate;
      const sourceId = Number(item.id) || null;
      const exists = await db.prepare(`
        SELECT i.id,i.data
        FROM inventory i
        LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=?
        WHERE ${Number.isSafeInteger(item.inventoryDbId)?'i.id=?':'i.source_id=?'} AND (ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=?)
        LIMIT 1
      `).bind(projectId, Number.isSafeInteger(item.inventoryDbId)?item.inventoryDbId:sourceId, projectId).first<{ id: number;data:string }>();
      if(!exists&&(Number.isSafeInteger(item.inventoryDbId)||sourceId&&await env.DB.prepare('SELECT 1 FROM billboard_merge_archive WHERE retired_asset_id=?').bind(sourceId).first())){
        return json({error:"This billboard was removed, merged, or is no longer in the project. Refresh inventory before saving."},409);
      }
      try{item=restoreInventoryImages(item,exists?JSON.parse(exists.data):null,exists?.id??0);}catch(error:any){return json({error:error.message},error.status||400);}
      let inventoryId = exists?.id ?? 0;
      if (!exists) {
        const result = await db.prepare("INSERT INTO inventory (source_id,data,latitude,longitude,created_at) VALUES (?,?,?,?,?)")
          .bind(sourceId, JSON.stringify(item), Number(item.lat), Number(item.lng), Date.now()).run();
        inventoryId = Number(result.meta.last_row_id);
      } else {
        const stored=JSON.parse(exists.data);
        item={...item,id:stored.id,projectId:stored.projectId??1,flightStatus:stored.flightStatus,flightStage:stored.flightStage,flightStart:stored.flightStart,flightExpiry:stored.flightExpiry,flightDurationDays:stored.flightDurationDays};
        delete item.activeFlightElsewhere;
        await db.prepare("UPDATE inventory SET data=?, latitude=?, longitude=? WHERE id=?")
          .bind(JSON.stringify(item), Number(item.lat), Number(item.lng), exists.id).run();
      }
      if (inventoryId) {
        await db.prepare("INSERT OR IGNORE INTO inventory_projects (inventory_id,project_id,assigned_by,assigned_at) VALUES (?,?,?,?)")
          .bind(inventoryId, projectId, user.id, Date.now()).run();
      }
    }
    scheduleLocationEnrichment();
    return json({ imported: valid.length, rejected: items.length - valid.length });
  }
  if(action==="project-dates"){
    if(!validRequestOrigin(request))return json({error:"Invalid request origin."},403);
    try{await setupCampaignTools(env.DB);return json({dates:await updateProjectDates(db,user,Number(body.projectId),body)});}
    catch(error:any){return json({error:error.message},error.status||400);}
  }
  if (action === "projects" && (user.role === "admin" || user.role === "creator")) {
    if(!validRequestOrigin(request))return json({error:"Invalid request origin."},403);
    let dates;
    try{dates=projectDates(body);}catch(error:any){return json({error:error.message},400);}
    const name=String(body.name||"").trim(), type=String(body.projectType||"Outdoor media").trim();
    if(!name||name.length>200||!type||type.length>100)return json({error:"Enter a project name and type."},400);
    const token = crypto.randomUUID().replaceAll("-", "");
    const code = shareCode();
    await db.batch([
      db.prepare("INSERT INTO projects (name,project_type,share_token,share_code,created_by,created_at) VALUES (?,?,?,?,?,?)").bind(name,type,token,code,user.id,Date.now()),
      insertProjectDates(db,token,dates),
      db.prepare("INSERT INTO project_users (project_id,user_id) SELECT id,? FROM projects WHERE share_token=?").bind(user.id,token),
    ]);
    const project=await db.prepare("SELECT id,name,project_type,share_token,share_code,share_protected,created_by FROM projects WHERE share_token=?").bind(token).first();
    return json({project:{...project,...dates}},201);
  }
  if (action === "assign-billboards-to-project" && (user.role === "admin" || user.role === "creator")) {
    const sourceProjectId = Number(body.sourceProjectId) || 0;
    const targetProjectId = Number(body.targetProjectId) || 0;
    const assetIds = Array.isArray(body.assetIds) ? body.assetIds.map(Number).filter(Boolean) : [];
    if (!sourceProjectId || !targetProjectId || !assetIds.length) {
      return json({ error: "Source project, target project, and selected billboards are required" }, 400);
    }
    if (sourceProjectId === targetProjectId) return json({ error: "Select a different target project" }, 400);
    const sourceAllowed = user.role === "admin" || Boolean(await db.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(sourceProjectId, user.id).first());
    const targetAllowed = user.role === "admin" || Boolean(await db.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(targetProjectId, user.id).first());
    if (!sourceAllowed || !targetAllowed) return json({ error: "Forbidden" }, 403);
    const target = await db.prepare("SELECT id,name FROM projects WHERE id=?").bind(targetProjectId).first<{ id: number; name: string }>();
    if (!target) return json({ error: "Target project not found" }, 404);
    const placeholders = assetIds.map(() => "?").join(",");
    const rows = await db.prepare(`
      SELECT DISTINCT i.id AS inventory_id
      FROM inventory i
      LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=?
      WHERE (ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=?)
        AND CAST(json_extract(i.data,'$.id') AS INTEGER) IN (${placeholders})
    `).bind(sourceProjectId, sourceProjectId, ...assetIds).all<{ inventory_id: number }>();
    const now = Date.now();
    const statements = rows.results.map((row) =>
      db.prepare("INSERT OR IGNORE INTO inventory_projects (inventory_id,project_id,assigned_by,assigned_at) VALUES (?,?,?,?)")
        .bind(row.inventory_id, targetProjectId, user.id, now),
    );
    if (statements.length) await db.batch(statements);
    return json({ ok: true, assigned: rows.results.length, project: target });
  }
  if (action === "project-contacts" && (user.role === "admin" || user.role === "creator")) {
    const now = Date.now();
    const projectId = Number(body.projectId) || 0;
    if (user.role !== "admin" && projectId === 0) return json({ error: "Only admin can set global contacts" }, 403);
    if (projectId) {
      const allowed = user.role === "admin" || Boolean(await db.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
      if (!allowed) return json({ error: "Forbidden" }, 403);
    }
    const name = String(body.name ?? "Project contact").trim();
    const emails = splitContacts(String(body.emails ?? "")).join(",");
    const phones = splitContacts(String(body.phones ?? "")).join(",");
    const isDefault = body.isDefault ? 1 : 0;
    if (body.id) {
      await db.prepare("UPDATE project_contacts SET project_id=?,name=?,emails=?,phones=?,is_default=?,updated_at=? WHERE id=?")
        .bind(projectId, name, emails, phones, isDefault, now, Number(body.id)).run();
    } else {
      await db.prepare("INSERT INTO project_contacts (project_id,name,emails,phones,is_default,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
        .bind(projectId, name, emails, phones, isDefault, user.id, now, now).run();
    }
    const rows = await db.prepare("SELECT * FROM project_contacts WHERE project_id IN (0, ?) ORDER BY is_default DESC, name").bind(projectId).all();
    return json({ contacts: rows.results });
  }
  if(action==='assign-pole-gps'){
    try{return json(await assignPoleGps(db,user,body));}catch(e:any){return json({error:e.message},e.status||400);}
  }
  if (action === "assign-validations" && (user.role === "admin" || user.role === "creator")) {
    const projectId = Number(body.projectId) || 0;
    const assetIds = Array.isArray(body.assetIds) ? body.assetIds.map(Number).filter(Boolean) : [Number(body.assetId)].filter(Boolean);
    const userIds = Array.isArray(body.userIds) ? body.userIds.map(Number).filter(Boolean) : [Number(body.userId)].filter(Boolean);
    if (!projectId || !assetIds.length || !userIds.length) return json({ error: "Project, billboards, and field users are required" }, 400);
    const allowed = user.role === "admin" || Boolean(await db.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
    if (!allowed) return json({ error: "Forbidden" }, 403);
    const fieldUsers = await db.prepare(`SELECT id FROM users WHERE role='field_user' AND id IN (${userIds.map(() => "?").join(",")})`).bind(...userIds).all<{ id: number }>();
    const validUserIds = fieldUsers.results.map((row: { id: number }) => row.id);
    if (!validUserIds.length) return json({ error: "Select at least one field user" }, 400);
    const now = Date.now();
    const statements = [];
    for (const assetId of assetIds) {
      const pole=await db.prepare("SELECT data FROM inventory i WHERE json_extract(data,'$.id')=? AND (COALESCE(json_extract(data,'$.projectId'),1)=? OR EXISTS(SELECT 1 FROM inventory_projects WHERE inventory_id=i.id AND project_id=?))").bind(assetId,projectId,projectId).first<{data:string}>();
      if(!pole)return json({error:'Billboard is not in this project'},400);
      const position=JSON.parse(pole.data);
      if(!validCoordinates(position.lat,position.lng))return json({error:'Billboard must have valid latitude and longitude coordinates before it can be assigned.'},400);
      if(position.positionSource==='estimated-road-stretch')return json({error:'Use Assign GPS verification for estimated poles.'},400);
      for (const assignedTo of validUserIds) {
        statements.push(
          db.prepare("INSERT INTO validation_assignments (project_id,asset_id,assigned_to,status,report,assigned_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(project_id,asset_id,assigned_to) DO UPDATE SET status='assigned',report=excluded.report,completed_at=NULL,assigned_by=excluded.assigned_by,updated_at=excluded.updated_at")
            .bind(projectId, assetId, assignedTo, "assigned", "{}", user.id, now, now),
        );
      }
    }
    if (statements.length) await db.batch(statements);
    return json({ ok: true, assigned: statements.length });
  }
  if (action === "submit-validation" && user.role === "field_user") {
    const assignmentId = Number(body.assignmentId) || 0;
    const verdict = String(body.verdict ?? "").trim();
    if (!assignmentId || !["ok", "issue"].includes(verdict)) return json({ error: "Validation decision is required" }, 400);
    const assignment = await db.prepare("SELECT * FROM validation_assignments WHERE id=? AND assigned_to=?")
      .bind(assignmentId, user.id).first<any>();
    if (!assignment) return json({ error: "Assignment not found" }, 404);
    if(JSON.parse(assignment.report||'{}').purpose==='pole-gps'){
      try{const result=await submitPoleGps(db,user,body,assignment);if(result.locationUpdated)scheduleLocationEnrichment();return json(result);}catch(e:any){return json({error:e.message},e.status||400);}
    }
    const submissionId=String(body.submissionId||'');
    if(submissionId&&JSON.parse(assignment.report||'{}').submissionId===submissionId)return json({ok:true,replayed:true});
    if(assignment.status==='ok'&&JSON.parse(assignment.report||'{}').approvedBy)return json({error:'This validation has already been approved'},409);
    const now = Date.now();
    const report = {
      submissionId,
      verdict,
      issueType: String(body.issueType ?? ""),
      issueDetail: String(body.issueDetail ?? ""),
      customIssue: String(body.customIssue ?? ""),
      photo: String(body.photo ?? ""),
      latitude: Number(body.latitude) || null,
      longitude: Number(body.longitude) || null,
      accuracy: Number(body.accuracy) || null,
      submittedAt: now,
    };
    if ((body.latitude !== undefined && body.latitude !== null || body.longitude !== undefined && body.longitude !== null) && !validCoordinates(body.latitude,body.longitude)) return json({error:'Validation GPS coordinates are invalid.'},400);
    if (!/^data:image\/(jpeg|png|webp);base64,/.test(report.photo)) return json({error:'A validation photo is required'},400);
    if (verdict === 'issue' && !report.issueType.trim()) return json({error:'Select an issue type'},400);
    const validationWrites = [db.prepare("UPDATE validation_assignments SET status=?,report=?,completed_at=?,updated_at=? WHERE id=?")
      .bind(verdict, JSON.stringify(report), now, now, assignmentId)];
    if (verdict === "ok" && report.photo) {
      const row = await db.prepare(`
        SELECT i.id,i.data
        FROM inventory i
        LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=?
        WHERE (ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=?)
          AND CAST(json_extract(i.data,'$.id') AS INTEGER)=?
        LIMIT 1
      `).bind(Number(assignment.project_id), Number(assignment.project_id), Number(assignment.asset_id)).first<{ id: number; data: string }>();
      if (row) {
        const data = JSON.parse(row.data);
        data.photoUrl = report.photo;
        data.validationStatus = "ok";
        data.validatedAt = now;
        data.validatedBy = user.id;
        validationWrites.push(db.prepare("UPDATE inventory SET data=? WHERE id=?").bind(JSON.stringify(data), row.id));
      }
    }
    await db.batch(validationWrites);
    return json({ ok: true });
  }
  if (action === "approve-validation" && user.role === "admin") {
    const assignmentId = Number(body.assignmentId) || 0;
    const remark = String(body.remark ?? "").trim();
    if (!assignmentId) return json({ error: "Validation assignment is required" }, 400);
    if (!remark) return json({ error: "Approval remark is required" }, 400);
    const assignment = await db.prepare("SELECT * FROM validation_assignments WHERE id=?")
      .bind(assignmentId).first<any>();
    if (!assignment) return json({ error: "Assignment not found" }, 404);
    const now = Date.now();
    const report = {
      ...JSON.parse(assignment.report || "{}"),
      adminRemark: remark,
      approvedBy: user.id,
      approvedByName: user.name,
      approvedAt: now,
    };
    await db.prepare("UPDATE validation_assignments SET status='ok',report=?,completed_at=?,updated_at=? WHERE id=?")
      .bind(JSON.stringify(report), now, now, assignmentId).run();
    const row = await db.prepare(`
      SELECT i.id,i.data
      FROM inventory i
      LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=?
      WHERE (ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=?)
        AND CAST(json_extract(i.data,'$.id') AS INTEGER)=?
      LIMIT 1
    `).bind(Number(assignment.project_id), Number(assignment.project_id), Number(assignment.asset_id)).first<{ id: number; data: string }>();
    if (row) {
      const data = JSON.parse(row.data);
      data.validationStatus = "ok";
      data.validationRemark = remark;
      data.validatedAt = now;
      data.validatedBy = user.id;
      if (!data.photoUrl && report.photo) data.photoUrl = report.photo;
      await db.prepare("UPDATE inventory SET data=? WHERE id=?").bind(JSON.stringify(data), row.id).run();
    }
    return json({ ok: true, assignment: { ...assignment, status: "ok", report, completed_at: now, updated_at: now } });
  }
  if (action === "flight-schedule" && (user.role === "admin" || user.role === "creator" || user.role === "planner")) {
    const projectId = Number(body.projectId) || 0;
    const assetIds = [...new Set<number>((Array.isArray(body.assetIds) ? body.assetIds.map(Number) : [Number(body.assetId)]).filter(Number.isSafeInteger))];
    if (!projectId || !assetIds.length) return json({ error: "Project and billboards are required" }, 400);
    const allowed = Boolean(await db.prepare("SELECT id FROM projects WHERE id=? AND (?='admin' OR created_by=? OR EXISTS(SELECT 1 FROM project_users WHERE project_id=projects.id AND user_id=?))").bind(projectId,user.role,user.id,user.id).first());
    if (!allowed) return json({ error: "Forbidden" }, 403);
    const targets=await db.prepare(`SELECT i.id,CAST(json_extract(i.data,'$.id') AS INTEGER) assetId,COALESCE(json_extract(i.data,'$.projectId'),1) sourceProject
     FROM inventory i WHERE i.id IN (${projectInventoryIds}) AND CAST(json_extract(i.data,'$.id') AS INTEGER) IN (SELECT value FROM json_each(?))`)
     .bind(projectId,projectId,JSON.stringify(assetIds)).all();
    const targetsByAsset=new Map((targets.results as {id:number;assetId:number;sourceProject:number}[]).map(row=>[row.assetId,row]));
    if(targets.results.length!==assetIds.length||targetsByAsset.size!==assetIds.length)return json({error:"One or more billboard records are missing or ambiguous in this project."},409);
    const now = Date.now();
    const stage = String(body.stage ?? "design");
    const flightStatus = normalizedFlightStatus(stage, String(body.flightStatus ?? (stage === "flighted" ? "flighted" : "unflighted")));
    const startAt = body.startAt ? Number(body.startAt) : (flightStatus === "flighted" ? now : null);
    const durationDays = Number(body.durationDays) || 0;
    const endAt = body.endAt ? Number(body.endAt) : (startAt && durationDays ? startAt + durationDays * 86400000 : null);
    const reminderDays = Number(body.reminderDays) || 0;
    const note = String(body.note ?? "");
    const previousSchedules = await db.prepare(`SELECT asset_id,stage,flight_status,start_at,end_at,duration_days FROM flight_schedules WHERE project_id=?`).bind(projectId).all();
    const previousByAsset = new Map((previousSchedules.results as any[]).map((row) => [Number(row.asset_id), row]));
    const flightedAssetIds = assetIds.filter((assetId: number) => previousByAsset.get(Number(assetId))?.flight_status !== 'flighted');
    const deflightedAssetIds = assetIds.filter((assetId) => ["flighted","expired"].includes(previousByAsset.get(assetId)?.flight_status) && flightStatus === "deflighted");
    const scheduleWrites=[];
    const datesByAsset=new Map<number,{startAt:number|null;endAt:number|null}>();
    for (const assetId of assetIds) {
      const previous = previousByAsset.get(Number(assetId));
      const effectiveStart=flightStatus==='deflighted'&&previous?previous.start_at:body.startAt?startAt:previous?.flight_status==='flighted'?previous.start_at:startAt;
      const effectiveEnd=flightStatus==='deflighted'&&previous?previous.end_at:body.endAt?endAt:effectiveStart&&durationDays?effectiveStart+durationDays*86400000:null;
      datesByAsset.set(assetId,{startAt:effectiveStart,endAt:effectiveEnd});
      scheduleWrites.push(db.prepare("INSERT INTO flight_schedules (project_id,asset_id,stage,flight_status,start_at,end_at,duration_days,reminder_days,note,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,asset_id) DO UPDATE SET stage=excluded.stage,flight_status=excluded.flight_status,start_at=excluded.start_at,end_at=excluded.end_at,duration_days=excluded.duration_days,reminder_days=excluded.reminder_days,note=excluded.note,created_by=excluded.created_by,updated_at=excluded.updated_at")
        .bind(projectId, assetId, stage, flightStatus, effectiveStart, effectiveEnd, flightStatus==='deflighted'&&previous?previous.duration_days:durationDays, reminderDays, note, user.id, now, now));
      const target=targetsByAsset.get(assetId);
      if(target?.sourceProject===projectId)scheduleWrites.push(db.prepare("UPDATE inventory SET data=json_set(data,'$.flightStatus',?,'$.flightStage',?,'$.flightExpiry',?) WHERE id=? AND COALESCE(json_extract(data,'$.projectId'),1)=?").bind(flightStatus,stage,effectiveEnd??"",target.id,projectId));
    }
    await db.batch(scheduleWrites);
    if (flightStatus === "flighted" && flightedAssetIds.length) {
      const contacts = await db.prepare("SELECT * FROM project_contacts WHERE project_id IN (0, ?)").bind(projectId).all<any>();
      const emails = [...new Set((contacts.results as any[]).flatMap((row) => splitContacts(row.emails)))];
      const phones = [...new Set((contacts.results as any[]).flatMap((row) => splitContacts(row.phones)))];
      const project = await db.prepare("SELECT name FROM projects WHERE id=?").bind(projectId).first<{ name: string }>();
      const inventory = await db.prepare(`
        SELECT i.data
        FROM inventory i
        LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=?
        WHERE ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=?
        ORDER BY i.id
      `).bind(projectId, projectId).all<{ data: string }>();
      const items = inventory.results.map((row) => JSON.parse(row.data)).filter((item) => flightedAssetIds.includes(Number(item.id)));
      const projectName = project?.name ?? "project";
      const fallbackItems = items.length ? items : flightedAssetIds.map((assetId) => ({ id: assetId }));
      for (const item of items.length ? items : [{}]) {
        const subject = flightNotificationSubject(item);
        const emailResult: any = await sendResendEmail(emails, subject, flightNotificationHtml([item], projectName, startAt, durationDays, endAt, note),{projectId,assetId:item.id,eventKey:`flighted:${projectId}:${item.id}:${now}`});
        await recordNotificationAudit({
          projectId,
          assetId: Number(item.id) || null,
          notificationType: "flighted",
          channel: "email",
          recipients: emails,
          subject,
          status: emailResult.error ? "failed" : emailResult.skipped ? "skipped" : "sent",
          providerId: emailResult.providerId,
          providerResponse: emailResult,
          createdBy: user.id,
          createdAt: now,
        });
      }
      for (const item of fallbackItems) {
        const smsMessage = flightNotificationText(item, projectName, startAt, durationDays, endAt, note);
        const sms = await Promise.all(phones.map(async (phone) => {
          const smsResult: any = await sendSmsText(phone, smsMessage,{projectId,assetId:item.id,eventKey:`flighted:${projectId}:${item.id}:${now}`});
          return { phone, api: smsResult };
        }));
        await recordNotificationAudit({
          projectId,
          assetId: Number(item.id) || null,
          notificationType: "flighted",
          channel: "sms",
          recipients: phones,
          subject: `SMS ${flightNotificationSubject(item)}`,
          status: sms.some((result) => result.api?.sent) ? "sent" : sms.some((result) => result.api?.skipped) ? "skipped" : "failed",
          providerResponse: sms,
          createdBy: user.id,
          createdAt: now,
        });
      }
      const whatsapp = [];
      for (const item of fallbackItems) whatsapp.push(...await sendWhatsAppUtility(
        flightNotificationSubject(item),phones,utilityFlight({
          project:projectName,location:billboardSpecificLocation(item),dimension:billboardDimension(item),
          vendor:attrValue(item,["vendor","owner","VENDOR"],"Vendor not recorded"),
          ...datesByAsset.get(Number(item.id)),days:durationDays,photoAssetId:targetsByAsset.get(Number(item.id))?.id,
        }),{projectId,assetId:Number(item.id),eventKey:`flighted:${projectId}:${item.id}:${now}`},
      ));
      await processNotifications();
      return json({ ok: true, whatsapp, sms: { billboards: fallbackItems.length, recipients: phones.length } });
    }
    if (deflightedAssetIds.length) {
      const contacts = await db.prepare("SELECT * FROM project_contacts WHERE project_id IN (0, ?)").bind(projectId).all<any>();
      const emails = [...new Set((contacts.results as any[]).flatMap((row) => splitContacts(row.emails)))];
      const phones = [...new Set((contacts.results as any[]).flatMap((row) => splitContacts(row.phones)))];
      const project = await db.prepare("SELECT name FROM projects WHERE id=?").bind(projectId).first<{ name: string }>();
      const inventory = await db.prepare(`
        SELECT i.data
        FROM inventory i
        LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=?
        WHERE ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=?
        ORDER BY i.id
      `).bind(projectId, projectId).all<{ data: string }>();
      const items = inventory.results.map((row) => JSON.parse(row.data)).filter((item) => deflightedAssetIds.includes(Number(item.id)));
      const projectName = project?.name ?? "project";
      const fallbackItems = items.length ? items : deflightedAssetIds.map((assetId) => ({ id: assetId }));
      for (const item of fallbackItems) {
        const subject = unflightNotificationSubject(item);
        const emailResult: any = await sendResendEmail(emails, subject, unflightNotificationHtml([item], projectName, now, note),{projectId,assetId:item.id,eventKey:`deflighted:${projectId}:${item.id}:${now}`});
        await recordNotificationAudit({
          projectId,
          assetId: Number(item.id) || null,
          notificationType: "deflighted",
          channel: "email",
          recipients: emails,
          subject,
          status: emailResult.error ? "failed" : emailResult.skipped ? "skipped" : "sent",
          providerId: emailResult.providerId,
          providerResponse: emailResult,
          createdBy: user.id,
          createdAt: now,
        });
      }
      const smsResults = [];
      for (const item of fallbackItems) {
        const smsMessage = unflightNotificationText(item, projectName, now, note);
        const sms = await Promise.all(phones.map(async (phone) => {
          const smsResult: any = await sendSmsText(phone, smsMessage,{projectId,assetId:item.id,eventKey:`deflighted:${projectId}:${item.id}:${now}`});
          return { phone, api: smsResult };
        }));
        smsResults.push({ assetId: Number(item.id) || null, sms });
        await recordNotificationAudit({
          projectId,
          assetId: Number(item.id) || null,
          notificationType: "deflighted",
          channel: "sms",
          recipients: phones,
          subject: `SMS ${unflightNotificationSubject(item)}`,
          status: sms.some((result) => result.api?.sent) ? "sent" : sms.some((result) => result.api?.skipped) ? "skipped" : "failed",
          providerResponse: sms,
          createdBy: user.id,
          createdAt: now,
        });
      }
      const whatsapp = [];
      for (const item of fallbackItems) whatsapp.push(...await sendWhatsAppUtility(
        unflightNotificationSubject(item),phones,utilityFlight({
          project:projectName,location:billboardSpecificLocation(item),dimension:billboardDimension(item),
          vendor:attrValue(item,["vendor","owner","VENDOR"],"Vendor not recorded"),removedAt:now,
        }),{projectId,assetId:Number(item.id),eventKey:`deflighted:${projectId}:${item.id}:${now}`},
      ));
      await processNotifications();
      return json({ ok: true, whatsapp, sms: { billboards: fallbackItems.length, recipients: phones.length, details: smsResults } });
    }
    return json({ ok: true });
  }
  if (action === "send-flight-reminders" && (user.role === "admin" || user.role === "creator")) {
    const projectId = Number(body.projectId) || 0;
    return json(await runFlightExpiryReminderCheck(projectId, user.id));
  }
  if (action === "share-mode" && (user.role === "admin" || user.role === "creator")) {
    const projectId = Number(body.projectId) || 0;
    const isProtected = body.protected !== false;
    if (!projectId) return json({ error: "Project required" }, 400);
    const allowed = user.role === "admin" || Boolean(await db.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
    if (!allowed) return json({ error: "Forbidden" }, 403);
    const existing = await db.prepare("SELECT share_code FROM projects WHERE id=?").bind(projectId).first<{ share_code: string }>();
    if (!existing) return json({ error: "Project not found" }, 404);
    const nextCode = existing.share_code || shareCode();
    await db.prepare("UPDATE projects SET share_protected=?, share_code=? WHERE id=?")
      .bind(isProtected ? 1 : 0, nextCode, projectId).run();
    const project = await db.prepare("SELECT id,name,project_type,share_token,share_code,share_protected FROM projects WHERE id=?")
      .bind(projectId).first();
    return json({ project });
  }
  if (action === "plans" && user.role !== "viewer") {
    const projectId = Number(body.projectId) || 1;
    if (body.id) {
      await db.prepare("UPDATE campaign_plans SET name=?,data=?,note=?,updated_at=? WHERE id=? AND (user_id=? OR ?='admin')")
        .bind(String(body.name), JSON.stringify(body.data ?? {}), String(body.note ?? ""), Date.now(), Number(body.id), user.id, user.role).run();
      return json({ ok: true });
    }
    const result = await db.prepare("INSERT INTO campaign_plans (project_id,user_id,name,data,note,updated_at) VALUES (?,?,?,?,?,?)")
      .bind(projectId, user.id, String(body.name || "Untitled plan"), JSON.stringify(body.data ?? {}), String(body.note ?? ""), Date.now()).run();
    return json({ id: result.meta.last_row_id }, 201);
  }
  if (action === "plan") {
    await db.prepare("INSERT INTO plans (user_id,data,note,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data,note=excluded.note,updated_at=excluded.updated_at")
      .bind(user.id, JSON.stringify(body.plan ?? {}), String(body.note ?? ""), Date.now()).run();
    return json({ ok: true });
  }
  if (action === "delete-inventory" && (user.role === "admin" || user.role === "creator")) {
    const sourceId = Number(body.id);
    const projectId = Number(body.projectId) || 1;
    if (!sourceId) return json({ error: "Invalid id" }, 400);
    const allowed = user.role === "admin" || Boolean(await db.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
    if (!allowed) return json({ error: "Forbidden" }, 403);
    const rows = await db.prepare(`
      SELECT DISTINCT i.id
      FROM inventory i
      LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=?
      WHERE i.source_id=? AND (ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=?)
    `).bind(projectId, sourceId, projectId).all<{ id: number }>();
    if (rows.results.length) {
      await db.batch(rows.results.map((row) =>
        db.prepare("DELETE FROM inventory_projects WHERE inventory_id=? AND project_id=?").bind(row.id, projectId),
      ));
    } else {
      await db.prepare("DELETE FROM inventory WHERE source_id=? AND COALESCE(json_extract(data,'$.projectId'),1)=?")
        .bind(sourceId, projectId).run();
    }
    return json({ ok: true });
  }
  if (action === "clear-inventory" && (user.role === "admin" || user.role === "creator")) {
    const projectId = Number(body.projectId) || 0;
    if (!projectId) return json({ error: "Project is required" }, 400);
    const allowed = user.role === "admin" || Boolean(await db.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
    if (!allowed) return json({ error: "Forbidden" }, 403);
    const count = await db.prepare(`
      SELECT COUNT(DISTINCT i.id) AS total
      FROM inventory i
      LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=?
      WHERE ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=?
    `).bind(projectId, projectId).first<{ total: number }>();
    await db.prepare("DELETE FROM inventory_projects WHERE project_id=?").bind(projectId).run();
    await db.prepare("DELETE FROM inventory WHERE COALESCE(json_extract(data,'$.projectId'),1)=? AND id NOT IN (SELECT inventory_id FROM inventory_projects)")
      .bind(projectId).run();
    return json({ ok: true, deleted: count?.total ?? 0 });
  }
  if (action === "delete-project" && (user.role === "admin" || user.role === "creator")) {
    const projectId = Number(body.projectId) || 0;
    if (!projectId) return json({ error: "Project is required" }, 400);
    const project = await db.prepare("SELECT id,name,created_by FROM projects WHERE id=?")
      .bind(projectId).first<{ id: number; name: string; created_by: number }>();
    if (!project) return json({ error: "Project not found" }, 404);
    if (user.role !== "admin" && Number(project.created_by) !== user.id) {
      return json({ error: "Only the project creator can delete this project" }, 403);
    }
    const inventoryCount = await db.prepare(`
      SELECT COUNT(DISTINCT i.id) AS total
      FROM inventory i
      LEFT JOIN inventory_projects ip ON ip.inventory_id=i.id AND ip.project_id=?
      WHERE ip.project_id IS NOT NULL OR COALESCE(json_extract(i.data,'$.projectId'),1)=?
    `).bind(projectId, projectId).first<{ total: number }>();
    await db.batch([
      db.prepare("DELETE FROM field_photos WHERE collection_id IN (SELECT id FROM field_collections WHERE COALESCE(project_id,1)=?)").bind(projectId),
      db.prepare("DELETE FROM field_collections WHERE COALESCE(project_id,1)=?").bind(projectId),
      db.prepare("DELETE FROM missions WHERE project_id=?").bind(projectId),
      db.prepare("DELETE FROM flight_schedules WHERE project_id=?").bind(projectId),
      db.prepare("DELETE FROM project_contacts WHERE project_id=?").bind(projectId),
      db.prepare("DELETE FROM campaign_plans WHERE project_id=?").bind(projectId),
      db.prepare("DELETE FROM project_users WHERE project_id=?").bind(projectId),
      db.prepare("DELETE FROM inventory_projects WHERE project_id=?").bind(projectId),
      db.prepare("DELETE FROM inventory WHERE COALESCE(json_extract(data,'$.projectId'),1)=? AND id NOT IN (SELECT inventory_id FROM inventory_projects)").bind(projectId),
      db.prepare("DELETE FROM projects WHERE id=?").bind(projectId),
    ]);
    return json({ ok: true, deletedProject: project.name, deletedInventory: inventoryCount?.total ?? 0 });
  }
  if (action === "users" && user.role === "admin") {
    const name = String(body.name ?? "").trim();
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    if (!name || !email.includes("@") || password.length < 8) {
      return json({ error: "Name, valid email, and an 8+ character password are required" }, 400);
    }
    const duplicate = await db.prepare("SELECT id FROM users WHERE lower(email)=?").bind(email).first();
    if (duplicate) return json({ error: "A user with this email already exists" }, 409);
    const salt = crypto.randomUUID();
    const hash = await passwordHash(password, salt);
    const validRoles = ["admin","creator","planner","viewer","field_user"];
    await db.prepare("INSERT INTO users (name,email,password_hash,role,created_at) VALUES (?,?,?,?,?)")
      .bind(name, email, hash, validRoles.includes(body.role) ? body.role : "viewer", Date.now()).run();
    const newUser = await db.prepare("SELECT id FROM users WHERE email=?").bind(email).first<{ id: number }>();
    if (newUser && body.projectId) await db.prepare("INSERT OR IGNORE INTO project_users (project_id,user_id) VALUES (?,?)").bind(Number(body.projectId), newUser.id).run();
    return json({ ok: true }, 201);
  }
  if (action === "update-user" && user.role === "admin") {
    const targetId = Number(body.id);
    const name = String(body.name ?? "").trim();
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const validRoles = ["admin","creator","planner","viewer","field_user"];
    if (!targetId || !name || !email.includes("@")) return json({ error: "Name and a valid email are required" }, 400);
    if (!validRoles.includes(body.role)) return json({ error: "Invalid role" }, 400);
    if (password && password.length < 8) return json({ error: "New password must be 8+ characters" }, 400);
    if (targetId === user.id && body.role !== "admin") return json({ error: "You cannot remove your own administrator role" }, 400);
    const existing = await db.prepare("SELECT id FROM users WHERE id=?").bind(targetId).first();
    if (!existing) return json({ error: "User not found" }, 404);
    const duplicate = await db.prepare("SELECT id FROM users WHERE lower(email)=? AND id<>?").bind(email, targetId).first();
    if (duplicate) return json({ error: "A user with this email already exists" }, 409);
    const statements = [db.prepare("UPDATE users SET name=?,email=?,role=? WHERE id=?").bind(name, email, body.role, targetId)];
    if (password) {
      const hash = await passwordHash(password, crypto.randomUUID());
      statements.push(db.prepare("UPDATE users SET password_hash=? WHERE id=?").bind(hash, targetId));
      if (targetId !== user.id) statements.push(db.prepare("DELETE FROM sessions WHERE user_id=?").bind(targetId));
    }
    if (Array.isArray(body.projectIds)) {
      const projectIds = body.projectIds.map(Number).filter((id: number) => Number.isInteger(id) && id > 0);
      statements.push(db.prepare("DELETE FROM project_users WHERE user_id=?").bind(targetId));
      for (const projectId of projectIds) {
        statements.push(db.prepare("INSERT OR IGNORE INTO project_users (project_id,user_id) VALUES (?,?)").bind(projectId, targetId));
      }
    }
    await db.batch(statements);
    return json({ ok: true });
  }
  if (action === "logout-others") {
    const token = cookieToken(request);
    await db.prepare("DELETE FROM sessions WHERE user_id=? AND token<>?").bind(user.id, token).run();
    return json({ ok: true });
  }
  if (action === "reset-password" && user.role === "admin") {
    const targetId = Number(body.userId);
    const password = String(body.password ?? "");
    if (!targetId || password.length < 8) return json({ error: "An 8+ character password is required" }, 400);
    const salt = crypto.randomUUID();
    const hash = await passwordHash(password, salt);
    await db.batch([
      db.prepare("UPDATE users SET password_hash=? WHERE id=?").bind(hash, targetId),
      db.prepare("DELETE FROM sessions WHERE user_id=?").bind(targetId),
    ]);
    return json({ ok: true });
  }
  if (action === "user-groups" && (user.role === "admin" || user.role === "creator")) {
    if (body.id) {
      await db.prepare("UPDATE user_groups SET name=?,description=? WHERE id=?").bind(String(body.name), String(body.description ?? ""), Number(body.id)).run();
      return json({ ok: true });
    }
    const result = await db.prepare("INSERT INTO user_groups (name,description,created_by,created_at) VALUES (?,?,?,?)")
      .bind(String(body.name), String(body.description ?? ""), user.id, Date.now()).run();
    return json({ id: result.meta.last_row_id }, 201);
  }
  if (action === "group-members" && (user.role === "admin" || user.role === "creator")) {
    const groupId = Number(body.groupId);
    if (!groupId) return json({ error: "Group is required" }, 400);
    if (Array.isArray(body.userIds)) {
      const requestedIds = [...new Set(body.userIds.map(Number).filter(Boolean))];
      await db.prepare("DELETE FROM user_group_members WHERE group_id=?").bind(groupId).run();
      if (requestedIds.length) {
        await db.batch(requestedIds.map((id) => db.prepare("INSERT OR IGNORE INTO user_group_members (group_id,user_id) SELECT ?,id FROM users WHERE id=? AND role='field_user'").bind(groupId, id)));
      }
      return json({ ok: true, memberCount: requestedIds.length });
    }
    const userId = Number(body.userId);
    if (body.remove) {
      await db.prepare("DELETE FROM user_group_members WHERE group_id=? AND user_id=?").bind(groupId, userId).run();
    } else {
      await db.prepare("INSERT OR IGNORE INTO user_group_members (group_id,user_id) VALUES (?,?)").bind(groupId, userId).run();
    }
    return json({ ok: true });
  }
  if (action === "missions" && (user.role === "admin" || user.role === "creator")) {
    const now = Date.now();
    const projectId = Number(body.projectId) || 1;
    const allowed = user.role === "admin" || Boolean(await db.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
    if (!allowed) return json({ error: "Forbidden" }, 403);
    const assignedUsers = JSON.stringify(body.assignedUsers ?? []);
    const assignedGroups = JSON.stringify(body.assignedGroups ?? []);
    const config = JSON.stringify(body.config ?? {});
    if (body.id) {
      await db.prepare("UPDATE missions SET project_id=?,name=?,description=?,status=?,config=?,boundary_id=?,assigned_users=?,assigned_groups=?,updated_at=? WHERE id=?")
        .bind(projectId, String(body.name), String(body.description ?? ""), String(body.status ?? "active"), config, body.boundaryId ? Number(body.boundaryId) : null, assignedUsers, assignedGroups, now, Number(body.id)).run();
      return json({ ok: true });
    }
    const result = await db.prepare("INSERT INTO missions (project_id,name,description,status,config,boundary_id,assigned_users,assigned_groups,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .bind(projectId, String(body.name), String(body.description ?? ""), "active", config, body.boundaryId ? Number(body.boundaryId) : null, assignedUsers, assignedGroups, user.id, now, now).run();
    return json({ id: result.meta.last_row_id }, 201);
  }
  if (action === "delete-mission" && (user.role === "admin" || user.role === "creator")) {
    const missionId = Number(body.id) || 0;
    const projectId = Number(body.projectId) || 0;
    if (!missionId || !projectId) return json({ error: "Mission and project are required" }, 400);
    const mission = await db.prepare("SELECT id,name,project_id FROM missions WHERE id=? AND project_id=?")
      .bind(missionId, projectId).first<{ id: number; name: string; project_id: number }>();
    if (!mission) return json({ error: "Mission not found" }, 404);
    const allowed = user.role === "admin" || Boolean(await db.prepare("SELECT 1 FROM project_users WHERE project_id=? AND user_id=?").bind(projectId, user.id).first());
    if (!allowed) return json({ error: "Forbidden" }, 403);
    await db.prepare("DELETE FROM missions WHERE id=? AND project_id=?").bind(missionId, projectId).run();
    return json({ ok: true, deletedMission: mission.name });
  }
  if (action === "field-collections") {
    if (user.role !== "field_user") return json({ error: "Only field users can submit field collections" }, 403);
    const missionId = Number(body.missionId);
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);
    if (!missionId || !validCoordinates(body.latitude,body.longitude)) {
      return json({ error: "Mission and valid GPS coordinates are required" }, 400);
    }
    const mission = await db.prepare("SELECT project_id,assigned_users,assigned_groups,status FROM missions WHERE id=?").bind(missionId).first<any>();
    if (!mission || mission.status !== "active") return json({ error: "Mission is unavailable" }, 404);
    const direct = JSON.parse(mission.assigned_users || "[]").includes(user.id);
    const memberships = await db.prepare("SELECT group_id FROM user_group_members WHERE user_id=?").bind(user.id).all<{ group_id: number }>();
    const assignedGroups = new Set(JSON.parse(mission.assigned_groups || "[]"));
    const throughGroup = memberships.results.some((row) => assignedGroups.has(row.group_id));
    if (!direct && !throughGroup) return json({ error: "This mission is not assigned to you" }, 403);
    const now = Date.now();
    const requestKey=`collection:${user.id}:${String(body.submissionId||crypto.randomUUID())}`;
    const receipt=await db.prepare('SELECT result_id FROM sync_receipts WHERE request_key=? AND user_id=?').bind(requestKey,user.id).first<any>();
    if(receipt)return json({id:receipt.result_id,replayed:true});
    const statements=[
      db.prepare('INSERT INTO sync_receipts(request_key,user_id,action) VALUES(?,?,?)').bind(requestKey,user.id,'field-collections'),
      db.prepare("INSERT INTO field_collections (project_id,mission_id,user_id,status,data,latitude,longitude,accuracy,created_at) VALUES (?,?,?,?,?,?,?,?,?)").bind(Number(mission.project_id)||1,missionId,user.id,'pending',JSON.stringify({...body.data,_submissionKey:requestKey}),latitude,longitude,Number(body.accuracy)||0,now),
      db.prepare(`UPDATE sync_receipts SET result_id=(SELECT id FROM field_collections WHERE user_id=? AND json_extract(data,'$._submissionKey')=?),completed=1 WHERE request_key=?`).bind(user.id,requestKey,requestKey),
      ...(Array.isArray(body.photos)?body.photos:[]).map((photo:any)=>db.prepare(`INSERT INTO field_photos(collection_id,photo_type,photo_data,caption,created_at) SELECT result_id,?,?,?,? FROM sync_receipts WHERE request_key=?`).bind(String(photo.type||'billboard'),String(photo.data),String(photo.caption||''),now,requestKey))
    ];
    let collectionId;
    try{const results=await db.batch(statements);collectionId=results[1].meta.last_row_id;}
    catch(error){const repeated=await db.prepare('SELECT result_id FROM sync_receipts WHERE request_key=? AND completed=1').bind(requestKey).first<any>();if(repeated)return json({id:repeated.result_id,replayed:true});throw error;}
    return json({ id: collectionId }, 201);
  }
  if (action === "field-photos") {
    const collectionId = Number(body.collectionId);
    const now = Date.now();
    const photos = Array.isArray(body.photos) ? body.photos : [{ data: body.data, type: body.type ?? "billboard", caption: body.caption ?? "" }];
    for (const photo of photos) {
      await db.prepare("INSERT INTO field_photos (collection_id,photo_type,photo_data,caption,created_at) VALUES (?,?,?,?,?)")
        .bind(collectionId, String(photo.type ?? "billboard"), String(photo.data), String(photo.caption ?? ""), now).run();
    }
    return json({ ok: true }, 201);
  }
  if (action === "validate-collection" && (user.role === "admin" || user.role === "creator")) {
    const status = body.status === "rejected" ? "rejected" : "validated";
    await db.prepare("UPDATE field_collections SET status=?,validated_by=?,validated_at=? WHERE id=?")
      .bind(status, user.id, Date.now(), Number(body.id)).run();
    return json({ ok: true });
  }
  if (action === "boundaries" && (user.role === "admin" || user.role === "creator")) {
    const geojson = typeof body.geojson === "string" ? body.geojson : JSON.stringify(body.geojson);
    const parsed = JSON.parse(geojson);
    const levels: string[] = [];
    if (parsed.features?.length) {
      const props = parsed.features[0].properties ?? {};
      for (const key of ["Region","District","Ward","Shehia","Street","Village","Mtaa"]) {
        if (key in props) levels.push(key);
      }
    }
    const result = await db.prepare("INSERT INTO admin_boundaries (name,boundary_type,geojson,levels,uploaded_by,created_at) VALUES (?,?,?,?,?,?)")
      .bind(String(body.name ?? "Boundary"), String(body.boundaryType ?? "mainland"), geojson, JSON.stringify(levels), user.id, Date.now()).run();
    return json({ id: result.meta.last_row_id, levels }, 201);
  }
  return json({ error: "Not found" }, 404);
}

export async function DELETE(request: Request) {
  const user = await currentUser(request);
  if (!user || user.role !== "admin") return json({ error: "Forbidden" }, 403);
  const db = auditedDatabase(env.DB,user);
  const url = new URL(request.url);
  const action = url.searchParams.get("action") ?? "user";
  const id = Number(url.searchParams.get("id"));
  if (!id) return json({ error: "Invalid id" }, 400);
  if (action === "group") {
    await db.batch([
      db.prepare("DELETE FROM user_group_members WHERE group_id=?").bind(id),
      db.prepare("DELETE FROM user_groups WHERE id=?").bind(id),
    ]);
    return json({ ok: true });
  }
  if (id === user.id) return json({ error: "You cannot remove your own account" }, 400);
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE user_id=?").bind(id),
    db.prepare("DELETE FROM user_group_members WHERE user_id=?").bind(id),
    db.prepare("DELETE FROM project_users WHERE user_id=?").bind(id),
    db.prepare("DELETE FROM plans WHERE user_id=?").bind(id),
    db.prepare("DELETE FROM campaign_plans WHERE user_id=?").bind(id),
    db.prepare("DELETE FROM users WHERE id=?").bind(id),
  ]);
  return json({ ok: true });
}

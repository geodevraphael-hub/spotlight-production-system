"use client";
import useImageCache,{invalidateImageCache} from './useImageCache';
import DeleteProjectModal from './DeleteProjectModal';
import {DEFAULT_DICTIONARIES} from './inventory-dictionaries.mjs';
import SearchSelect from './SearchSelect';

import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from 'react';
import WorkspaceDock, {type WorkspaceGroup,type WorkspaceItem} from './WorkspaceDock';
import FieldMapArt from './FieldMapArt';
import WorkspacePagination,{useWorkspacePage} from './WorkspacePagination';
import type { DecisionSettings } from './PlanningDecision';
import { defaultDecision, decisionSettings } from './planning-decision.mjs';
import { markerSize, markerHtml, markerState } from './map-symbols.mjs';
import {mapOverview} from './map-overview.mjs';
import { InventorySummary, PlanSelectionButton, PlanningMapLegend } from './PlannerUI';
import {centralProjectView} from './central-map.mjs';
import {groupLamppostRoutes,uniqueImageReferences} from './lamppost-routes.mjs';
import {validGpsCoordinates} from './tanzania-map.mjs';
import './central-map.css';
import {assetPriority,installationCount,registrationNumber,mediaGroup,attributeLabel,isTransportAttribute} from './asset-register.mjs';
import {emptyGeoFilters,matchesGeography,inventoryGeography} from './inventory-workflow.mjs';
import { mapCsvHeaders, normalizeCsvHeader, parseCsvDimensionMeters, parseCsvDimensions, parseCsvNumber } from './csv-import.mjs';
import './operations.css';
import {
  BarChart3,
  Check,
  ChevronDown,
  Download,
  Eye,
  EyeOff,
  FileUp,
  FileDown,
  Layers3,
  Image as ImageIcon,
  ClipboardList,
  Users,
  LocateFixed,
  LockKeyhole,
  MapPin,
  Maximize2,
  Move,
  PanelLeftClose,
  Plus,
  Search,
  SlidersHorizontal,
  CalendarDays,
  LayoutDashboard,
  ChartNoAxesCombined,
  ReceiptText,
  Settings2,
  Workflow,
  Trash2,
  UserCog,
  X,
  RefreshCw,
  Scan,
  SquareDashedMousePointer,
  Save,
  Pencil,
  LogOut,
} from "lucide-react";
import type {
  Map as LeafletMap,
  Marker as LeafletMarker,
  TileLayer,
} from "leaflet";
import "leaflet/dist/leaflet.css";

// Keep infrequently used workspaces and dialogs out of the initial map bundle.
const Operations = lazy(() => import('./Operations'));
const InventorySummaryReport = lazy(() => import('./InventorySummary'));
const Dashboard = lazy(() => import('./Dashboard'));
const RoadStretch = lazy(() => import('./RoadStretch'));
const PoleAssignment = lazy(() => import('./PoleAssignment'));
const SharedLamppostPhoto = lazy(() => import('./SharedLamppostPhoto'));
const ImportReview = lazy(() => import('./ImportReview'));
const FlightHistory = lazy(() => import('./FlightHistory'));
const FaceVerificationWork = lazy(() => import('../shared/FaceVerificationWork'));
const ReportBuilder = lazy(() => import('./ReportBuilder'));
const PlanningBillboard = lazy(() => import('./PlanningBillboard'));
const PlanningDecision = lazy(() => import('./PlanningDecision'));
const Settings = lazy(() => import('./Settings'));
const InventoryTable = lazy(() => import('./InventoryTable'));
const InventoryControls = lazy(() => import('./InventoryTable').then((module) => ({ default: module.InventoryControls })));
const CentralProjects = lazy(() => import('./CentralMap').then((module) => ({ default: module.CentralProjects })));
const CentralMemberships = lazy(() => import('./CentralMap').then((module) => ({ default: module.CentralMemberships })));
const CentralMapContext = lazy(() => import('./CentralMap').then((module) => ({ default: module.CentralMapContext })));
const CentralAssignment = lazy(() => import('./CentralAssignment'));
const ProjectRemoval = lazy(() => import('./ProjectRemoval'));
const InventoryBulkEdit = lazy(() => import('./InventoryBulkEdit'));
const AssetOverview = lazy(() => import('./AssetOverview'));

function Deferred({ children, label = 'Loading…' }: { children: ReactNode; label?: string }) {
  return <Suspense fallback={<div className="deferred-panel" role="status">{label}</div>}>{children}</Suspense>;
}

const EMPTY_BILLBOARDS:Billboard[]=[];
const DISTRICT_RENAMES: Record<string, string> = {
  Kariakooo: "Gaden",
  Kariakoo: "Gaden",
};

function renameDistrict(name: string) {
  const label = String(name ?? '').trim() || 'Unassigned area';
  return DISTRICT_RENAMES[label] ?? label;
}

type Billboard = {
  locationAddress?:{lat:number;lng:number;status:string;checkedAt?:number;region?:string;district?:string;council?:string;local?:string;village?:string;retryAfter?:number};
  priority?: string;
  registrationNumber?: string;
  mediaGroup?: string;
  installations?: number | null;
  bookingStatus?: string;
  activeFlightElsewhere?: boolean;
  reservedFaces?: number;
  bookingDate?: string;
  bookingActiveFlight?: boolean;
  id: number;
  district: string;
  street: string;
  owner: string;
  vendor?: string;
  from: string;
  to: string;
  brackets: string;
  height: number;
  width: number;
  occupied: boolean;
  advert: string;
  faces: number;
  arrangement: string;
  lampPosts: number;
  lat: number;
  lng: number;
  mediaType?: string;
  status?: "selected" | "not-selected" | string;
  orientation?: string;
  areaSqm?: number;
  photoUrl?: string;
  photoOriginalUrl?: string;
  sourceAttributes?: Record<string, string>;
  flightStatus?: string;
  flightStage?: string;
  flightExpiry?: number | string;
  validationStatus?: string;
  validatedAt?: number;
  validatedBy?: number;
  inventoryDbId?: number;
  positionSource?: string;
  positionVerified?: boolean;
  projectId?: number;
  projectName?: string;
  projectNames?: string[];
  memberships?: any[];
  centralStates?: string[];
  originalAssetId?: number;
  rentalPrice?: number;
  printingPrice?: number;
  transportPrice?: number;
  flightingPrice?: number;
};

const estimatedPole=(b:Billboard|null)=>b?.mediaType==='lamp-post'&&b.positionSource==='estimated-road-stretch'&&b.positionVerified!==true;
type BoardType = NonNullable<Billboard["mediaType"]>;

type Project = {
  id: number;
  name: string;
  project_type: string;
  share_token: string;
  created_by?: number;
  starts_on?: string | null;
  ends_on?: string | null;
  share_code?: string;
  share_protected?: number | boolean;
};

type CostBreakdown = {
  rental: string;
  printing: string;
  transport: string;
  flighting: string;
};

type CampaignPlan = {
  id: number;
  project_id?: number;
  project_name?: string;
  name: string;
  creator?: string;
  note: string;
  data: { shortlist: number[]; costs: Record<number, CostBreakdown>; unresolvedCount?: number; decision?: DecisionSettings };
};

type FlightSchedule = {
  id?: number;
  project_id: number;
  asset_id: number;
  stage: string;
  flight_status: string;
  start_at?: number;
  end_at?: number;
  duration_days: number;
  reminder_days: number;
  note?: string;
  last_notified_at?: number;
};

type ProjectContact = {
  id?: number;
  project_id: number;
  name: string;
  emails: string;
  phones: string;
  is_default?: number;
};

type ValidationAssignment = {
  id: number;
  project_id: number;
  asset_id: number;
  assigned_to: number;
  status: string;
  assignee_name?: string;
  assignee_email?: string;
  asset?: Billboard | null;
  report?: Record<string, unknown>;
  updated_at: number;
};

const EXECUTION_STATUS_OPTIONS = {
  artworkDelivery: ["RECEIVED", "PENDING", "NOT RECEIVED", "CXD"],
  artworkApproval: ["APPROVED", "RETURNED", "CXD", "PENDING"],
  artworkToVendor: ["SENT", "RETURNED", "CXD", "PENDING"],
  printingStatus: ["COMPLETE", "IN PROGRESS", "PENDING", "CXD", "NOT STARTED", "N/A"],
  deliveredToDestination: ["RECEIVED", "PENDING", "NOT FOUND", "NOT RECEIVED", "CXD"],
};

const TRACKER_ATTR_KEYS: Record<string, string[]> = {
  artworkDelivery: ["ARTWORK DELIVERY", "artworkDelivery"],
  artworkApproval: ["ARTWORK APPROVAL", "artworkApproval"],
  artworkToVendor: ["ARTWORK TO VENDOR", "artworkToVendor"],
  printingStatus: ["PRINTING STATUS", "printingStatus"],
  printerRemarks: ["REMARKS FROM PRINTER", "printerRemarks"],
  reprintReason: ["REASONS FOR RE-PRINT", "reprintReason"],
  changeComment: ["COMMENT OF CHANGE", "changeComment"],
  deliveredToDestination: ["DELIVERED TO DESTINATION", "deliveredToDestination"],
};

function textValue(node: Element, field: string) {
  return (
    Array.from(node.querySelectorAll("Data")).find(
      (item) => item.getAttribute("name") === field,
    )?.querySelector("value")?.textContent?.trim() ?? ""
  );
}

function normalizeMediaType(value: string): BoardType {
  const text = value.trim().toLowerCase().replace(/[_\s]+/g, "-");
  if (text.includes("digital") || text.includes("screen") || text.includes("led")) return "digital-screen";
  if (text.includes("fabricated") || text.includes("banner") || text.includes("baner") || text.includes("barnner")) return "fabricated-banner";
  if (text.includes("large") || text.includes("billboard") || text.includes("format")) return "large-format";
  return "lamp-post";
}

function mediaTypeLabel(value?: Billboard["mediaType"]) {
  if (value === "fabricated-banner") return "Fabricated banner";
  if (value === "digital-screen") return "Digital screen";
  if (value === "large-format") return "Large format";
  return "Lamp post";
}

function normalizeUploadStatus(value: string) {
  const text = value.trim().toLowerCase().replace(/[_\s-]+/g, " ");
  if (!text) return "not-selected";
  if (text.includes("not") || text.includes("unselected") || text === "no" || text === "0" || text === "false") return "not-selected";
  if (text.includes("selected") || text === "yes" || text === "1" || text === "true") return "selected";
  return text;
}

function statusLabel(value?: Billboard["status"]) {
  if (value === "selected") return "Selected";
  if (value === "not-selected" || !value) return "Not selected";
  return String(value);
}

function validationStatusLabel(value?: string) {
  if (value === "issue") return "Not okay";
  if (value === "ok") return "Okay";
  if (value === "in_progress") return "In progress";
  if (value === "assigned") return "Assigned";
  return value || "Not assigned";
}

function validationReportLines(report?: Record<string, unknown>) {
  if (!report) return [];
  const lines: Array<[string, string]> = [
    ["Main issue", String(report.issueType ?? "")],
    ["Detail", String(report.issueDetail ?? "")],
    ["Note", String(report.customIssue ?? "")],
    ["GPS", report.latitude && report.longitude ? `${Number(report.latitude).toFixed(6)}, ${Number(report.longitude).toFixed(6)}` : ""],
    ["Accuracy", report.accuracy ? `${Number(report.accuracy).toFixed(1)}m` : ""],
    ["Admin remark", String(report.adminRemark ?? "")],
  ];
  return lines.filter(([, value]) => value.trim());
}

function parseJsonArray(value: unknown): any[] {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value ?? "[]"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(value: unknown): Record<string, any> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, any>;
  try {
    const parsed = JSON.parse(String(value ?? "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseCsvRows(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === '"' && quoted && next === '"') {
      cell += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(cell.trim());
      cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function normalizeHeader(value: string) {
  return normalizeCsvHeader(value);
}

function parseNumber(value: string) {
  return parseCsvNumber(value);
}

function parseDimensions(value: string) {
  return parseCsvDimensions(value);
}

function csvEscape(value: string | number) {
  const text = String(value ?? "");
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function escapeHtml(value: string | number | undefined) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function imageErrorHandler() {
  return "this.closest('button')?.classList.add('image-load-failed');this.remove();";
}

function googleDriveFileId(value: string | undefined) {
  const text = String(value ?? "").trim();
  if (!text || text.startsWith("data:")) return "";
  try {
    const url = new URL(text);
    const host = url.hostname.toLowerCase();
    if (!host.includes("drive.google.com") && !host.includes("docs.google.com")) return "";
    const id = url.searchParams.get("id");
    if (id) return id;
    const fileMatch = url.pathname.match(/\/file\/d\/([^/]+)/);
    if (fileMatch?.[1]) return fileMatch[1];
    const foldersMatch = url.pathname.match(/\/folders\/([^/]+)/);
    if (foldersMatch?.[1]) return foldersMatch[1];
  } catch {
    return "";
  }
  return "";
}

function normalizeImageUrl(value: string | undefined) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const driveId = googleDriveFileId(text);
  if (driveId) return `https://drive.google.com/thumbnail?id=${encodeURIComponent(driveId)}&sz=w1200`;
  return text;
}

function originalImageUrl(value: string | undefined) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const driveId = googleDriveFileId(text);
  if (driveId) return `https://drive.google.com/file/d/${encodeURIComponent(driveId)}/view`;
  return text;
}

function billboardImageUrl(item: Billboard) {
  return normalizeImageUrl(item.photoUrl || item.photoOriginalUrl);
}

function billboardOriginalImageUrl(item: Billboard) {
  return originalImageUrl(item.photoOriginalUrl || item.photoUrl);
}

function sourceAttrValue(attrs: Record<string, string>, keys: string[], fallback = "") {
  for (const key of keys) {
    const exact = attrs[key];
    if (exact !== undefined && String(exact).trim() !== "") return String(exact).trim();
    const normalizedKey = normalizeHeader(key);
    const matched = Object.entries(attrs).find(([candidate]) => normalizeHeader(candidate) === normalizedKey);
    if (matched && String(matched[1]).trim() !== "") return String(matched[1]).trim();
  }
  return fallback;
}

function applySourceAttributesToBillboard(item: Billboard, attrs: Record<string, string>): Billboard {
  const dimension = parseDimensions(sourceAttrValue(attrs, ["DIMENSION", "SIZE", "FORMAT", "TOTAL SQ.M /DURATION"], ""));
  const lat = parseNumber(sourceAttrValue(attrs, ["Latitude", "LATITUDE", "lat"], ""));
  const lng = parseNumber(sourceAttrValue(attrs, ["Longitude", "LONGITUDE", "lng", "lon"], ""));
  const photoUrl = sourceAttrValue(attrs, ["Photo URL", "PHOTO URL", "IMAGE URL", "Image URL", "photoUrl"], item.photoOriginalUrl || item.photoUrl || "");
  const rawHeight = sourceAttrValue(attrs, ["HEIGHT (M)", "HEIGHT", "height"], "");
  const rawWidth = sourceAttrValue(attrs, ["WIDTH (M)", "WIDTH", "width"], "");
  const height = parseCsvDimensionMeters(rawHeight);
  const width = parseCsvDimensionMeters(rawWidth);
  const faces = parseNumber(sourceAttrValue(attrs, ["FACES", "faces"], ""));
  const lampPosts = parseNumber(sourceAttrValue(attrs, ["LAMP POSTS", "LAMPPOSTS", "lampPosts"], ""));
  const mediaType = sourceAttrValue(attrs, ["MEDIA TYPE", "TYPE", "BOARD TYPE", "mediaType"], "");
  const status = sourceAttrValue(attrs, ["STATUS", "status"], "");
  return {
    ...item,
    sourceAttributes: attrs,
    priority: sourceAttrValue(attrs,["Priority","Priority level"],item.priority||""),
    registrationNumber: registrationNumber({sourceAttributes:attrs})||item.registrationNumber,
    mediaGroup: mediaGroup({sourceAttributes:attrs})||item.mediaGroup,
    installations: installationCount({sourceAttributes:attrs})??item.installations,
    district: sourceAttrValue(attrs, ["DISTRICT", "district"], item.district),
    street: sourceAttrValue(attrs, ["SPECIFIC LOCATION", "specificLocation", "ROAD/STREET", "ROAD (From - To)", "STREET", "street"], item.street),
    owner: sourceAttrValue(attrs, ["VENDOR", "OWNER", "owner"], item.owner),
    vendor: sourceAttrValue(attrs, ["VENDOR", "OWNER", "vendor"], item.vendor || item.owner),
    from: sourceAttrValue(attrs, ["Traffic Visibility (From)", "FROM", "from"], item.from),
    to: sourceAttrValue(attrs, ["Traffic Visibility (To)", "TO", "to"], item.to),
    brackets: sourceAttrValue(attrs, ["BRACKETS", "brackets"], item.brackets),
    arrangement: sourceAttrValue(attrs, ["ARRANGEMENT", "ORIENTATION", "orientation"], item.arrangement),
    advert: sourceAttrValue(attrs, ["CURRENT ADVERT", "ADVERT", "advert"], item.advert),
    height: rawHeight ? height : (dimension.height || item.height),
    width: rawWidth ? width : (dimension.width || item.width),
    faces: faces || item.faces,
    lampPosts: lampPosts || item.lampPosts,
    lat: lat || item.lat,
    lng: lng || item.lng,
    mediaType: mediaType ? normalizeMediaType(mediaType) : item.mediaType,
    status: status ? normalizeUploadStatus(status) : item.status,
    photoUrl: normalizeImageUrl(photoUrl),
    photoOriginalUrl: photoUrl && normalizeImageUrl(photoUrl) !== photoUrl ? originalImageUrl(photoUrl) : item.photoOriginalUrl,
  };
}

function popupHtml(item: Billboard) {
  const imageUrl = billboardImageUrl(item);
  const image = imageUrl
    ? `<button type="button" class="asset-popup-image" data-image-url="${escapeHtml(imageUrl)}"><img decoding="async" src="${escapeHtml(imageUrl)}" alt="${escapeHtml(item.street)} image" loading="lazy" onerror="${imageErrorHandler()}" /><em>Image unavailable</em><span>Open image</span></button>`
    : `<div class="asset-popup-empty">No image link</div>`;
  const project = item.projectName ? `<small>${escapeHtml(item.projectName)}</small>` : "";
  return `<div class="asset-popup">${image}<strong>${escapeHtml(item.street)}</strong>${project}<small>${escapeHtml(mediaTypeLabel(item.mediaType))} · ${escapeHtml(item.district)}</small><span>${escapeHtml(item.from)} → ${escapeHtml(item.to)}</span></div>`;
}

function markImageFailed(event: React.SyntheticEvent<HTMLImageElement>) {
  event.currentTarget.style.display = "none";
  event.currentTarget.parentElement?.classList.add("image-load-failed");
}

function imageFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Unable to read image"));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("Unable to process image"));
      image.onload = () => {
        const maxSide = 1280;
        const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const context = canvas.getContext("2d");
        if (!context) {
          reject(new Error("Unable to process image"));
          return;
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      image.src = String(reader.result ?? "");
    };
    reader.readAsDataURL(file);
  });
}

function parseBillboards(xmlText: string): Billboard[] {
  const xml = new DOMParser().parseFromString(xmlText, "text/xml");
  return Array.from(xml.querySelectorAll("Placemark")).map((node, index) => ({
    id: Number(textValue(node, "index")) || index + 1,
    district: renameDistrict(node.querySelector("name")?.textContent?.trim() || "Unknown"),
    street: textValue(node, "Jina la Eneo/Mtaa") || "Unspecified street",
    owner: textValue(node, "Jina la Mmiliki") || "Unknown",
    from: textValue(node, "Kutoka") || "—",
    to: textValue(node, "Kwenda") || "—",
    brackets: textValue(node, "Brackets") || "—",
    height: Number(textValue(node, "Urefu (M)")) || 0,
    width: Number(textValue(node, "Upana (M)")) || 0,
    occupied:
      textValue(node, "Kunatangazo kwenye Lampost").toLowerCase() === "ndio",
    advert:
      textValue(node, "Tangazo gani lipo kwenye Lampost?") || "No advert recorded",
    faces: Number(textValue(node, "Faces")) || 0,
    arrangement: textValue(node, "Mpangililo") || "Not recorded",
    lampPosts:
      Number(textValue(node, "Idadi ya Lampost kwenye Mtaa/Barabara")) || 0,
    lat: Number(textValue(node, "latitude")),
    lng: Number(textValue(node, "longitude")),
  })).filter((item) =>
    Number.isFinite(item.lat) &&
    Number.isFinite(item.lng) &&
    item.lat !== 0 &&
    item.lng !== 0
  );
}

function parseCompleteInventory(xmlText: string): Billboard[] {
  const xml = new DOMParser().parseFromString(xmlText, "text/xml");
  return Array.from(xml.querySelectorAll("Placemark"))
    .map((node, index) => {
      const large = Boolean(textValue(node, "SN"));
      const typeValue =
        textValue(node, "TYPE") ||
        textValue(node, "Type") ||
        textValue(node, "MEDIA TYPE") ||
        textValue(node, "Media Type") ||
        textValue(node, "FORMAT") ||
        textValue(node, "Format");
      const photoUrl =
        textValue(node, "PHOTO URL") ||
        textValue(node, "Photo URL") ||
        textValue(node, "IMAGE URL") ||
        textValue(node, "Image URL") ||
        textValue(node, "PHOTO_URL") ||
        textValue(node, "IMAGE_URL");
      const statusValue =
        textValue(node, "STATUS") ||
        textValue(node, "Status") ||
        textValue(node, "Selection Status");
      return {
        id: large
          ? 1000 + Number(textValue(node, "SN"))
          : Number(textValue(node, "index")) || index + 1,
        district: renameDistrict(
          large
            ? textValue(node, "REGION")
            : node.querySelector("name")?.textContent?.trim() || "Unknown",
        ),
        street: large
          ? node.querySelector("name")?.textContent?.trim() || "Large format"
          : textValue(node, "Jina la Eneo/Mtaa") || "Unspecified street",
        owner: large
          ? textValue(node, "VENDOR") || "Unknown"
          : textValue(node, "Jina la Mmiliki") || "Unknown",
        from: large
          ? textValue(node, "ROAD (From - To)") || "—"
          : textValue(node, "Kutoka") || "—",
        to: large
          ? textValue(node, "VISIBILITY") || "—"
          : textValue(node, "Kwenda") || "—",
        brackets: large ? "Installed" : textValue(node, "Brackets") || "—",
        height:
          Number(textValue(node, large ? "HEIGHT (M)" : "Urefu (M)")) || 0,
        width:
          Number(textValue(node, large ? "WIDTH (M)" : "Upana (M)")) || 0,
        occupied: large
          ? false
          : textValue(node, "Kunatangazo kwenye Lampost").toLowerCase() ===
            "ndio",
        advert: large
          ? "Large-format inventory"
          : textValue(node, "Tangazo gani lipo kwenye Lampost?") ||
            "No advert recorded",
        faces: Number(textValue(node, large ? "FACES" : "Faces")) || 1,
        arrangement: large
          ? textValue(node, "ORIENTATION") || "Not recorded"
          : textValue(node, "Mpangililo") || "Not recorded",
        lampPosts: large
          ? 0
          : Number(
              textValue(node, "Idadi ya Lampost kwenye Mtaa/Barabara"),
            ) || 0,
        lat: Number(textValue(node, large ? "LATITUDE" : "latitude")),
        lng: Number(textValue(node, large ? "LONGITUDE" : "longitude")),
        mediaType: typeValue ? normalizeMediaType(typeValue) : large ? ("large-format" as const) : ("lamp-post" as const),
        status: normalizeUploadStatus(statusValue),
        orientation: large ? textValue(node, "ORIENTATION") : undefined,
        areaSqm: large ? Number(textValue(node, "TOTAL SQ.M")) || 0 : undefined,
        photoUrl: normalizeImageUrl(photoUrl),
        photoOriginalUrl: photoUrl && normalizeImageUrl(photoUrl) !== photoUrl ? originalImageUrl(photoUrl) : undefined,
      };
    })
    .filter(
      (item) =>
        Number.isFinite(item.lat) &&
        Number.isFinite(item.lng) &&
        item.lat !== 0 &&
        item.lng !== 0,
    );
}

function Metric({
  value,
  label,
  accent,
}: {
  value: string | number;
  label: string;
  accent?: boolean;
}) {
  return (
    <div className={accent ? "metric metric--accent" : "metric"}>
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function shortDate(value?: number) {
  return value ? new Date(value).toLocaleDateString() : "Not set";
}

function remainingDays(value?: number) {
  if (!value) return "Not set";
  const days = Math.ceil((value - Date.now()) / 86400000);
  if (days < 0) return `${Math.abs(days)} overdue`;
  if (days === 0) return "Due today";
  return `${days} day(s)`;
}

function remainingDaysNumber(value?: number) {
  return value ? Math.ceil((value - Date.now()) / 86400000) : null;
}

function trackerValue(item: Billboard, field: string, fallback = "") {
  const keys = TRACKER_ATTR_KEYS[field] ?? [field];
  for (const key of keys) {
    const value = item.sourceAttributes?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") return String(value);
  }
  return fallback;
}

function miniMapUrl(item: Billboard) {
  const pad = 0.0025;
  const west = item.lng - pad;
  const south = item.lat - pad;
  const east = item.lng + pad;
  const north = item.lat + pad;
  return `https://www.openstreetmap.org/export/embed.html?bbox=${west}%2C${south}%2C${east}%2C${north}&layer=mapnik&marker=${item.lat}%2C${item.lng}`;
}

function WorkspaceActions({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    const dismissWithEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissWithEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissWithEscape);
    };
  }, [open]);

  return <div className="workspace-actions" ref={container} onBlur={(event) => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false);
  }}>
    <button ref={trigger} className="text-button workspace-actions-trigger" aria-expanded={open} aria-controls="project-tools" onClick={() => setOpen(!open)}>
      <SlidersHorizontal size={16} /> Project tools <ChevronDown size={14} />
    </button>
    {open && <div id="project-tools" className="workspace-actions-panel" aria-label="Project tools" onClick={(event) => {
      if ((event.target as HTMLElement).closest("button")) setOpen(false);
    }} onChange={(event) => { if ((event.target as HTMLInputElement).type === "file") setOpen(false); }}>
      {children}
    </div>}
  </div>;
}

function UserMenu({ initials, label, isAdmin, onSettings, onProfile, onChangePassword, onLogout }: {
  initials: string;
  label: string;
  isAdmin: boolean;
  onSettings: () => void;
  onProfile: () => void;
  onChangePassword: () => void;
  onLogout: () => void;
}) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    const dismissWithEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissWithEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissWithEscape);
    };
  }, [open]);

  const choose = (action: () => void) => () => { setOpen(false); action(); };

  return <div className="user-menu" ref={container}>
    <button ref={trigger} className="user-button" aria-expanded={open} aria-haspopup="menu" title={label} aria-label={`Account menu · ${label}`} onClick={() => setOpen(!open)}>
      {initials}
    </button>
    {open && <div className="user-menu-panel" role="menu" aria-label="Account">
      {isAdmin && <button role="menuitem" onClick={choose(onSettings)}><SlidersHorizontal size={15} /> Settings</button>}
      <button role="menuitem" onClick={choose(onProfile)}><UserCog size={15} /> My Profile</button>
      <button role="menuitem" onClick={choose(onChangePassword)}><LockKeyhole size={15} /> Change Password</button>
      <button role="menuitem" className="user-menu-logout" onClick={choose(onLogout)}><LogOut size={15} /> Logout</button>
    </div>}
  </div>;
}

export default function Home() {
  const mapNode = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const tileRef = useRef<TileLayer | null>(null);
  const labelsRef = useRef<TileLayer | null>(null);
  const markersRef = useRef<Map<number, LeafletMarker>>(new Map());
  const clusterMarkersRef = useRef<Map<string,{marker:LeafletMarker;cluster:any}>>(new Map());
  const markerRenderGenerationRef = useRef(0);
  const extentFitTimerRef = useRef<number | null>(null);
  const leafletRef = useRef<any>(null);
  const lastExtentFitRef = useRef("");
  const [projectBillboards, setBillboards] = useState<Billboard[]>([]);
  const loadedProjectRef = useRef<{key:string;at:number}|null>(null);
  const [roadOpen,setRoadOpen]=useState(false);
  const [poleBoards,setPoleBoards]=useState<Billboard[]|null>(null);
  const [sharedPhotoBoards,setSharedPhotoBoards]=useState<Billboard[]|null>(null);
  const [planningInventory, setPlanningInventory] = useState<Billboard[]>([]);
  const [planningLoading, setPlanningLoading] = useState(true);
  const [planningLoadError, setPlanningLoadError] = useState("");
  const [planningRevision, setPlanningRevision] = useState(0);
  const [planTarget, setPlanTarget] = useState("");
  const [planProjectName, setPlanProjectName] = useState("");
  const [planProjectDates,setPlanProjectDates]=useState({starts_on:"",ends_on:""});
  const [projectCreateState,setProjectCreateState]=useState({busy:false,error:""});
  const [selected, setSelected] = useState<Billboard | null>(null);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [libraryQuery,setLibraryQuery]=useState("");
  const deferredLibraryQuery=useDeferredValue(libraryQuery);
  const [district, setDistrict] = useState("All areas");
  const [availability, setAvailability] = useState("All status");
  const [boardTypeFilter, setBoardTypeFilter] = useState("All types");
  const [mapFlightFilter, setMapFlightFilter] = useState("All flight status");
  const [allProjectsProjectFilter, setAllProjectsProjectFilter] = useState("All projects");
  const [planningShortlist, setPlanningShortlist] = useState<number[]>([]);
  const [projectShortlist, setProjectShortlist] = useState<number[]>([]);
  const [planningCosts, setPlanningCosts] = useState<Record<number, CostBreakdown>>({});
  const [projectCosts, setProjectCosts] = useState<Record<number, CostBreakdown>>({});
  const [planOpen, setPlanOpen] = useState(false);
  const [mapPurpose, setMapPurpose] = useState<"planning" | "inventory">("inventory");
  const [operationsSection,setOperationsSection]=useState<'notifications'|'history'|'issues'|'bookings'>('notifications');
  const dashboardInventoryFilters=useRef<any>(null);
  const [showSelectedOnly, setShowSelectedOnly] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [loading, setLoading] = useState(true);
  const [projectLoadError, setProjectLoadError] = useState('');
  const [projectLoadRevision, setProjectLoadRevision] = useState(0);
  const [user, setUser] = useState<{ id: number; name: string; email: string; role: string } | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const [editingUserId, setEditingUserId] = useState<number | null>(null);
  const [addUserOpen, setAddUserOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [noProjectsDismissed, setNoProjectsDismissed] = useState(false);
  const [account, setAccount] = useState<{ account: { name: string; email: string; role: string; createdAt: number }; projects: Array<{ id: number; name: string }>; groups: Array<{ id: number; name: string }>; sessions: Array<{ current: boolean; expiresAt: number }> } | null>(null);
  const [users, setUsers] = useState<Array<{ id: number; name: string; email: string; role: string; createdAt?: number; projectIds?: number[] }>>([]);
  const [baseMap, setBaseMap] = useState("street");
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState("");
  const [mapViewportRevision, setMapViewportRevision] = useState(0);
  const [planNote, setPlanNote] = useState("");
  const [decisionOpen,setDecisionOpen]=useState(false);
  const [decision,setDecision]=useState<DecisionSettings>(defaultDecision);
  const [importMessage, setImportMessage] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [currentProjectId, setCurrentProjectId] = useState(1);
  const [projectOpen, setProjectOpen] = useState(false);
  const [plans, setPlans] = useState<CampaignPlan[]>([]);
  const [currentPlanId, setCurrentPlanId] = useState<number | null>(null);
  const [planName, setPlanName] = useState("Campaign Plan 1");
  const [planSaving, setPlanSaving] = useState(false);
  const [planSaveMessage, setPlanSaveMessage] = useState("");
  const [planSaveError, setPlanSaveError] = useState(false);
  const [planLoadWarning, setPlanLoadWarning] = useState("");
  const [compareOpen, setCompareOpen] = useState(false);
  const [flightSchedules, setFlightSchedules] = useState<FlightSchedule[]>([]);
  const [projectContacts, setProjectContacts] = useState<ProjectContact[]>([]);
  const [flightDraft, setFlightDraft] = useState({ stage: "design", flightStatus: "unflighted", durationDays: "30", reminderDays: "3", note: "" });
  const [contactDraft, setContactDraft] = useState<{ id?: number; name: string; emails: string; phones: string; projectId: string }>({ name: "", emails: "", phones: "", projectId: "project" });
  const [flightSaving, setFlightSaving] = useState(false);
  const [flightAssetPopup, setFlightAssetPopup] = useState<Billboard | null>(null);
  const [flightSearch, setFlightSearch] = useState("");
  const [flightStatusFilter, setFlightStatusFilter] = useState("all");
  const [flightColumnFilters, setFlightColumnFilters] = useState({ billboard: "", type: "", location: "", stage: "", status: "", endDate: "" });
  const [trackerSavingId, setTrackerSavingId] = useState<number | null>(null);
  const [trackerSort,setTrackerSort]=useState("inventory");
  const [trackerFilters, setTrackerFilters] = useState({
    search: "",
    type: "All",
    vendor: "All",
    artworkDelivery: "All",
    artworkApproval: "All",
    artworkToVendor: "All",
    printingStatus: "All",
    deliveredToDestination: "All",
    flightStatus: "All",
    rentalMin: "",
    rentalMax: "",
    totalMin: "",
    totalMax: "",
    remainingMin: "",
    remainingMax: "",
  });
  const [facesFilter, setFacesFilter] = useState("All faces");
  const [csvImport, setCsvImport] = useState<{ headers: string[]; rows: string[][] } | null>(null);
  const [importReview,setImportReview] = useState<Billboard[]|null>(null);
  const pendingProjectImport=useRef<{projectId:number;file:File}|null>(null);
  useEffect(() => {
    setImportReview(null);setCsvImport(null);
    const pending=pendingProjectImport.current;
    if(pending?.projectId===currentProjectId){pendingProjectImport.current=null;void importInventory(pending.file).catch(()=>setImportMessage("The project was created, but the file could not be read. Retry using Import."));}
  }, [currentProjectId]);
  const [csvMap, setCsvMap] = useState<Record<string, string>>({});
  const [addOpen, setAddOpen] = useState(false);
  const [editingPosition, setEditingPosition] = useState(false);
  const [placingAsset, setPlacingAsset] = useState(false);
  const [boxSelectMode, setBoxSelectMode] = useState(false);
  const [assetDraft, setAssetDraft] = useState<Partial<Billboard>>({});
  const [positionHint, setPositionHint] = useState<string | null>(null);
  const [addressQuery, setAddressQuery] = useState("");
  const [activeTab, setActiveTab] = useState<"planner" | "dashboard" | "inventory-summary" | "library" | "flighting" | "tracker" | "costs" | "field" | "operations" | "reports" | "settings">("planner");
  const planningScope = activeTab === "planner" && mapPurpose === "planning" && Boolean(user && ["admin", "creator", "planner"].includes(user.role));
  const inventoryScope = activeTab === "planner" && mapPurpose === "inventory" && Boolean(user && ["admin","creator","viewer"].includes(user.role));
  const centralScope=inventoryScope&&user?.role==="admin"&&currentProjectId===0;
  const mapTab=activeTab==="planner";
  const libraryTab=activeTab==="library";
  const projectInventoryRequired=(mapTab&&!planningScope)||libraryTab||['flighting','tracker','costs','operations'].includes(activeTab);
  const [centralProject,setCentralProject]=useState("all");
  const [centralAssignmentBoards,setCentralAssignmentBoards]=useState<Billboard[]|null>(null);
  const [projectRemovalBoards,setProjectRemovalBoards]=useState<Billboard[]|null>(null);
  const [inventoryEvidence,setInventoryEvidence]=useState<Record<number,any>>({});
  const [inventoryGeo,setInventoryGeo]=useState<Record<string,string>>(emptyGeoFilters);
  const [settingsSection,setSettingsSection]=useState("mediaType");
  const [dictionaries,setDictionaries]=useState(DEFAULT_DICTIONARIES);
  useEffect(()=>{if(!user)return;let alive=true;fetch("/api/app?action=inventory-dictionaries").then(async r=>r.ok?r.json():null).then(d=>{if(alive&&d)setDictionaries(d.dictionaries);}).catch(()=>{});return()=>{alive=false;};},[user?.id]);
  const [excludeFabricated,setExcludeFabricated]=useState(false);
  const [projectToDelete,setProjectToDelete]=useState<{id:number;name:string}|null>(null);
  const [summaryAssetIds,setSummaryAssetIds]=useState<number[]|null>(null);
  const [summaryFilterLabel,setSummaryFilterLabel]=useState("");
  const summaryAssetSet=useMemo(()=>summaryAssetIds===null?null:new Set(summaryAssetIds),[summaryAssetIds]);
  const [inventoryVendor,setInventoryVendor]=useState("");
  const [inventoryPriority,setInventoryPriority]=useState("");
  const [enrichmentPending,setEnrichmentPending]=useState(0);
  const [inventoryGeoLoading,setInventoryGeoLoading]=useState(false);
  const [inventoryGeoError,setInventoryGeoError]=useState("");
  const [inventoryView,setInventoryView]=useState("split");
  const [inventoryMapShare,setInventoryMapShare]=useState(45);
  const [inventoryFocusedId,setInventoryFocusedId]=useState<number|null>(null);
  const [inventoryFocusRevision,setInventoryFocusRevision]=useState(0);
  const [inventoryDetailCategory,setInventoryDetailCategory]=useState("overview");
  const [bulkEditBoards,setBulkEditBoards]=useState<Billboard[]|null>(null);
  const inventoryDetailRef=useRef<HTMLElement|null>(null);
  const activeInventoryScope=`${user?.id}:${user?.role}:${currentProjectId}:`;
  const inventoryMatchesProject=!user||Boolean(loadedProjectRef.current?.key.startsWith(activeInventoryScope));
  const centralAllBoards=useMemo<Billboard[]>(()=>centralScope&&inventoryMatchesProject?centralProjectView(projectBillboards):[],[projectBillboards,centralScope,inventoryMatchesProject]);
  const centralBoards=useMemo<Billboard[]>(()=>!centralScope||!inventoryMatchesProject?[]:centralProject==='all'&&mapFlightFilter==='All flight status'?centralAllBoards:centralProjectView(projectBillboards,centralProject,Date.now(),mapFlightFilter),[projectBillboards,centralAllBoards,centralProject,mapFlightFilter,centralScope,inventoryMatchesProject]);
  const billboards:Billboard[] = planningScope ? planningInventory : centralScope?centralBoards:inventoryMatchesProject?projectBillboards:EMPTY_BILLBOARDS;
  const shortlist = planningScope ? planningShortlist : projectShortlist;
  const shortlistSet=useMemo(()=>new Set(shortlist),[shortlist]);
  const setShortlist = planningScope ? setPlanningShortlist : setProjectShortlist;
  const costs = planningScope ? planningCosts : projectCosts;
  const setCosts = planningScope ? setPlanningCosts : setProjectCosts;
  const [fieldCollections, setFieldCollections] = useState<any[]>([]);
  const [missions, setMissions] = useState<any[]>([]);
  const [userGroups, setUserGroups] = useState<any[]>([]);
  const [boundaries, setBoundaries] = useState<any[]>([]);
  const [selectedCollection, setSelectedCollection] = useState<any | null>(null);
  const [collectionPhotos, setCollectionPhotos] = useState<any[]>([]);
  const [photoViewerOpen, setPhotoViewerOpen] = useState(false);
  const [viewingPhoto, setViewingPhoto] = useState<string | null>(null);
  const [photoLinkDraft, setPhotoLinkDraft] = useState("");
  const [photoSaving, setPhotoSaving] = useState(false);
  const [sourceAttrDraft, setSourceAttrDraft] = useState<Record<string, string>>({});
  const [sourceAttrSaving, setSourceAttrSaving] = useState(false);
  const [missionFormOpen, setMissionFormOpen] = useState(false);
  const [editingMission, setEditingMission] = useState<any | null>(null);
  const [groupFormOpen, setGroupFormOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<any | null>(null);
  const [sharedToken, setSharedToken] = useState<string | null>(null);
  useImageCache(user?.id,sharedToken);
  const [shareCodeInput, setShareCodeInput] = useState("");
  const [shareError, setShareError] = useState("");
  const [sharedProject, setSharedProject] = useState<Project | null>(null);
  const [sharePanelOpen, setSharePanelOpen] = useState(false);
  const [shareRequiresCode, setShareRequiresCode] = useState(false);
  const [shareChecking, setShareChecking] = useState(false);
  const [assignProjectOpen, setAssignProjectOpen] = useState(false);
  const [assignTargetProjectId, setAssignTargetProjectId] = useState("");
  const [assignNewProjectName, setAssignNewProjectName] = useState("");
  const [assignProjectSaving, setAssignProjectSaving] = useState(false);
  const [validationAssignments, setValidationAssignments] = useState<ValidationAssignment[]>([]);
  const [validationAssigneeId, setValidationAssigneeId] = useState("");
  const [validationSaving, setValidationSaving] = useState(false);
  const [validationApprovalDrafts, setValidationApprovalDrafts] = useState<Record<number, string>>({});
  const [validationApprovalSaving, setValidationApprovalSaving] = useState<Record<number, boolean>>({});
  const selectionBoxRef = useRef<any>(null);
  const selectionStartRef = useRef<any>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("share") ?? params.get("project");
    if (token) {
      setSharedToken(token);
      setAuthReady(true);
      setLoading(false);
      return;
    }
    fetch("/api/app?action=me")
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()).user;
      })
      .then((current) => setUser(current))
      .finally(() => setAuthReady(true));
  }, []);

  useEffect(() => {
    if (!sharedToken || sharedProject || shareRequiresCode) return;
    let cancelled = false;
    setShareChecking(true);
    setLoading(true);
    fetch(`/api/app?action=shared-project&token=${encodeURIComponent(sharedToken)}`)
      .then(async (response) => {
        const data = await response.json();
        if (cancelled) return;
        if (!response.ok) {
          if (response.status === 401) {
            setShareRequiresCode(true);
            setShareError("");
          } else {
            setShareError(data.error ?? "Unable to open shared map");
          }
          setLoading(false);
          setShareChecking(false);
          return;
        }
        applySharedMapData(data);
        setShareChecking(false);
      })
      .catch(() => {
        if (cancelled) return;
        setShareError("Unable to open shared map");
        setLoading(false);
        setShareChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sharedToken, sharedProject, shareRequiresCode]);

  useEffect(() => {
    if (!user) return;
    setProjectsLoaded(false);
    fetch("/api/app?action=projects")
      .then((response) => response.ok ? response.json() : null)
      .then((projectData) => {
      if (projectData?.projects?.length) {
        setProjects(projectData.projects);
        setCurrentProjectId(projectData.projects[0].id);
      } else {
        setProjects([]);
      }
      setProjectsLoaded(true);
    }).catch(() => setProjectsLoaded(true));
  }, [user]);

  useEffect(() => {
    // Open Inventory for roles with inventory access; planners start in planning.
    if (user) {
      setActiveTab("planner");
      setMapPurpose(["admin", "creator", "viewer"].includes(user.role) ? "inventory" : "planning");
      setPlanOpen(false);
    }
    setNoProjectsDismissed(false);
  }, [user?.id]);

  useEffect(() => {
    setPlanningShortlist([]); setPlanningCosts({}); setCurrentPlanId(null); setPlanTarget("");
    setPlanName("Campaign Plan 1"); setPlanNote(""); setPlans([]); setPlanningInventory([]);
  }, [user?.id]);

  useEffect(() => {
    if (!user || !planningScope || !["admin", "creator", "planner"].includes(user.role)) return;
    const controller = new AbortController();
    setPlanningLoading(true); setPlanningLoadError("");
    fetch("/api/app?action=planner-workspace&compact=1", {signal:controller.signal})
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load planning inventory.");
        if (controller.signal.aborted) return;
        setPlanningInventory((data.inventory ?? []).map((item: Billboard) => ({...item,district:renameDistrict(item.district)})));
        setPlans(data.plans ?? []);
      }).catch(error => { if (!controller.signal.aborted) setPlanningLoadError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setPlanningLoading(false); });
    return () => controller.abort();
  }, [user?.id, planningRevision, planningScope]);

  useEffect(() => {
    setSelected(null); setEditingPosition(false); setPlacingAsset(false); setBoxSelectMode(false);
  }, [planningScope]);

  useEffect(()=>{
    setSummaryAssetIds(null);setSummaryFilterLabel("");
    setInventoryGeo(emptyGeoFilters());setInventoryVendor("");setInventoryPriority("");
    setInventoryFocusedId(null);
    setBulkEditBoards(null);
    if(inventoryScope){
      resetFilters();
      const filters=dashboardInventoryFilters.current;
      if(filters){
        setQuery(filters.query||"");setBoardTypeFilter(filters.type&&filters.type!=='other'?filters.type:"All types");
        if(Array.isArray(filters.ids)){setSummaryAssetIds(filters.ids);setSummaryFilterLabel(filters.label||"Summary selection");}
        setMapFlightFilter(filters.flight||"All flight status");dashboardInventoryFilters.current=null;
      }
    }
  },[currentProjectId,user?.id,inventoryScope]);
  useEffect(()=>{
    if(!inventoryScope||!selected)return;
    setInventoryDetailCategory("overview");
    const previous=document.activeElement as HTMLElement|null;
    inventoryDetailRef.current?.querySelector<HTMLButtonElement>(".close-detail")?.focus();
    return()=>{if(previous?.isConnected)previous.focus({preventScroll:true});};
  },[inventoryScope,selected?.id]);
  useEffect(()=>{
    if(!inventoryScope)return;
    if(user?.role==="viewer"){setInventoryEvidence({});setInventoryGeoLoading(false);setInventoryGeoError("");return;}
    const controller=new AbortController();
    setInventoryEvidence({});setInventoryGeoLoading(true);setInventoryGeoError("");
    fetch(`/api/app?action=inventory-geography&projectId=${currentProjectId}`,{signal:controller.signal})
      .then(async response=>{const data=await response.json();if(!response.ok)throw new Error(data.error||'Unable to load location filters.');
        if(!controller.signal.aborted)setInventoryEvidence(data.evidence??{});})
      .catch(error=>{if(!controller.signal.aborted)setInventoryGeoError(error.message);})
      .finally(()=>{if(!controller.signal.aborted)setInventoryGeoLoading(false);});
    return()=>controller.abort();
  },[inventoryScope,user?.id,currentProjectId,projectLoadRevision]);
  useEffect(()=>{
    if(!mapReady||!mapNode.current)return;
    let frame=0;
    const observer=new ResizeObserver(()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>mapRef.current?.invalidateSize({pan:false}));});
    observer.observe(mapNode.current);
    return()=>{observer.disconnect();cancelAnimationFrame(frame);};
  },[mapReady]);

  useEffect(() => {
    if (!user || !projectInventoryRequired || !projectsLoaded) return;
    let cancelled = false;
    const controller = new AbortController();
    setProjectLoadError('');
    // Non-admins can only read projects they are assigned to. Wait for the
    // project list before loading inventory so we never request a project the
    // viewer cannot access, which the server rejects with 403 and the UI would
    // otherwise surface as a misleading "Unable to load the map" error.
    if (user.role !== "admin") {
      if (!projectsLoaded) return () => { cancelled = true; controller.abort(); };
      if (!projects.some((project) => Number(project.id) === Number(currentProjectId))) {
        loadedProjectRef.current=null;
        setBillboards([]);
        setSelected(null);
        setLoading(false);
        return () => { cancelled = true; controller.abort(); };
      }
    }
    const read = async (url: string) => {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`Unable to load project data (${response.status})`);
      return response.json();
    };
    const key=activeInventoryScope+projectLoadRevision;
    const previous=loadedProjectRef.current;
    if(previous?.key===key&&Date.now()-previous.at<30000){setLoading(false);return;}
    const sameScope=inventoryMatchesProject;
    setLoading(true);
    if(!sameScope){setBillboards([]);loadedProjectRef.current=null;}
    const all=(user.role==="admin"||user.role==="viewer")&&currentProjectId===0;
    read(`/api/app?action=inventory&compact=1&${all?"allProjects=1":`projectId=${currentProjectId}`}`).then(inventoryData=>{
      if(cancelled)return;
      loadedProjectRef.current={key,at:Date.now()};
      setBillboards((inventoryData.inventory??[]).map((item:Billboard)=>({...item,district:renameDistrict(item.district)})));
    }).catch(()=>{if(!cancelled)setProjectLoadError('Unable to load project inventory. Check your connection and try again.');}).finally(()=>{if(!cancelled)setLoading(false);});
    return () => { cancelled = true; controller.abort(); };
  }, [user?.id,user?.role,currentProjectId,projectLoadRevision,projectsLoaded,projects,projectInventoryRequired]);

  useEffect(()=>{
    setSelected(null);setProjectShortlist([]);setProjectCosts({});
    setFlightSchedules([]);setProjectContacts([]);setValidationAssignments([]);
  },[currentProjectId,user?.id,user?.role]);

  const locationCoordinateKey=useMemo(()=>inventoryScope?billboards.map(board=>`${board.inventoryDbId}:${board.lat}:${board.lng}`).join("|"):"",[billboards,inventoryScope]);
  const needsLocationUpdates=useMemo(()=>inventoryScope&&billboards.some(board=>{
    const address=board.locationAddress;
    return !address||address.status==='pending'||Number(address.lat)!==Number(board.lat)||Number(address.lng)!==Number(board.lng);
  }),[billboards,inventoryScope]);
  useEffect(()=>{
    setEnrichmentPending(0);
    if(!user||!inventoryScope||currentProjectId<=0||!needsLocationUpdates||!billboards.length)return;
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>,since=Date.now()-30000,failures=0;
    async function refreshLocations(){
      try{
        const response=await fetch('/api/app?action=location-status&projectId='+currentProjectId+'&since='+since,{signal:controller.signal});
        if(!response.ok)throw Error('Location progress unavailable');
        const data=await response.json();if(controller.signal.aborted)return;
        since=data.cursor;failures=0;setEnrichmentPending(data.pending||0);
        const updates=new Map<number,any>((data.updates||[]).map((row:any)=>[row.inventoryDbId,row]));
        if(updates.size)setBillboards(current=>current.map(board=>{
          const update=updates.get(board.inventoryDbId??-1),address=update?.locationAddress;
          return address&&Number(address.lat)===Number(board.lat)&&Number(address.lng)===Number(board.lng)&&address.checkedAt!==board.locationAddress?.checkedAt?{...board,locationAddress:address}:board;
        }));
        if(data.pending&&data.enabled)timer=setTimeout(refreshLocations,Math.max(5000,Math.min(60000,(data.blockedUntil||0)-Date.now())));
      }catch{if(!controller.signal.aborted&&++failures<4)timer=setTimeout(refreshLocations,5000*2**failures);}
    }
    timer=setTimeout(refreshLocations,1000);
    return()=>{controller.abort();clearTimeout(timer);};
  },[inventoryScope,needsLocationUpdates,currentProjectId,user?.id,projectLoadRevision,locationCoordinateKey]);

  const showFlighting=activeTab==="flighting";
  const showTracker=activeTab==="tracker"||activeTab==="costs";
  const detailFlightId=inventoryScope&&currentProjectId>0&&inventoryDetailCategory==="flight"?selected?.id:undefined;
  const validationAssetId=inventoryScope&&currentProjectId>0&&inventoryDetailCategory==="validation"?selected?.id:undefined;
  const needsFlightSchedules=showFlighting||showTracker||Boolean(detailFlightId);
  const scheduleAssetId=showFlighting||showTracker?undefined:detailFlightId;
  useEffect(()=>{
    if(!user||!projectsLoaded||currentProjectId<=0||!needsFlightSchedules)return;
    if(user.role!=='admin'&&!projects.some(project=>project.id===currentProjectId))return;
    const controller=new AbortController();
    fetch(`/api/app?action=flight-schedules&projectId=${currentProjectId}${scheduleAssetId===undefined?'':`&assetId=${scheduleAssetId}`}`,{signal:controller.signal})
      .then(r=>{if(!r.ok)throw Error();return r.json();}).then(d=>{if(!controller.signal.aborted)setFlightSchedules(d.schedules??[]);})
      .catch(()=>{if(!controller.signal.aborted)setProjectLoadError('Flight schedules could not load. Retry to refresh them.');});
    return()=>controller.abort();
  },[user?.id,user?.role,currentProjectId,projects,projectsLoaded,projectLoadRevision,needsFlightSchedules,scheduleAssetId]);
  useEffect(()=>{
    if(!showFlighting||!user||!['admin','creator'].includes(user.role)||currentProjectId<=0)return;
    const controller=new AbortController();
    fetch(`/api/app?action=project-contacts&projectId=${currentProjectId}`,{signal:controller.signal})
      .then(r=>{if(!r.ok)throw Error();return r.json();}).then(d=>{if(!controller.signal.aborted)setProjectContacts(d.contacts??[]);})
      .catch(()=>{if(!controller.signal.aborted)setProjectLoadError('Project contacts could not load. Retry to refresh them.');});
    return()=>controller.abort();
  },[showFlighting,user?.id,user?.role,currentProjectId,projectLoadRevision]);
  useEffect(()=>{
    if(!user||!['admin','creator'].includes(user.role)||validationAssetId===undefined)return;
    const controller=new AbortController();
    fetch(`/api/app?action=validation-assignments&projectId=${currentProjectId}&assetId=${validationAssetId}`,{signal:controller.signal})
      .then(r=>{if(!r.ok)throw Error();return r.json();}).then(d=>{if(!controller.signal.aborted)setValidationAssignments(d.assignments??[]);})
      .catch(()=>{if(!controller.signal.aborted)setProjectLoadError('Field validation could not load. Retry to refresh it.');});
    if(!users.length)void fetch('/api/app?action=users',{signal:controller.signal}).then(r=>r.ok?r.json():null)
      .then(d=>{if(!controller.signal.aborted&&d?.users)setUsers(d.users);}).catch(()=>{});
    return()=>controller.abort();
  },[user?.id,user?.role,currentProjectId,projectLoadRevision,validationAssetId]);

  const districts = useMemo(
    () => Array.from(new Set(billboards.map((item) => item.district))).sort(),
    [billboards],
  );

  const allProjectNames = useMemo(
    () => Array.from(new Set(billboards.flatMap((item) => item.projectNames ?? (item.projectName ? [item.projectName] : [])))).sort(),
    [billboards],
  );

  const {filtered,centralFilterBoards} = useMemo(() => {
    if(!mapTab&&!showFlighting)return {filtered:[] as Billboard[],centralFilterBoards:[] as Billboard[]};
    const term = deferredQuery.trim().toLowerCase();
    const allProjectsMode = planningScope || (user?.role === "admin" && currentProjectId === 0);
    const filterBoards = (boards:Billboard[]) => boards.filter((item) => {
      const matchesSearch =
        !term ||
        [item.projectName, item.district, item.street, item.owner, item.advert,item.from,item.to,registrationNumber(item),
          ...(inventoryScope?Object.values(inventoryGeography(item,inventoryEvidence)).map((area:any)=>area?.name??''):[])]
          .join(" ")
          .toLowerCase()
          .includes(term);
      const matchesDistrict =
        district === "All areas" || item.district === district;
      const matchesProject =
        centralScope || !allProjectsMode ||
        allProjectsProjectFilter === "All projects" ||
        (item.projectNames ?? [item.projectName]).includes(allProjectsProjectFilter);
      const matchesAvailability =
        availability === "All status" ||
        (availability === "not-selected" ? (item.status ?? "not-selected") === "not-selected" : item.status === availability);
      const matchesBoardType =
        boardTypeFilter === "All types" ||
        item.mediaType === boardTypeFilter;
      const matchesFaces =
        facesFilter === "All faces" ||
        (facesFilter === "3+ faces"
          ? item.faces >= 3
          : item.faces === Number(facesFilter.split(" ")[0]));
      const matchesFlightStatus =
        mapFlightFilter === "All flight status" ||
        (centralScope?item.centralStates?.includes(mapFlightFilter):mapFlightFilter === markerState(item));
      const matchesLocation=!inventoryScope||matchesGeography(item,inventoryEvidence,inventoryGeo);
      const matchesVendor=!inventoryScope||!inventoryVendor||item.owner===inventoryVendor;
      const matchesPriority=!inventoryScope||!inventoryPriority||(inventoryPriority==='__missing__'?!assetPriority(item):assetPriority(item)===inventoryPriority);
      return (activeTab!=='planner'||!summaryAssetSet||summaryAssetSet.has(item.inventoryDbId??item.id)) && (!inventoryScope||!excludeFabricated||item.mediaType!=='fabricated-banner') && matchesSearch && matchesProject && matchesDistrict && matchesAvailability && matchesBoardType && matchesFaces && matchesFlightStatus && matchesLocation && matchesVendor && matchesPriority;
    });
    return {filtered:filterBoards(billboards),centralFilterBoards:centralScope?filterBoards(centralAllBoards):[]};
  }, [mapTab,showFlighting,summaryAssetSet,excludeFabricated,centralAllBoards,billboards, deferredQuery, user?.role, currentProjectId, planningScope,centralScope, allProjectsProjectFilter, district, availability, boardTypeFilter, facesFilter, mapFlightFilter,inventoryScope,inventoryEvidence,inventoryGeo,inventoryVendor,inventoryPriority]);

  const visibleAssets = useMemo(
    () =>
      showSelectedOnly
        ? filtered.filter((item) => shortlistSet.has(item.id))
        : filtered,
    [filtered, shortlistSet, showSelectedOnly],
  );
  const visibleAssetsById = useMemo(() => new Map(visibleAssets.map((item) => [item.id, item])), [visibleAssets]);
  const markerInteractionsRef = useRef<any>(null);
  markerInteractionsRef.current = {
    visibleAssetsById,
    toggleShortlist,
    setImportMessage,
    setInventoryView,
    inventoryScope,
    inventoryView,
    planningScope,
    shortlistSet,
    setInventoryFocusedId,
    setInventoryFocusRevision,
    setSelected,
    updateAssetPosition,
  };

  function fitMapToBillboardExtent(assets = visibleAssets, force = false) {
    if (!mapRef.current || !mapReady || !assets.length) return;
    const validAssets = assets.filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lng));
    if (!validAssets.length) return;
    const signature = validAssets
      .map((item) => `${item.id}:${Number(item.lat).toFixed(6)},${Number(item.lng).toFixed(6)}`)
      .join("|");
    if (!force && signature === lastExtentFitRef.current) return;
    lastExtentFitRef.current = signature;
    const map = mapRef.current;
    if(extentFitTimerRef.current)clearTimeout(extentFitTimerRef.current);
    extentFitTimerRef.current=window.setTimeout(() => {
      map.invalidateSize();
      if (validAssets.length === 1) {
        const onlyAsset = validAssets[0];
        if (onlyAsset) map.flyTo([onlyAsset.lat, onlyAsset.lng], 17, { duration: 0.9, easeLinearity: 0.2 });
        return;
      }
      const L = leafletRef.current;
      if (!L) return;
      const bounds = L.latLngBounds(validAssets.map((item) => [item.lat, item.lng]));
      if (bounds.isValid()) {
        const isMobile = typeof window !== "undefined" && window.matchMedia("(max-width: 760px)").matches;
        map.flyToBounds(bounds, {
          paddingTopLeft: inventoryScope ? [35,55] : isMobile ? [28, 110] : [sidebarOpen ? 420 : 70, 80],
          paddingBottomRight: inventoryScope ? [60,25] : isMobile ? [28, 92] : [80, 80],
          maxZoom: 16,
          duration: force ? 0.9 : 0.75,
        });
      }
    }, 120);
  }

  useEffect(() => {
    const imageLink=selected ? billboardOriginalImageUrl(selected) : "";
    setPhotoLinkDraft(/^data:/i.test(imageLink)?"":imageLink);
  }, [selected?.id, selected?.photoUrl, selected?.photoOriginalUrl]);

  useEffect(() => {
    setSourceAttrDraft(selected?.sourceAttributes ?? {});
  }, [selected?.id, selected?.sourceAttributes]);

  const flightByAssetId = useMemo(
    () => new Map(flightSchedules.map((item) => [item.asset_id, item])),
    [flightSchedules],
  );

  useEffect(() => {
    const schedule = selected ? flightByAssetId.get(selected.id) : null;
    setFlightDraft({
      stage: schedule?.stage ?? "design",
      flightStatus: schedule?.flight_status ?? "unflighted",
      durationDays: String(schedule?.duration_days || 30),
      reminderDays: String(schedule?.reminder_days || 3),
      note: schedule?.note ?? "",
    });
  }, [selected?.id, flightByAssetId]);

  const imageLibraryItems = useMemo(() => {
    if(!libraryTab)return [];
    const fromInventory = billboards
      .map((item) => {
        const image = billboardImageUrl(item);
        if (!image) return null;
        return {
          id: `billboard-${item.id}`,
          title: item.street,
          subtitle: `${mediaTypeLabel(item.mediaType)} · ${item.district}`,
          image,
          originalImage: billboardOriginalImageUrl(item),
          lat: item.lat,
          lng: item.lng,
          assetId: item.id,
          mediaType: item.mediaType,
          photoSharedAt: Number(item.photoSharedAt)||0,
          faceCount: Number(item.faces)||0,
          area: item.district || "Unassigned area",
          source: "Inventory",
        };
      })
      .filter(Boolean) as Array<{ id: string; title: string; subtitle: string; image: string; originalImage: string; lat: number; lng: number; assetId: number | null; mediaType: string; photoSharedAt: number; faceCount: number; area: string; source: string }>;
    const fromCollections = fieldCollections
      .map((collection) => {
        const data = collection.data ?? {};
        const rawImage = String(data.photo_url || data.photoUrl || data.image_url || data.imageUrl || data.photo || data.image || "");
        const image = normalizeImageUrl(rawImage);
        if (!image) return null;
        return {
          id: `collection-${collection.id}`,
          title: data.street || data.district || `Collection #${collection.id}`,
          subtitle: `${collection.collector ?? "Field user"} · ${collection.status}`,
          image,
          originalImage: originalImageUrl(rawImage),
          lat: collection.latitude,
          lng: collection.longitude,
          assetId: null as number | null,
          mediaType: normalizeMediaType(String(data.media_type||data.mediaType||data.type||'')),
          photoSharedAt: Number(collection.created_at)||0,
          faceCount: 0,
          area: String(data.district || data.area || data.region || collection.mission_name || "Unassigned area"),
          source: "Field collection",
        };
      })
      .filter(Boolean) as Array<{ id: string; title: string; subtitle: string; image: string; originalImage: string; lat: number; lng: number; assetId: number | null; mediaType: string; photoSharedAt: number; faceCount: number; area: string; source: string }>;
    return [...fromInventory, ...fromCollections];
  }, [libraryTab,billboards, fieldCollections]);

  const imageLibraryRouteGroups = useMemo(() => {
    if(!libraryTab||!imageLibraryItems.length)return [];
    const imageByAssetId=new Map(imageLibraryItems.filter(item=>item.source==='Inventory'&&item.assetId!==null).map(item=>[item.assetId!,item]));
    return groupLamppostRoutes(billboards)
      .map(route=>{
        const photos=uniqueImageReferences(route.boards.map(board=>imageByAssetId.get(board.id)).filter(Boolean))
          .sort((a,b)=>b.photoSharedAt-a.photoSharedAt);
        return { ...route, poleCount:route.boards.length, faceCount:route.boards.reduce((sum,board)=>sum+(Number(board.faces)||0),0),
          areas:[...new Set(route.boards.map(board=>board.district).filter(Boolean))], photos, photo:photos[0] };
      })
      .filter(route=>route.photos.length>0);
  },[libraryTab,billboards,imageLibraryItems]);

  const imageLibraryGroups = useMemo(() => {
    const grouped = new Map<string, typeof imageLibraryItems>();
    imageLibraryItems.filter(item=>item.mediaType!=='lamp-post'||item.source!=='Inventory').forEach((item) => {
      const area = item.area?.trim() || "Unassigned area";
      const items = grouped.get(area) ?? [];
      items.push(item);
      grouped.set(area, items);
    });
    return Array.from(grouped.entries())
      .map(([area, items]) => ({ area, items }))
      .sort((a, b) => a.area.localeCompare(b.area));
  }, [imageLibraryItems]);
  const libraryTerms=useMemo(()=>deferredLibraryQuery.toLowerCase().trim().split(/\s+/).filter(Boolean),[deferredLibraryQuery]);
  const libraryPhotoRows=useMemo(()=>imageLibraryGroups.flatMap(group=>group.items
    .filter(item=>libraryTerms.every(term=>`${group.area} ${item.title} ${item.subtitle} ${item.source}`.toLowerCase().includes(term)))
    .map(item=>({area:group.area,item}))),[imageLibraryGroups,libraryTerms]);
  const libraryRoutes=useMemo(()=>imageLibraryRouteGroups.filter(route=>libraryTerms.every(term=>`${route.label} ${route.areas.join(" ")}`.toLowerCase().includes(term))),[imageLibraryRouteGroups,libraryTerms]);
  const libraryPageKey=`${currentProjectId}:${deferredLibraryQuery}`;
  const libraryPhotoPage=useWorkspacePage(libraryPhotoRows,libraryPageKey,48);
  const libraryRoutePage=useWorkspacePage(libraryRoutes,libraryPageKey,24);
  const visibleLibraryGroups=Array.from(libraryPhotoPage.rows.reduce((groups,{area,item})=>{
    if(!groups.has(area))groups.set(area,[]);
    groups.get(area)!.push(item);
    return groups;
  },new Map<string,typeof imageLibraryItems>()));

  const plannedAssets = useMemo(()=>{
    if(!shortlist.length||!mapTab)return [];
    const byId=new Map(billboards.map(item=>[item.id,item]));
    return shortlist.map(id=>byId.get(id)).filter(Boolean) as Billboard[];
  },[billboards,shortlist,mapTab]);

  const itemTotal = (id: number) => {
    const item = costs[id];
    if (!item) return 0;
    return Number(item.rental || 0) + Number(item.printing || 0) +
      Number(item.transport || 0) + Number(item.flighting || 0);
  };
  const totalCost = plannedAssets.reduce((sum, item) => sum + itemTotal(item.id), 0);

  useEffect(() => {
    if ((!user && !sharedProject) || !mapNode.current || mapRef.current) return;
    let cancelled = false;
    setMapError("");
    import("leaflet").then(async (L) => {
      if (cancelled || !mapNode.current || mapRef.current) return;
      leafletRef.current = L;
      const map = L.map(mapNode.current, {
        zoomControl: false,
        attributionControl: true,
        zoomAnimation: true,
        fadeAnimation: true,
        markerZoomAnimation: true,
        zoomAnimationThreshold: 8,
      }).setView([-6.1455, 39.2269], 14);
      mapRef.current = map;
      // Reconcile marker DOM once after a pan/zoom settles, never during the
      // intermediate animation frames.
      map.on("moveend", () => setMapViewportRevision((revision) => revision + 1));
      const updateSymbolDetail=()=>map.getContainer().classList.toggle("map-symbol-overview",map.getZoom()<12);
      map.on("zoomend",updateSymbolDetail);
      updateSymbolDetail();
      tileRef.current = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
      }).addTo(map);
      if (cancelled) return;
      L.control.zoom({ position: "bottomright" }).addTo(map);
      setMapReady(true);
    }).catch((error) => {
      console.error("Leaflet map startup failed", error);
      if (!cancelled) {
        setMapReady(false);
        setMapError(error instanceof Error ? error.message.slice(0, 180) : String(error).slice(0, 180));
      }
    });
    return () => {
      cancelled = true;
      if(extentFitTimerRef.current)clearTimeout(extentFitTimerRef.current);
      mapRef.current?.remove();
      mapRef.current = null;
      labelsRef.current = null;
      markersRef.current.clear();
      clusterMarkersRef.current.clear();
      setMapReady(false);
    };
  }, [user, sharedProject]);

  useEffect(() => {
    const urls: Record<string, string> = {
      street: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
      light: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
      satellite: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    };
    tileRef.current?.setUrl(urls[baseMap]);
    tileRef.current?.getContainer()?.classList.toggle("spotlight-light-tiles", baseMap === "light");
    const osmAttribution = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';
    const imageryAttribution = 'Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community';
    mapRef.current?.attributionControl.removeAttribution(osmAttribution).removeAttribution(imageryAttribution);
    mapRef.current?.attributionControl.addAttribution(baseMap === "satellite" ? imageryAttribution : osmAttribution);
    const map=mapRef.current,L=leafletRef.current;
    if(map&&L&&baseMap==="satellite"){
      labelsRef.current??=L.tileLayer(
        "https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
        { maxZoom: 19 },
      );
      if(labelsRef.current&&!map.hasLayer(labelsRef.current))labelsRef.current.addTo(map);
    }else labelsRef.current?.remove();
  }, [baseMap, mapReady]);

  function focusItem(item: Billboard, openDetails = true) {
    if(extentFitTimerRef.current)clearTimeout(extentFitTimerRef.current);
    setSelected(openDetails ? item : null);
    if(inventoryScope){setInventoryFocusedId(item.id);setInventoryFocusRevision(v=>v+1);if(inventoryView==='table')setInventoryView('split');}
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 760px)").matches) {
      setSidebarOpen(false);
    }
    mapRef.current?.flyTo([item.lat, item.lng], 17, {
      duration: 1.35,
      easeLinearity: 0.18,
      animate: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    });
  }

  function focusLampPostRoute(route: { boards: Billboard[] }) {
    const located=route.boards.filter(item=>validGpsCoordinates(item.lat,item.lng));
    if(!located.length){setImportMessage('This route has no recorded GPS positions to show on the map.');return;}
    resetFilters();
    setMapPurpose(user?.role==='planner'?'planning':'inventory');
    setPlanOpen(false);
    setInventoryView('split');
    setSelected(null);
    setActiveTab('planner');
    window.setTimeout(()=>{
      const coordinates=located.map(item=>[Number(item.lat),Number(item.lng)] as [number,number]);
      mapRef.current?.flyToBounds(coordinates,{padding:[56,56],maxZoom:17,duration:.9,animate:!window.matchMedia('(prefers-reduced-motion: reduce)').matches});
    },180);
  }

  function generateAssetId() {
    return Date.now() + Math.floor(Math.random() * 1000);
  }

  async function persistAsset(item: Billboard) {
    try {
    const response = await fetch("/api/app?action=inventory", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: [item], projectId: currentProjectId }),
    });
    if (!response.ok) {
      throw new Error("Save failed");
    }
    return true;
    } catch {
      setImportMessage("Could not save changes. Your draft is still open; please retry.");
      return false;
    }
  }

  async function saveSelectedPhoto(nextPhotoUrl: string) {
    if (!selected || !canManage) return;
    const rawPhotoUrl = nextPhotoUrl.trim();
    const normalizedPhotoUrl = normalizeImageUrl(rawPhotoUrl);
    const updated = {
      ...selected,
      photoUrl: normalizedPhotoUrl,
      photoOriginalUrl: rawPhotoUrl && normalizedPhotoUrl !== rawPhotoUrl ? originalImageUrl(rawPhotoUrl) : undefined,
    };
    setPhotoSaving(true);
    const saved = await persistAsset(updated);
    setPhotoSaving(false);
    if (!saved) return;
    invalidateImageCache([billboardImageUrl(selected),normalizedPhotoUrl]);
    setBillboards((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    setSelected(updated);
    const imageLink=updated.photoOriginalUrl || updated.photoUrl || "";
    setPhotoLinkDraft(/^data:/i.test(imageLink)?"":imageLink);
    setImportMessage(updated.photoUrl ? "Billboard image saved" : "Billboard image removed");
    window.setTimeout(() => setImportMessage(""), 2500);
  }

  async function uploadSelectedPhoto(file: File | undefined) {
    if (!file) return;
    try {
      setPhotoSaving(true);
      const photoUrl = await imageFileToDataUrl(file);
      await saveSelectedPhoto(photoUrl);
    } catch (error) {
      console.error(error);
      setPhotoSaving(false);
      setImportMessage("Could not upload image");
      window.setTimeout(() => setImportMessage(""), 2500);
    }
  }

  async function attachSelectedPhotoLink(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await saveSelectedPhoto(photoLinkDraft);
  }

  async function saveSelectedSourceAttributes() {
    if (!selected || !canManage) return;
    const cleaned = Object.fromEntries(
      Object.entries(sourceAttrDraft).map(([key, value]) => [key, String(value ?? "")]),
    );
    const updated = applySourceAttributesToBillboard(selected, cleaned);
    setSourceAttrSaving(true);
    const saved = await persistAsset(updated);
    setSourceAttrSaving(false);
    if (!saved) return;
    setBillboards((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    setSelected(updated);
    setImportMessage("Uploaded attributes saved");
    window.setTimeout(() => setImportMessage(""), 2500);
  }

  async function refreshFlighting() {
    if (!currentProjectId) return;
    const [scheduleData, contactData] = await Promise.all([
      fetch(`/api/app?action=flight-schedules&projectId=${currentProjectId}`).then((response) => response.ok ? response.json() : null),
      fetch(`/api/app?action=project-contacts&projectId=${currentProjectId}`).then((response) => response.ok ? response.json() : null),
    ]);
    setFlightSchedules(scheduleData?.schedules ?? []);
    setProjectContacts(contactData?.contacts ?? []);
  }

  async function saveFlightSchedule(assetIds: number[]) {
    if (!assetIds.length) return;
    const now = Date.now();
    const effectiveFlightStatus = flightDraft.stage === "flighted"
      ? "flighted"
      : flightDraft.stage === "removed"
        ? "deflighted"
        : flightDraft.flightStatus;
    if(effectiveFlightStatus==="flighted"){
      const selectedIds=new Set(assetIds);
      const occupied=billboards.filter(asset=>selectedIds.has(asset.id)&&asset.activeFlightElsewhere).length;
      if(occupied&&!window.confirm(`${occupied} selected billboard${occupied===1?' is':'s are'} active on another project. Continue only if the placement is available for this flight.`))return;
    }
    setFlightSaving(true);
    const response = await fetch("/api/app?action=flight-schedule", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: currentProjectId,
        assetIds,
        stage: flightDraft.stage,
        flightStatus: effectiveFlightStatus,
        startAt: effectiveFlightStatus === "flighted" ? now : null,
        durationDays: Number(flightDraft.durationDays) || 0,
        reminderDays: Number(flightDraft.reminderDays) || 0,
        note: flightDraft.note,
      }),
    });
    const data = await response.json();
    setFlightSaving(false);
    if (!response.ok) {
      setImportMessage(data.error ?? "Could not save flight schedule");
      window.setTimeout(() => setImportMessage(""), 2500);
      return;
    }
    await refreshFlighting();
    const endAt = effectiveFlightStatus === "flighted" && Number(flightDraft.durationDays)
      ? now + Number(flightDraft.durationDays) * 86400000
      : "";
    setBillboards((current) => current.map((asset) => assetIds.includes(asset.id)
      ? { ...asset, flightStatus: effectiveFlightStatus, flightStage: flightDraft.stage, flightExpiry: endAt }
      : asset));
    if (selected && assetIds.includes(selected.id)) {
      setSelected({ ...selected, flightStatus: effectiveFlightStatus, flightStage: flightDraft.stage, flightExpiry: endAt });
    }
    if (data.whatsapp?.length) {
      window.open(data.whatsapp[0].link, "_blank", "noopener,noreferrer");
    }
    setImportMessage(`${assetIds.length} billboard(s) flight schedule updated`);
    window.setTimeout(() => setImportMessage(""), 3000);
  }

  function openFlightAsset(asset: Billboard) {
    const schedule = flightByAssetId.get(asset.id);
    setSelected(asset);
    setFlightDraft({
      stage: schedule?.stage ?? "design",
      flightStatus: schedule?.flight_status ?? "unflighted",
      durationDays: String(schedule?.duration_days || 30),
      reminderDays: String(schedule?.reminder_days || 3),
      note: schedule?.note ?? "",
    });
    setFlightAssetPopup(asset);
  }

  function showFlightAssetOnMap(asset: Billboard) {
    setFlightAssetPopup(null);
    setActiveTab("planner");
    window.setTimeout(() => focusItem(asset), 100);
  }

  async function saveTrackerField(asset: Billboard, field: string, value: string) {
    if (!canPlan) return;
    const key = TRACKER_ATTR_KEYS[field]?.[1] ?? field;
    const updated = {
      ...asset,
      sourceAttributes: {
        ...(asset.sourceAttributes ?? {}),
        [key]: value,
      },
    };
    setTrackerSavingId(asset.id);
    const saved = await persistAsset(updated);
    setTrackerSavingId(null);
    if (!saved) return;
    setBillboards((current) => current.map((item) => (item.id === asset.id ? updated : item)));
    if (selected?.id === asset.id) setSelected(updated);
  }

  function exportTracker(type: "design" | "cost" | "comprehensive") {
    window.open(`/api/app?action=export-tracker&projectId=${currentProjectId}&type=${type}`, "_blank", "noopener,noreferrer");
  }

  async function saveProjectContact(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const response = await fetch("/api/app?action=project-contacts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: contactDraft.id,
        projectId: contactDraft.projectId === "global" ? 0 : currentProjectId,
        name: contactDraft.name,
        emails: contactDraft.emails,
        phones: contactDraft.phones,
        isDefault: true,
      }),
    });
    const data = await response.json();
    if (response.ok) {
      setProjectContacts(data.contacts ?? []);
      setContactDraft({ name: "", emails: "", phones: "", projectId: "project" });
      setImportMessage("Contact saved");
    } else {
      setImportMessage(data.error ?? "Could not save contact");
    }
    window.setTimeout(() => setImportMessage(""), 2500);
  }

  function editProjectContact(contact: ProjectContact) {
    setContactDraft({
      id: contact.id,
      name: contact.name,
      emails: contact.emails,
      phones: contact.phones,
      projectId: contact.project_id === 0 ? "global" : "project",
    });
  }

  async function sendDueFlightReminders() {
    const response = await fetch("/api/app?action=send-flight-reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: currentProjectId }),
    });
    const data = await response.json();
    if (data.whatsapp?.length) window.open(data.whatsapp[0].link, "_blank", "noopener,noreferrer");
    const smsRecipients = Array.isArray(data.sms) ? data.sms.length : 0;
    setImportMessage(`${data.sent ?? 0} billboard(s) checked for automatic deflighting reminders · SMS recipients: ${smsRecipients}`);
    window.setTimeout(() => setImportMessage(""), 3000);
    await refreshFlighting();
  }

  async function updateAssetPosition(item: Billboard, lat: number, lng: number) {
    const roundedLat = Math.round(lat * 1_000_000) / 1_000_000;
    const roundedLng = Math.round(lng * 1_000_000) / 1_000_000;
    const updated = { ...item, lat: roundedLat, lng: roundedLng };
    if (!await persistAsset(updated)) {
      markersRef.current.get(item.id)?.setLatLng([item.lat, item.lng]);
      return;
    }
    setBillboards((current) =>
      current.map((asset) => (asset.id === item.id ? updated : asset)),
    );
    if (selected?.id === item.id) setSelected(updated);
    setPositionHint(`Updated ${updated.street} position`);
    window.setTimeout(() => setPositionHint(null), 2500);
  }

  function resetAssetDraft() {
    const center = mapRef.current?.getCenter();
    setAssetDraft({
      street: "",
      district: "",
      owner: "",
      from: "",
      to: "",
      height: 0,
      width: 0,
      faces: 1,
      mediaType: "lamp-post",
      status: "not-selected",
      occupied: false,
      advert: "",
      lampPosts: 1,
      photoUrl: "",
      lat: center?.lat ?? -6.1455,
      lng: center?.lng ?? 39.2269,
      rentalPrice: 0,
      printingPrice: 0,
      transportPrice: 0,
      flightingPrice: 0,
    });
  }

  async function saveNewAsset(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const draft = assetDraft;
    const newAsset: Billboard = {
      id: generateAssetId(),
      street: draft.street?.trim() || "Unnamed billboard",
      district: draft.district?.trim() || "Unspecified area",
      owner: draft.owner?.trim() || "Unknown",
      priority: draft.priority||"",
      registrationNumber: draft.registrationNumber?.trim()||"",
      mediaGroup: draft.mediaGroup?.trim()||"",
      installations: draft.installations??null,
      from: draft.from?.trim() || "—",
      to: draft.to?.trim() || "—",
      brackets: "—",
      height: Number(draft.height) || 0,
      width: Number(draft.width) || 0,
      faces: Number(draft.faces) || 1,
      occupied: Boolean(draft.occupied),
      advert: draft.advert?.trim() || "No advert recorded",
      lampPosts:
        draft.mediaType === "lamp-post"
          ? Number(draft.lampPosts) || 1
          : 0,
      arrangement: "Not recorded",
      lat: Number(draft.lat),
      lng: Number(draft.lng),
      mediaType: draft.mediaType || "lamp-post",
      status: normalizeUploadStatus(String(draft.status ?? "not-selected")),
      photoUrl: normalizeImageUrl(String(draft.photoUrl ?? "")),
      photoOriginalUrl: normalizeImageUrl(String(draft.photoUrl ?? "")) !== String(draft.photoUrl ?? "").trim()
        ? originalImageUrl(String(draft.photoUrl ?? ""))
        : undefined,
      projectId: currentProjectId,
      rentalPrice: Number(draft.rentalPrice) || 0,
      printingPrice: Number(draft.printingPrice) || 0,
      transportPrice: Number(draft.transportPrice) || 0,
      flightingPrice: Number(draft.flightingPrice) || 0,
    };
    if (
      !Number.isFinite(newAsset.lat) ||
      !Number.isFinite(newAsset.lng) ||
      String(draft.lat ?? "").trim() === "" ||
      String(draft.lng ?? "").trim() === "" ||
      !validGpsCoordinates(newAsset.lat,newAsset.lng)
    ) {
      setImportMessage("Please provide valid latitude and longitude values.");
      return;
    }
    setAddOpen(false);
    setImportReview([newAsset]);
  }

  useEffect(() => {
    const generation = ++markerRenderGenerationRef.current;
    let frame = 0;
    if (!mapTab || (inventoryScope&&inventoryView==="table") || !mapRef.current || !mapReady) return;
    const L = leafletRef.current;
    if (!L) return;
    // Thousands of off-screen DOM markers make Leaflet pan/zoom and React
    // selection updates expensive. Keep a generous viewport buffer so nearby
    // markers are ready before they enter the screen; inventory remains whole.
    const map=mapRef.current,viewport=map.getBounds().pad(0.35);
    const south=viewport.getSouth(),north=viewport.getNorth(),west=viewport.getWest(),east=viewport.getEast();
    const inView=visibleAssets.filter(item=>item.lat>=south&&item.lat<=north&&item.lng>=west&&item.lng<=east);
    const zoom=map.getZoom();
    const {singles:renderedAssets,clusters}=mapOverview(inView,zoom,item=>map.project([item.lat,item.lng],zoom),new Set([selected?.id,inventoryScope?inventoryFocusedId:null]));
    const clusterKeys=new Set(clusters.map(cluster=>cluster.key));
    for(const [key,entry] of clusterMarkersRef.current){
      if(!clusterKeys.has(key)){entry.marker.remove();clusterMarkersRef.current.delete(key);}
    }
    for(const cluster of clusters){
      const [[south,west],[north,east]]=cluster.bounds,center:[number,number]=[(south+north)/2,(west+east)/2];
      const label=`${cluster.count} assets. Zoom in to view individual locations.`;
      const icon=()=>L.divIcon({className:"asset-map-cluster",html:`<span>${cluster.count}</span>`,iconSize:[38,38],iconAnchor:[19,19]});
      const existing=clusterMarkersRef.current.get(cluster.key);
      if(existing){
        if(existing.cluster.count!==cluster.count)existing.marker.setIcon(icon());
        if(!existing.marker.getLatLng().equals(center))existing.marker.setLatLng(center);
        existing.cluster=cluster;
        existing.marker.getElement()?.setAttribute("aria-label",label);
        continue;
      }
      const marker=L.marker(center,{icon:icon(),keyboard:true,zIndexOffset:100}).addTo(map) as LeafletMarker;
      const entry={marker,cluster};
      marker.getElement()?.setAttribute("aria-label",label);
      marker.on("click",()=>{
        const bounds=L.latLngBounds(entry.cluster.bounds);
        const nextZoom=Math.max(map.getZoom()+2,Math.min(16,map.getBoundsZoom(bounds,false,L.point(75,75))));
        map.setView(bounds.getCenter(),Math.min(16,nextZoom),{animate:false});
      });
      clusterMarkersRef.current.set(cluster.key,entry);
    }
    const assetsById = new Map(renderedAssets.map((item) => [item.id, item]));
    markersRef.current.forEach((marker, id) => {
      if (!assetsById.has(id)) {
        marker.remove();
        markersRef.current.delete(id);
      }
    });
    const upsertMarker = (item: Billboard) => {
      let marker = markersRef.current.get(item.id);
      const active = selected?.id === item.id || (inventoryScope && inventoryFocusedId===item.id);
      const inPlan=shortlistSet.has(item.id);
      const symbolHtml=markerHtml(item,active,(planningScope||inventoryScope)&&inPlan);
      const createIcon=()=>{
        const {hitWidth,hitHeight}=markerSize(item);
        return L.divIcon({className:"asset-marker-wrap",html:symbolHtml,iconSize:[hitWidth,hitHeight],iconAnchor:[hitWidth/2,hitHeight/2]});
      };
      if (!marker) {
        marker=L.marker([item.lat,item.lng],{icon:createIcon()}) as LeafletMarker;
        (marker as any)._spotlightSymbol=symbolHtml;
        (marker as any)._spotlightPosition=`${item.lat},${item.lng}`;
        marker.on("click", (event: any) => {
          const current = markerInteractionsRef.current;
          const asset = current.visibleAssetsById.get(item.id) ?? item;
          if ((event.originalEvent as MouseEvent)?.shiftKey) {
          const wasSelected = current.shortlistSet.has(item.id);
            current.toggleShortlist(item.id);
            current.setImportMessage(`${asset.street} ${wasSelected ? "removed from" : "added to"} ${current.inventoryScope ? "selection" : "plan"}`);
            if (current.inventoryScope && current.inventoryView === "map") current.setInventoryView("split");
            window.setTimeout(() => current.setImportMessage(""), 1600);
            return;
          }
          if (current.inventoryScope) {
            current.setSelected(null);
            current.setInventoryFocusedId(item.id);
            current.setInventoryFocusRevision((revision: number) => revision + 1);
            if (current.inventoryView === "map") current.setInventoryView("split");
          } else {
            current.setSelected(asset);
          }
        });
        marker.on("popupopen", () => {
          const element = marker?.getPopup()?.getElement();
          element?.querySelector<HTMLButtonElement>("[data-image-url]")?.addEventListener("click", (event) => {
            const imageUrl = (event.currentTarget as HTMLButtonElement).dataset.imageUrl;
            if (imageUrl) {
              setViewingPhoto(imageUrl);
              setPhotoViewerOpen(true);
            }
          }, { once: true });
        });
        markersRef.current.set(item.id, marker);
      }
      const markerAny = marker as any;
      const positionKey = `${item.lat},${item.lng}`;
      if (markerAny._spotlightPosition !== positionKey) {
        marker.setLatLng([item.lat, item.lng]);
        markerAny._spotlightPosition = positionKey;
      }
      // Keep the DOM node and animation stable when unrelated filters/state render.
      if (markerAny._spotlightSymbol !== symbolHtml) marker.setIcon(createIcon());
      (marker as any)._spotlightSymbol=symbolHtml;
      // Do not tear down and recreate popup elements on unrelated map renders.
      if (!planningScope && !inventoryScope && !marker.getPopup()) {
        marker.bindPopup(popupHtml(item), { closeButton: false, minWidth: 210, maxWidth: 250 });
      }
      const draggable = editingPosition && active;
      if (markerAny.dragging) {
        if (markerAny._spotlightDraggable !== draggable) {
          if (draggable) markerAny.dragging.enable();
          else markerAny.dragging.disable();
          markerAny._spotlightDraggable = draggable;
          marker.off("dragend");
          if (draggable) {
            marker.on("dragend", (event) => {
              const current = markerInteractionsRef.current;
              const asset = current.visibleAssetsById.get(item.id) ?? item;
              const { lat, lng } = (event.target as LeafletMarker).getLatLng();
              current.updateAssetPosition(asset, lat, lng);
            });
          }
        }
      }
      if (!mapRef.current!.hasLayer(marker)) marker.addTo(mapRef.current!);
      const zIndex = active ? 2000 : planningScope && inPlan ? 1000 : 0;
      if (markerAny._spotlightZIndex !== zIndex) {
        marker.setZIndexOffset(zIndex);
        markerAny._spotlightZIndex = zIndex;
      }
      const ariaLabel = `${item.street}, ${mediaTypeLabel(item.mediaType)}, ${item.faces} faces, ${markerState(item)}${active?", selected":""}${planningScope && inPlan ? ", in this plan" : ""}`;
      const element = marker.getElement();
      if (element && markerAny._spotlightAriaLabel !== ariaLabel) {
        element.setAttribute("aria-label", ariaLabel);
        markerAny._spotlightAriaLabel = ariaLabel;
      }
    };
    // Paint the active feature first, then yield between small batches. This
    // keeps panning, zooming and selection responsive even for large projects.
    const activeIndex = renderedAssets.findIndex((item) => item.id === selected?.id || (inventoryScope && item.id === inventoryFocusedId));
    if (activeIndex >= 0) upsertMarker(renderedAssets[activeIndex]);
    const queue = activeIndex < 0 ? renderedAssets : renderedAssets.filter((_, index) => index !== activeIndex);
    let cursor = 0;
    const renderBatch = () => {
      if (generation !== markerRenderGenerationRef.current) return;
      const end = Math.min(cursor + 72, queue.length);
      while (cursor < end) upsertMarker(queue[cursor++]);
      if (cursor < queue.length) frame = requestAnimationFrame(renderBatch);
    };
    frame = requestAnimationFrame(renderBatch);
    return () => cancelAnimationFrame(frame);
  }, [visibleAssets, selected?.id, mapReady, mapViewportRevision, editingPosition, shortlistSet, planningScope,inventoryScope,inventoryFocusedId,inventoryView,mapTab]);

  useEffect(() => {
    if (!boxSelectMode || !mapRef.current || !mapReady) return;
    const map = mapRef.current;
    let cancelled = false;
    let onDownHandler: ((event: any) => void) | null = null;
    let onMoveHandler: ((event: any) => void) | null = null;
    let onUpHandler: ((event: any) => void) | null = null;
    setImportMessage(inventoryScope?"Drag a box to select billboards in the table.":"Drag a box around billboards to add them to the current plan");
    map.dragging.disable();
    import("leaflet").then((L) => {
      if (cancelled) return;
      const clearBox = () => {
        selectionBoxRef.current?.remove();
        selectionBoxRef.current = null;
      };
      const onDown = (event: any) => {
        if (event.originalEvent?.button !== 0) return;
        selectionStartRef.current = event.latlng;
        clearBox();
        map.on("mousemove", onMove);
        map.on("mouseup", onUp);
      };
      const onMove = (event: any) => {
        if (!selectionStartRef.current) return;
        const bounds = L.latLngBounds(selectionStartRef.current, event.latlng);
        if (!selectionBoxRef.current) {
          selectionBoxRef.current = L.rectangle(bounds, {
            color: "#0d9668",
            weight: 2,
            fillColor: "#0d9668",
            fillOpacity: 0.08,
            dashArray: "6 5",
          }).addTo(map);
        } else {
          selectionBoxRef.current.setBounds(bounds);
        }
      };
      const onUp = (event: any) => {
        if (!selectionStartRef.current) return;
        const bounds = L.latLngBounds(selectionStartRef.current, event.latlng);
        const selectedAssets = visibleAssets.filter((asset) => bounds.contains([asset.lat, asset.lng]));
        addAssetsToPlan(selectedAssets);
        if(inventoryScope&&selectedAssets.length)setInventoryView('split');
        setImportMessage(`${selectedAssets.length} billboard${selectedAssets.length === 1 ? "" : "s"} ${inventoryScope?'selected':'added to plan'}`);
        window.setTimeout(() => setImportMessage(""), 1800);
        selectionStartRef.current = null;
        clearBox();
        map.off("mousemove", onMove);
        map.off("mouseup", onUp);
        setBoxSelectMode(false);
      };
      onDownHandler = onDown;
      onMoveHandler = onMove;
      onUpHandler = onUp;
      map.on("mousedown", onDown);
    });
    return () => {
      cancelled = true;
      if (onDownHandler) map.off("mousedown", onDownHandler);
      if (onMoveHandler) map.off("mousemove", onMoveHandler);
      if (onUpHandler) map.off("mouseup", onUpHandler);
      selectionStartRef.current = null;
      selectionBoxRef.current?.remove();
      selectionBoxRef.current = null;
      map.dragging.enable();
      setImportMessage("");
    };
  }, [boxSelectMode, mapReady, visibleAssets]);

  useEffect(() => {
    if (!placingAsset || !mapRef.current) return;
    const map = mapRef.current;
    const handler = (event: { latlng: { lat: number; lng: number } }) => {
      const { lat, lng } = event.latlng;
      setAssetDraft((current) => ({ ...current, lat, lng }));
      setPlacingAsset(false);
      setAddOpen(true);
    };
    map.on("click", handler);
    return () => { map.off("click", handler); };
  }, [placingAsset]);

  useEffect(() => {
    if (!mapTab || (inventoryScope&&inventoryView==="table") || !mapReady || !visibleAssets.length) return;
    fitMapToBillboardExtent(visibleAssets);
  }, [mapTab, mapReady, visibleAssets, sidebarOpen, inventoryScope,inventoryView]);

  useEffect(() => {
    const timer = setTimeout(() => mapRef.current?.invalidateSize(), 260);
    return () => clearTimeout(timer);
  }, [sidebarOpen, planOpen]);

  useEffect(() => {
    setPlanSaveMessage("");
  }, [planName, planNote, shortlist, costs, currentProjectId, decision]);

  useEffect(() => {
    if (activeTab !== "planner") return;
    const timers = [80, 260, 650].map((delay) =>
      window.setTimeout(() => mapRef.current?.invalidateSize(), delay),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [activeTab, currentProjectId, sharedProject, billboards.length]);

  useEffect(() => {
    if (!user || activeTab !== "library") return;
    const controller=new AbortController();
    setFieldCollections([]);setSelectedCollection(null);setCollectionPhotos([]);
    fetch(`/api/app?action=field-collections&projectId=${currentProjectId}`,{signal:controller.signal}).then(r=>r.ok?r.json():null).then(d=>{if(!controller.signal.aborted&&d?.collections)setFieldCollections(d.collections);}).catch(()=>{});
    return()=>controller.abort();
  }, [user, activeTab, currentProjectId]);

  useEffect(() => {
    if (!user || activeTab !== "field") return;
    if (!["admin", "creator", "viewer"].includes(user.role)) return;
    Promise.all([
      fetch(`/api/app?action=missions&projectId=${currentProjectId}`).then((r) => r.ok ? r.json() : null),
      fetch("/api/app?action=user-groups").then((r) => r.ok ? r.json() : null),
      fetch("/api/app?action=boundaries").then((r) => r.ok ? r.json() : null),
      fetch("/api/app?action=users").then((r) => r.ok ? r.json() : null),
    ]).then(([mData, gData, bData, uData]) => {
      if (mData?.missions) setMissions(mData.missions);
      if (gData?.groups) setUserGroups(gData.groups);
      if (bData?.boundaries) setBoundaries(bData.boundaries);
      if (uData?.users) setUsers(uData.users);
    });
  }, [user, activeTab, currentProjectId]);

  async function loadPhoto(photoId: number) {
    const r = await fetch(`/api/app?action=photo&id=${photoId}`);
    const d = await r.json();
    setViewingPhoto(d.photo ?? null);
    setPhotoViewerOpen(true);
  }

  async function validateCollection(id: number, status: "validated" | "rejected") {
    await fetch("/api/app?action=validate-collection", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, status }),
    });
    setFieldCollections((prev) => prev.map((c) => c.id === id ? { ...c, status } : c));
    setSelectedCollection((prev: any) => prev?.id === id ? { ...prev, status } : prev);
  }

  async function saveMission(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const assignedUsers = form.getAll("assignedUsers").map(Number).filter(Boolean);
    const assignedGroups = form.getAll("assignedGroups").map(Number).filter(Boolean);
    const config = {
      requiredFields: String(form.get("requiredFields") || "district,street").split(",").map((s) => s.trim()),
      photoRequired: form.get("photoRequired") === "on",
      minPhotos: Number(form.get("minPhotos")) || 1,
      lamppostCapture: form.get("lamppostCapture") === "on",
    };
    await fetch("/api/app?action=missions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: editingMission?.id, projectId: currentProjectId, name: form.get("name"), description: form.get("description"), status: form.get("status") || "active", assignedUsers, assignedGroups, config, boundaryId: Number(form.get("boundaryId")) || null }),
    });
    setMissionFormOpen(false);
    setEditingMission(null);
    const r = await fetch(`/api/app?action=missions&projectId=${currentProjectId}`);
    const d = await r.json();
    setMissions(d.missions ?? []);
  }

  async function deleteMission(mission: any) {
    const name = mission?.name ?? "this mission";
    if (!window.confirm(`Delete mission "${name}"?\n\nSubmitted field reports will be kept, but this mission will no longer appear for field users.`)) return;
    const response = await fetch("/api/app?action=delete-mission", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: mission.id, projectId: currentProjectId }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      setImportMessage(data.error || "Unable to delete mission");
      window.setTimeout(() => setImportMessage(""), 2500);
      return;
    }
    setMissions((current) => current.filter((item) => item.id !== mission.id));
    setImportMessage("Mission deleted");
    window.setTimeout(() => setImportMessage(""), 2500);
  }

  async function saveGroup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const response = await fetch("/api/app?action=user-groups", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: editingGroup?.id, name: form.get("name"), description: form.get("description") }),
    });
    const result = await response.json();
    const groupId = editingGroup?.id ?? result.id;
    if (groupId) {
      await fetch("/api/app?action=group-members", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupId, userIds: form.getAll("memberIds").map(Number).filter(Boolean) }),
      });
    }
    setGroupFormOpen(false);
    setEditingGroup(null);
    const r = await fetch("/api/app?action=user-groups");
    const d = await r.json();
    setUserGroups(d.groups ?? []);
  }

  async function deleteGroup(id: number) {
    if (!window.confirm("Delete this group? Field users will remain available.")) return;
    await fetch(`/api/app?action=group&id=${id}`, { method: "DELETE" });
    const response = await fetch("/api/app?action=user-groups");
    const data = await response.json();
    setUserGroups(data.groups ?? []);
  }

  async function uploadBoundary(file: File) {
    const text = await file.text();
    const name = file.name.replace(/\.geojson$/i, "");
    const isZanzibar = text.includes("Shehia");
    await fetch("/api/app?action=boundaries", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, geojson: text, boundaryType: isZanzibar ? "zanzibar" : "mainland" }),
    });
    const r = await fetch("/api/app?action=boundaries");
    const d = await r.json();
    setBoundaries(d.boundaries ?? []);
  }

  function applySharedMapData(data: any) {
    setSharedProject(data.project);
    setCurrentProjectId(data.project.id);
    setProjects([data.project]);
    setBillboards(
      (data.inventory ?? []).map((item: Billboard) => ({
        ...item,
        district: renameDistrict(item.district),
      })),
    );
    setActiveTab("planner");
    setShareRequiresCode(false);
    setLoading(false);
  }

  async function openSharedMap(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sharedToken) return;
    setShareError("");
    setLoading(true);
    const response = await fetch(`/api/app?action=shared-project&token=${encodeURIComponent(sharedToken)}&code=${encodeURIComponent(shareCodeInput)}`);
    const data = await response.json();
    if (!response.ok) {
      setShareError(data.error ?? "Unable to open shared map");
      setLoading(false);
      return;
    }
    applySharedMapData(data);
  }

  async function copyProjectShare(protectedMode: boolean) {
    const project = projects.find((item) => item.id === currentProjectId);
    if (!project) return;
    setImportMessage("");
    const response = await fetch("/api/app?action=share-mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: currentProjectId, protected: protectedMode }),
    });
    const data = await response.json();
    if (!response.ok) {
      setImportMessage(data.error ?? "Unable to generate share link");
      window.setTimeout(() => setImportMessage(""), 2500);
      return;
    }
    const updatedProject = data.project as Project;
    setProjects((current) => current.map((item) => item.id === updatedProject.id ? { ...item, ...updatedProject } : item));
    const link = `${location.origin}/?share=${updatedProject.share_token}`;
    const shareText = protectedMode
      ? `Project map: ${link}\nSecret code: ${updatedProject.share_code ?? ""}`
      : `Project map: ${link}`;
    await navigator.clipboard.writeText(shareText);
    setSharePanelOpen(false);
    setImportMessage(protectedMode ? "Protected share link and secret code copied" : "Unprotected share link copied");
    window.setTimeout(() => setImportMessage(""), 2500);
  }

  const isSharedView = Boolean(sharedProject && !user);
  const isViewer = user?.role === "viewer";
  const isAllProjectsMap = Boolean(!planningScope && (user?.role === "admin" || isViewer) && currentProjectId === 0);
  const canManage = !isAllProjectsMap && (user?.role === "admin" || user?.role === "creator");
  const canEditInventoryAttributes=canManage||(centralScope&&user?.role==="admin");
  const canPlan = Boolean(user && ["admin", "creator", "planner"].includes(user.role));
  // Viewers get read-only access to every operational tab (scoped to their projects).
  const canView = canPlan || isViewer;
  const canSeeDashboard = canView;
  const planningContext = activeTab === "planner" && mapPurpose === "planning" && canPlan;
  const selectedPlanCosts: CostBreakdown = selected ? {
    rental: String(costs[selected.id]?.rental ?? selected.rentalPrice ?? ""),
    printing: String(costs[selected.id]?.printing ?? selected.printingPrice ?? ""),
    transport: String(costs[selected.id]?.transport ?? selected.transportPrice ?? ""),
    flighting: String(costs[selected.id]?.flighting ?? selected.flightingPrice ?? ""),
  } : { rental: "", printing: "", transport: "", flighting: "" };
  useEffect(() => {
    if (planningContext && window.matchMedia("(min-width: 1001px)").matches) setPlanOpen(true);
  }, [planningContext, currentProjectId]);

  function browsePlanInventory() {
    if (window.matchMedia("(max-width: 1200px)").matches) setPlanOpen(false);
    setSidebarOpen(true);
    setSelected(null);
  }
  const currentProject = projects.find((item) => item.id === currentProjectId);
  const canDeleteCurrentProject = Boolean(
    currentProject && (user?.role === "admin" || (user?.role === "creator" && Number(currentProject.created_by) === user.id)),
  );
  const fieldUsers = users.filter((account) => account.role === "field_user");
  const activeMissions = missions.filter((mission) => mission.status === "active");
  const inactiveMissions = missions.filter((mission) => mission.status !== "active");
  const missionAssignedUserCount = missions.reduce((sum, mission) => sum + parseJsonArray(mission.assigned_users).length, 0);
  const missionAssignedGroupCount = missions.reduce((sum, mission) => sum + parseJsonArray(mission.assigned_groups).length, 0);
  const selectedValidationAssignments = selected
    ? validationAssignments.filter((assignment) => Number(assignment.asset_id) === selected.id)
    : [];

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(max-width: 760px)");
    const applyMobileMapLayout = () => {
      if (media.matches) {
        setSidebarOpen(false);
      }
      window.setTimeout(() => mapRef.current?.invalidateSize(), 180);
    };
    applyMobileMapLayout();
    media.addEventListener("change", applyMobileMapLayout);
    return () => media.removeEventListener("change", applyMobileMapLayout);
  }, [isSharedView]);

  const {largeFormatFaces,digitalScreenFaces,fabricatedBannerFaces,filteredLampPosts,filteredTotalFaces}=useMemo(()=>{
    const totals={largeFormatFaces:0,digitalScreenFaces:0,fabricatedBannerFaces:0,filteredLampPosts:0,filteredTotalFaces:0};
    if(!mapTab||inventoryScope)return totals;
    for(const item of filtered){
      const faces=Number(item.faces)||0;totals.filteredTotalFaces+=faces;
      if(item.mediaType==="lamp-post")totals.filteredLampPosts+=Number(item.lampPosts)||faces||1;
      if(item.mediaType==="large-format")totals.largeFormatFaces+=faces;
      if(item.mediaType==="digital-screen")totals.digitalScreenFaces+=faces;
      if(item.mediaType==="fabricated-banner")totals.fabricatedBannerFaces+=faces;
    }
    return totals;
  },[filtered,mapTab,inventoryScope]);
  const {flightedSchedules,dueFlightSchedules,stagedSchedules}=useMemo(()=>{
    const schedules=showFlighting?flightSchedules:[];
    const flightedSchedules=schedules.filter(item=>item.flight_status==="flighted");
    return {flightedSchedules,dueFlightSchedules:flightedSchedules.filter(item=>item.end_at&&item.end_at<=Date.now()),
      stagedSchedules:schedules.filter(item=>item.stage&&item.stage!=="flighted"&&item.stage!=="removed")};
  },[flightSchedules,showFlighting]);
  const deferredFlightSearch=useDeferredValue(flightSearch);
  const deferredTrackerFilters=useDeferredValue(trackerFilters);
  const filteredFlightAssets = useMemo(() => {
    if(!showFlighting)return [];
    const term = deferredFlightSearch.trim().toLowerCase();
    return billboards.filter((asset) => {
      const deliveredStatus = trackerValue(asset, "deliveredToDestination", "PENDING").trim().toUpperCase();
      if (deliveredStatus !== "RECEIVED") return false;
      const schedule = flightByAssetId.get(asset.id);
      const status = schedule?.flight_status ?? "unflighted";
      const stage = schedule?.stage ?? "not-started";
      const isDue = status === "flighted" && Boolean(schedule?.end_at && schedule.end_at <= Date.now());
      const matchesStatus =
        flightStatusFilter === "all" ||
        flightStatusFilter === status ||
        flightStatusFilter === stage ||
        (flightStatusFilter === "due" && isDue);
      const matchesSearch =
        !term ||
        [
          asset.street,
          asset.district,
          asset.from,
          asset.to,
          asset.vendor,
          mediaTypeLabel(asset.mediaType),
          stage,
          status,
        ]
          .join(" ")
          .toLowerCase()
          .includes(term);
      const matchesColumnFilters =
        (!flightColumnFilters.billboard || [asset.street, asset.district, asset.vendor, asset.owner].join(" ").toLowerCase().includes(flightColumnFilters.billboard.toLowerCase())) &&
        (!flightColumnFilters.type || mediaTypeLabel(asset.mediaType).toLowerCase().includes(flightColumnFilters.type.toLowerCase())) &&
        (!flightColumnFilters.location || [asset.from, asset.to, asset.lat, asset.lng].join(" ").toLowerCase().includes(flightColumnFilters.location.toLowerCase())) &&
        (!flightColumnFilters.stage || stage.toLowerCase().includes(flightColumnFilters.stage.toLowerCase())) &&
        (!flightColumnFilters.status || status.toLowerCase().includes(flightColumnFilters.status.toLowerCase())) &&
        (!flightColumnFilters.endDate || shortDate(schedule?.end_at).toLowerCase().includes(flightColumnFilters.endDate.toLowerCase()));
      return matchesStatus && matchesSearch && matchesColumnFilters;
    });
  }, [billboards, flightByAssetId, deferredFlightSearch, flightStatusFilter, flightColumnFilters,showFlighting]);
  const readyForFlightAssets = useMemo(
    () => showFlighting?visibleAssets.filter((asset) => trackerValue(asset, "deliveredToDestination", "PENDING").trim().toUpperCase() === "RECEIVED"):[],
    [visibleAssets,showFlighting],
  );
  const trackerRows = useMemo(() => {
    if(!showTracker)return [];
    return billboards.map((asset) => {
      const schedule = flightByAssetId.get(asset.id);
      const total =
        Number(asset.rentalPrice || 0) +
        Number(asset.printingPrice || 0) +
        Number(asset.flightingPrice || 0) +
        Number(asset.transportPrice || 0);
      return {
        asset,
        schedule,
        total,
        vendor: asset.vendor || asset.owner || "UNKNOWN",
        flightStatus: schedule?.flight_status ?? "unflighted",
        expiryDate: schedule?.end_at,
        remaining: remainingDaysNumber(schedule?.end_at),
      };
    });
  }, [billboards, flightByAssetId,showTracker]);
  const trackerFilterOptions = useMemo(() => ({
    types: Array.from(new Set(trackerRows.map((row) => mediaTypeLabel(row.asset.mediaType)))).sort(),
    vendors: Array.from(new Set(trackerRows.map((row) => row.vendor))).sort(),
  }), [trackerRows]);
  const filteredTrackerRows = useMemo(() => {
    const trackerFilters=deferredTrackerFilters;
    const term = trackerFilters.search.trim().toLowerCase();
    const withinRange = (value: number | null, min: string, max: string) => {
      if (value === null || Number.isNaN(value)) return !min && !max;
      const minNumber = min === "" ? null : Number(min);
      const maxNumber = max === "" ? null : Number(max);
      return (minNumber === null || value >= minNumber) && (maxNumber === null || value <= maxNumber);
    };
    return trackerRows.filter((row) => {
      const asset = row.asset;
      const matchesSearch =
        !term ||
        [asset.street, asset.district, asset.from, asset.to, row.vendor]
          .join(" ")
          .toLowerCase()
          .includes(term);
      return (
        matchesSearch &&
        (trackerFilters.type === "All" || mediaTypeLabel(asset.mediaType) === trackerFilters.type) &&
        (trackerFilters.vendor === "All" || row.vendor === trackerFilters.vendor) &&
        (activeTab==="costs" || ((trackerFilters.artworkDelivery === "All" || trackerValue(asset, "artworkDelivery", "PENDING") === trackerFilters.artworkDelivery) &&
        (trackerFilters.artworkApproval === "All" || trackerValue(asset, "artworkApproval", "PENDING") === trackerFilters.artworkApproval) &&
        (trackerFilters.artworkToVendor === "All" || trackerValue(asset, "artworkToVendor", "PENDING") === trackerFilters.artworkToVendor) &&
        (trackerFilters.printingStatus === "All" || trackerValue(asset, "printingStatus", "NOT STARTED") === trackerFilters.printingStatus) &&
        (trackerFilters.deliveredToDestination === "All" || trackerValue(asset, "deliveredToDestination", "PENDING") === trackerFilters.deliveredToDestination) &&
        (trackerFilters.flightStatus === "All" || row.flightStatus === trackerFilters.flightStatus) &&
        withinRange(row.remaining, trackerFilters.remainingMin, trackerFilters.remainingMax))) &&
        (activeTab!=="costs" || (withinRange(Number(asset.rentalPrice || 0), trackerFilters.rentalMin, trackerFilters.rentalMax) &&
        withinRange(row.total, trackerFilters.totalMin, trackerFilters.totalMax)))
      );
    });
  }, [trackerRows, deferredTrackerFilters,activeTab]);
  const trackerSummary = useMemo(() => ({
    totalRows: filteredTrackerRows.length,
    flighted: filteredTrackerRows.filter((row) => row.flightStatus === "flighted").length,
    due: filteredTrackerRows.filter((row) => row.remaining !== null && row.remaining <= 0).length,
    totalCost: filteredTrackerRows.reduce((sum, row) => sum + row.total, 0),
  }), [filteredTrackerRows]);
  const mapResultPage=useWorkspacePage(filtered,JSON.stringify([currentProjectId,mapPurpose,query,district,availability,boardTypeFilter,facesFilter,mapFlightFilter,allProjectsProjectFilter]),50);
  const flightResultPage=useWorkspacePage(filteredFlightAssets,JSON.stringify([currentProjectId,deferredFlightSearch,flightStatusFilter,flightColumnFilters]),40);
  const orderedTrackerRows=useMemo(()=>{
    if(trackerSort==="inventory"||(activeTab!=="costs"&&trackerSort==="cost")||(activeTab==="costs"&&trackerSort==="expiry"))return filteredTrackerRows;
    return [...filteredTrackerRows].sort((a,b)=>trackerSort==="cost"?b.total-a.total||a.asset.id-b.asset.id:
      trackerSort==="expiry"?(a.expiryDate??Infinity)-(b.expiryDate??Infinity)||a.asset.id-b.asset.id:
      a.asset.street.localeCompare(b.asset.street,undefined,{numeric:true})||a.asset.id-b.asset.id);
  },[filteredTrackerRows,trackerSort,activeTab]);
  const trackerResultPage=useWorkspacePage(orderedTrackerRows,JSON.stringify([currentProjectId,activeTab,deferredTrackerFilters,trackerSort]),40);

  function toggleShortlist(id: number) {
    if (!shortlist.includes(id)) {
      const asset = billboards.find((item) => item.id === id);
      setCosts((current) => ({
        ...current,
        [id]: current[id] ?? {
          rental: String(asset?.rentalPrice ?? ""),
          printing: String(asset?.printingPrice ?? ""),
          transport: String(asset?.transportPrice ?? ""),
          flighting: String(asset?.flightingPrice ?? ""),
        },
      }));
    }
    setShortlist((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }

  function addAssetsToPlan(assets: Billboard[]) {
    if (!assets.length) return;
    setShortlist((current) => Array.from(new Set([...current, ...assets.map((item) => item.id)])));
    setCosts((current) => {
      const next = { ...current };
      assets.forEach((asset) => {
        next[asset.id] = next[asset.id] ?? {
          rental: String(asset.rentalPrice ?? ""),
          printing: String(asset.printingPrice ?? ""),
          transport: String(asset.transportPrice ?? ""),
          flighting: String(asset.flightingPrice ?? ""),
        };
      });
      return next;
    });
  }

  function removeFromPlan(id: number) {
    setShortlist((current) => current.filter((item) => item !== id));
    setCosts((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  function exportPlan() {
    if (shortlist.some(id => Object.values(costs[id] ?? {}).some(value => value !== "" && (!Number.isFinite(Number(value)) || Number(value) < 0)))) {
      setPlanSaveError(true);
      setPlanSaveMessage("Correct invalid prices before exporting.");
      return;
    }
    const rows = plannedAssets.map((item) => [
      item.id,
      item.street,
      item.district,
      item.from,
      item.to,
      `${item.width} x ${item.height} m`,
      item.faces,
      item.owner,
      costs[item.id]?.rental ?? "",
      costs[item.id]?.printing ?? "",
      costs[item.id]?.transport ?? "",
      costs[item.id]?.flighting ?? "",
      itemTotal(item.id),
      item.lat,
      item.lng,
      (["rental", "printing", "transport", "flighting"] as const).every(type => costs[item.id]?.[type] !== "" && costs[item.id]?.[type] != null) ? "Complete" : "Partial estimate",
      planName,
      planNote,
    ]);
    const header = [
      "ID", "Street", "Area", "From", "To", "Format", "Faces",
      "Owner", "Rental TZS", "Printing TZS", "Transport TZS",
      "Flighting TZS", "Entered total TZS", "Latitude", "Longitude", "Cost completeness", "Plan", "Plan notes",
    ];
    const csv = [header, ...rows]
      .map((row) =>
        row.map((value) => {
          const text = String(value);
          const safe = typeof value === "string" && /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
          return `"${safe.replaceAll('"', '""')}"`;
        }).join(","),
      )
      .join("\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    link.download = "spotlight-ooh-campaign-plan.csv";
    link.click();
    URL.revokeObjectURL(link.href);
  }

  async function searchAddress(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const term = addressQuery.trim();
    if (!term || !mapRef.current) return;
    try {
      const response = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(term)}&limit=1&accept-language=en`,
        { headers: { Accept: "application/json" } },
      );
      if (!response.ok) {
        setImportMessage("Address search failed");
        return;
      }
      const results = await response.json() as Array<{ lat: string; lon: string; display_name: string }>;
      if (!results?.length) {
        setImportMessage("Address not found");
        return;
      }
      const { lat, lon, display_name: displayName } = results[0];
      mapRef.current.flyTo([Number(lat), Number(lon)], 16, { duration: 1.5 });
      setImportMessage(`Found: ${displayName}`);
      window.setTimeout(() => setImportMessage(""), 3500);
    } catch (error) {
      console.error("Address search error", error);
      setImportMessage("Address search failed");
    }
  }

  async function deleteBillboard(id: number) {
    if (planningScope) return;
    if (!confirm("Delete this billboard?")) return;
    try {
      const response = await fetch("/api/app?action=delete-inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, projectId: currentProjectId }),
      });
      if (!response.ok) throw new Error("Delete failed");
      setBillboards((current) => current.filter((item) => item.id !== id));
      if (selected?.id === id) setSelected(null);
      removeFromPlan(id);
      setImportMessage("Billboard deleted");
      window.setTimeout(() => setImportMessage(""), 2000);
    } catch (error) {
      console.error(error);
      setImportMessage("Failed to delete billboard");
      window.setTimeout(() => setImportMessage(""), 2000);
    }
  }

  async function clearProjectBillboards() {
    const project = projects.find((item) => item.id === currentProjectId);
    const name = project?.name ?? "this project";
    if (!confirm(`Clear all billboards from ${name}? This keeps the project, users, missions, and plans.`)) return;
    try {
      const response = await fetch("/api/app?action=clear-inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: currentProjectId }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Clear failed");
      setBillboards([]);
      setSelected(null);
      setShortlist([]);
      setCosts({});
      setImportMessage(`${result.deleted ?? 0} billboards cleared from ${name}`);
      window.setTimeout(() => setImportMessage(""), 3000);
    } catch (error) {
      console.error(error);
      setImportMessage("Failed to clear project billboards");
      window.setTimeout(() => setImportMessage(""), 2500);
    }
  }

  async function deleteProject() {
    const project = projects.find((item) => item.id === currentProjectId);
    if (!project) return;
    const canDelete = user?.role === "admin" || (user?.role === "creator" && Number(project.created_by) === user.id);
    if (!canDelete) {
      setImportMessage("Only admins or the project creator can delete this project");
      window.setTimeout(() => setImportMessage(""), 3000);
      return;
    }
    setProjectToDelete({id:project.id,name:project.name});
  }

  async function confirmDeleteProject(projectId:number) {
    const project=projects.find(item=>item.id===projectId);
    if(!project)throw Error("Project no longer exists. Close this dialog and refresh.");
    try {
      const response = await fetch("/api/app?action=delete-project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Delete failed");
      const nextProjects = projects.filter(item=>item.id!==projectId);
      setProjects(nextProjects);
      const nextProjectId = nextProjects[0]?.id ?? 0;
      setCurrentProjectId(nextProjectId);
      setBillboards([]);
      setSelected(null);
      setShortlist([]);
      setCosts({});
      setPlans([]);
      setFlightSchedules([]);
      setProjectContacts([]);
      setImportMessage(`${result.deletedProject ?? project.name} deleted`);
      if (!nextProjectId && canManage) setProjectOpen(true);
      window.setTimeout(() => setImportMessage(""), 3000);
    } catch (error) {
      throw error;
    }
  }

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (signingIn) return;
    const form = new FormData(event.currentTarget);
    setSigningIn(true);
    setLoginError("");
    try {
    const response = await fetch("/api/app?action=login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: form.get("email"),
        password: form.get("password"),
      }),
    });
    const data = await response.json();
    if (!response.ok) {
      setLoginError(data.error ?? "Unable to sign in");
      return;
    }
    setUser(data.user);
    setLoginError("");
    } catch {
      setLoginError("Unable to connect. Check your connection and try again.");
    } finally {
      setSigningIn(false);
    }
  }

  async function logout() {
    await fetch("/api/app?action=logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    loadedProjectRef.current=null;
    setBillboards([]);
    setProjects([]);
    setProjectsLoaded(false);
    setUsers([]);
    setUser(null);
  }

  async function loadAccountOverview() {
    const response = await fetch("/api/app?action=account-overview");
    if (response.ok) setAccount(await response.json());
  }

  async function signOutOthers() {
    if (!window.confirm("Sign out of all your other sessions? You will stay signed in here.")) return;
    const response = await fetch("/api/app?action=logout-others", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    if (response.ok) { loadAccountOverview(); window.alert("Your other sessions have been signed out."); }
  }

  async function saveProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const response = await fetch("/api/app?action=profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: values.name, email: values.email }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { window.alert(data.error ?? "Unable to update your profile"); return; }
    setUser((current) => current && { ...current, name: values.name, email: values.email.trim().toLowerCase() });
    setProfileOpen(false);
  }

  async function changeOwnPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
    if (values.newPassword !== values.confirmPassword) { window.alert("The new password and its confirmation do not match."); return; }
    const response = await fetch("/api/app?action=change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: values.currentPassword, newPassword: values.newPassword }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { window.alert(data.error ?? "Unable to change your password"); return; }
    form.reset();
    setPasswordOpen(false);
    window.alert("Your password has been changed.");
  }

  async function savePlan() {
    if (planSaving) return;
    if (!planName.trim()) {
      setPlanSaveError(true);
      setPlanSaveMessage("Give this plan a name before saving.");
      return;
    }
    if(planTarget==="new"&&(!planProjectDates.starts_on||!planProjectDates.ends_on||planProjectDates.starts_on>planProjectDates.ends_on)){
      setPlanSaveError(true);setPlanSaveMessage("Enter a valid start and end date for the new project.");return;
    }
    if (!shortlist.length || (!planTarget || (planTarget === "new" && !planProjectName.trim()))) {
      setPlanSaveError(true);
      setPlanSaveMessage(!shortlist.length ? "Select billboards for this plan first." : "Choose a destination project or enter a new project name.");
      return;
    }
    if (shortlist.some(id => Object.values(costs[id] ?? {}).some(value => value !== "" && (!Number.isFinite(Number(value)) || Number(value) < 0)))) {
      setPlanSaveError(true);
      setPlanSaveMessage("Prices must be zero or a positive number.");
      return;
    }
    setPlanSaving(true);
    setPlanSaveMessage("");
    setPlanSaveError(false);
    let confirmedSaved = false;
    try {
    const response = await fetch("/api/app?action=planner-save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: currentPlanId,
        projectId: planTarget === "new" ? undefined : Number(planTarget),
        newProjectName: planTarget === "new" ? planProjectName.trim() : undefined,
        ...(planTarget==="new"?planProjectDates:{}),
        name: planName,
        data: { shortlist, costs: Object.fromEntries(shortlist.map(id => [id, costs[id] ?? { rental: "", printing: "", transport: "", flighting: "" }])) ,decision},
        note: planNote,
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not save this plan. Try again.");
    confirmedSaved = true;
    if (!currentPlanId && result.id) setCurrentPlanId(result.id);
    setPlanTarget(String(result.projectId));
    setPlanProjectName("");
    setPlanProjectDates({starts_on:"",ends_on:""});
    const refreshResponse = await fetch("/api/app?action=planner-workspace&compact=1");
    if (!refreshResponse.ok) {
      setPlanSaveMessage("Plan saved. Reopen the project to refresh the saved-plan list.");
      return;
    }
    const refreshed = await refreshResponse.json();
    setPlans(refreshed.plans ?? []);
    setPlanningInventory((refreshed.inventory ?? []).map((item: Billboard) => ({...item,district:renameDistrict(item.district)})));
    const projectResponse = await fetch("/api/app?action=projects");
    if (projectResponse.ok) setProjects((await projectResponse.json()).projects ?? []);
    setPlanSaveMessage("Plan saved. Selected billboards are linked to the destination project; their original projects are unchanged.");
    } catch (error) {
      if (confirmedSaved) {
        setPlanSaveMessage("Plan saved. Reopen the project to refresh the saved-plan list.");
        return;
      }
      setPlanSaveError(true);
      setPlanSaveMessage(error instanceof Error ? error.message : "Could not save this plan. Try again.");
    } finally {
      setPlanSaving(false);
    }
  }

  function newPlan() {
    if (shortlist.length && !window.confirm("Start a new plan? Save any changes you want to keep first.")) return;
    setPlanSaveMessage("");
    setPlanLoadWarning("");
    setCurrentPlanId(null);
    setPlanTarget(""); setPlanProjectName("");
    setPlanName(`Campaign Plan ${plans.length + 1}`);
    setShortlist([]);
    setCosts({});
    setPlanNote("");
    setDecision(defaultDecision());
    setPlanOpen(true);
  }

  function loadPlan(plan: CampaignPlan) {
    setCompareOpen(false);
    setPlanSaveMessage("");
    setCurrentPlanId(plan.id);
    setPlanTarget(String(plan.project_id ?? "")); setPlanProjectName("");
    setPlanName(plan.name);
    setShortlist(plan.data.shortlist ?? []);
    setCosts(plan.data.costs ?? {});
    setPlanNote(plan.note ?? "");
    try { setDecision(decisionSettings(plan.data.decision)); } catch { setDecision(defaultDecision()); }
    setPlanOpen(true);
    const unavailable = (plan.data.shortlist ?? []).filter(id => !planningInventory.some(item => item.id === id)).length;
    setPlanLoadWarning(plan.data.unresolvedCount || unavailable
      ? `${(plan.data.unresolvedCount ?? 0) + unavailable} saved placements are missing or cannot be matched safely. The stored plan is unchanged. Review these before replacing it.`
      : "");
  }

  async function createProject(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(projectCreateState.busy)return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const {inventoryFile,...details}=values;
    setProjectCreateState({busy:true,error:""});
    try{
    const response = await fetch("/api/app?action=projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(details),
    });
      const data=await response.json();
      if(!response.ok)throw Error(data.error||"The project could not be created.");
      if(inventoryFile instanceof File&&inventoryFile.size>0)pendingProjectImport.current={projectId:data.project.id,file:inventoryFile};
      setProjects(previous=>[...previous,data.project]);
      setCurrentProjectId(data.project.id);
      setProjectOpen(false);
      if(pendingProjectImport.current){setActiveTab("planner");setMapPurpose("inventory");setInventoryView("split");setPlanOpen(false);}
      setProjectCreateState({busy:false,error:""});
    }catch(e:any){setProjectCreateState({busy:false,error:e.message});}
  }

  async function assignSelectedToProject(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!currentProjectId || !shortlist.length) return;
    const values=new FormData(event.currentTarget);
    setAssignProjectSaving(true);
    setImportMessage("");
    try {
      let targetProjectId = Number(assignTargetProjectId) || 0;
      const newProjectName = assignNewProjectName.trim();
      if (newProjectName) {
        const createResponse = await fetch("/api/app?action=projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: newProjectName, projectType: "Outdoor media",starts_on:values.get("starts_on"),ends_on:values.get("ends_on") }),
        });
        const created = await createResponse.json();
        if (!createResponse.ok) throw new Error(created.error ?? "Failed to create project");
        targetProjectId = Number(created.project?.id) || 0;
      }
      if (!targetProjectId) throw new Error("Choose a target project or enter a new project name");
      const response = await fetch("/api/app?action=assign-billboards-to-project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceProjectId: currentProjectId,
          targetProjectId,
          assetIds: shortlist,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Failed to assign billboards");
      const refreshed = await fetch("/api/app?action=projects").then((value) => value.json());
      setProjects(refreshed.projects ?? []);
      setAssignProjectOpen(false);
      setAssignTargetProjectId("");
      setAssignNewProjectName("");
      setShortlist([]);
      setShowSelectedOnly(false);
      setImportMessage(`${result.assigned ?? shortlist.length} billboard(s) assigned to ${result.project?.name ?? "target project"}`);
      window.setTimeout(() => setImportMessage(""), 3000);
    } catch (error) {
      console.error(error);
      setImportMessage(error instanceof Error ? error.message : "Failed to assign billboards");
      window.setTimeout(() => setImportMessage(""), 3000);
    } finally {
      setAssignProjectSaving(false);
    }
  }

  async function importInventory(file: File) {
    const text = await file.text();
    if (file.name.toLowerCase().endsWith(".kml")) {
      const items=parseCompleteInventory(text);
      if(items.length)setImportReview(items);else setImportMessage("This KML has no billboards to review.");
    } else {
      const parsedRows = parseCsvRows(text);
      const headers = parsedRows.shift() ?? [];
      const rows = parsedRows;
      setCsvMap(mapCsvHeaders(headers));
      setCsvImport({ headers, rows });
      return;
    }
  }

  async function commitMappedCsv() {
    if (!csvImport) return;
    const indexOf = (field: string) => csvImport.headers.indexOf(csvMap[field]);
    const value = (row: string[], field: string) => {
      const index = indexOf(field);
      return index >= 0 ? row[index] ?? "" : "";
    };
    const items: Billboard[] = csvImport.rows.map((row, index) => {
      const dimensions = parseDimensions(value(row, "dimensions"));
      const sourceAttributes = csvImport.headers.reduce((acc, header, headerIndex) => {
        acc[header] = row[headerIndex] ?? "";
        return acc;
      }, {} as Record<string, string>);
      const sourceValue = (preferredHeaders: string[]) => {
        const preferred = preferredHeaders.map(normalizeHeader);
        const index = csvImport.headers.findIndex((header) => {
          const normalized = normalizeHeader(header);
          return preferred.some((name) => normalized === name || normalized.includes(name));
        });
        return index >= 0 ? String(row[index] ?? "").trim() : "";
      };
      const firstMeaningfulValue =
        row.find((cell, cellIndex) => {
          const text = String(cell ?? "").trim();
          const header = normalizeHeader(csvImport.headers[cellIndex] ?? "");
          return Boolean(text) && !["latitude", "longitude", "lat", "lng", "lon", "photo url", "image url"].some((name) => header.includes(name));
        })?.trim() ?? "";
      const mediaType = normalizeMediaType(value(row, "mediaType"));
      const rawPhotoUrl = value(row, "photoUrl").trim();
      const normalizedPhotoUrl = normalizeImageUrl(rawPhotoUrl);
      const ownerName =
        value(row, "owner").trim() ||
        sourceValue(["owner", "vendor", "supplier", "company", "agency"]) ||
        "Unknown";
      const routeName = [value(row, "from"), value(row, "to")]
        .map((item) => item.trim())
        .filter(Boolean)
        .join(" → ");
      const streetName =
        value(row, "street").trim() ||
        sourceValue(["street name", "road name", "route", "billboard name", "site name", "name", "site", "location", "street", "address", "road", "jina la eneo", "mtaa"]) ||
        routeName ||
        sourceValue(["vendor", "owner", "supplier", "company", "agency"]) ||
        (ownerName !== "Unknown" ? ownerName : "") ||
        firstMeaningfulValue ||
        `${mediaTypeLabel(mediaType)} ${index + 1}`;
      const districtName =
        value(row, "district").trim() ||
        sourceValue(["area", "district", "region", "ward", "location"]) ||
        "Unspecified area";
      const imported: Billboard = {
      id: Date.now() + index,
      district: renameDistrict(districtName),
      street: streetName,
      owner: ownerName,
      priority: value(row,"priority").trim(),
      registrationNumber: value(row,"registrationNumber").trim(),
      mediaGroup: value(row,"mediaGroup").trim(),
      installations: value(row,"installations").trim()===""?null:Number(value(row,"installations")),
      from: "—",
      to: "—",
      brackets: "—",
      height: parseCsvDimensionMeters(value(row, "height")) || dimensions.height,
      width: parseCsvDimensionMeters(value(row, "width")) || dimensions.width,
      occupied: false,
      advert: "No advert recorded",
      faces: parseNumber(value(row, "faces")) || 1,
      arrangement: "Not recorded",
      lampPosts: 0,
      lat: value(row,"latitude").trim() ? Number(value(row,"latitude").replace(',','.')) : NaN,
      lng: value(row,"longitude").trim() ? Number(value(row,"longitude").replace(',','.')) : NaN,
      mediaType,
      status: normalizeUploadStatus(value(row, "status")),
      photoUrl: normalizedPhotoUrl,
      photoOriginalUrl: rawPhotoUrl && normalizedPhotoUrl !== rawPhotoUrl ? originalImageUrl(rawPhotoUrl) : undefined,
      sourceAttributes,
      rentalPrice: parseNumber(value(row, "rental")),
      printingPrice: parseNumber(value(row, "printing")),
      transportPrice: parseNumber(value(row, "transport")),
      flightingPrice: parseNumber(value(row, "flighting")),
      projectId: currentProjectId,
      };
      return {
        ...imported,
        from: value(row, "from") || imported.from,
        to: value(row, "to") || imported.to,
      };
    });
    setImportReview(items);
  }

  async function finishReviewedImport(items: Billboard[]) {
    const response = await fetch("/api/app?action=inventory", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items, projectId: currentProjectId, importMode:true }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Import failed');
    setProjectLoadRevision(v=>v+1);
    setImportMessage(`${result.created} new · ${result.linked} linked from the register · ${result.already} already linked${result.occupied?` · ${result.occupied} active on another project`:''}`);
    setCsvImport(null);
    setImportReview(null);
  }

  function downloadCsvTemplate() {
    const rows = [
      ["Billboard Name", "Area", "From", "To", "Latitude", "Longitude", "TYPE", "Status", "Dimensions", "Width", "Height", "Faces", "Owner", "Photo URL", "Rental Price", "Printing Price", "Transport Price", "Flighting Price", "Remarks"],
      ["Example - Morocco Junction", "Kinondoni", "Morocco", "Mwenge", "-6.781234", "39.223456", "Large format", "Selected", "12x4", "12", "4", "2", "Vendor name", "https://example.com/photo.jpg", "1500000", "250000", "100000", "80000", "Optional note"],
      ["Example - Ali Hassan Mwinyi Lamp Post", "Ilala", "Kariakoo", "Posta", "-6.812345", "39.278901", "Lamp post", "Not selected", "1x1", "1", "1", "1", "Vendor name", "", "300000", "70000", "50000", "40000", ""],
      ["Example - Digital Screen", "Masaki", "Oysterbay", "Slipway", "-6.746012", "39.279988", "Digital screen", "Selected", "6x3", "6", "3", "1", "Vendor name", "https://example.com/screen.jpg", "2200000", "0", "150000", "120000", ""],
      ["Example - Fabricated Banner", "Zanzibar", "Airport", "Kariakoo", "-6.165400", "39.202200", "Fabricated banner", "Not selected", "8x4", "8", "4", "1", "Vendor name", "", "900000", "180000", "100000", "60000", ""],
    ];
    rows[0][12]="Vendor";
    rows[0].push("Registration Number","Priority","Installations","Media Group");
    rows.slice(1).forEach((row,index)=>row.push("",["A","B","C","B"][index],"1",index===2?"Digital":"Static"));
    const csv = rows.map((row) => row.map(csvEscape).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "billboard-import-template.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  useEffect(()=>{if(activeTab==="settings"&&settingsSection==="users"&&user?.role==="admin")void loadUsers();},[activeTab,settingsSection,user?.id]);

  async function loadUsers() {
    const response = await fetch("/api/app?action=users");
    if (response.ok) setUsers((await response.json()).users);
  }

  async function ensureUsersLoaded() {
    if (users.length) return users;
    const response = await fetch("/api/app?action=users");
    if (!response.ok) return [];
    const data = await response.json();
    setUsers(data.users ?? []);
    return data.users ?? [];
  }

  async function assignSelectedForValidation() {
    if (!selected || !validationAssigneeId) {
      setImportMessage("Select a field user for validation");
      window.setTimeout(() => setImportMessage(""), 2500);
      return;
    }
    setValidationSaving(true);
    try {
      const response = await fetch("/api/app?action=assign-validations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: currentProjectId, assetIds: [selected.id], userIds: [Number(validationAssigneeId)] }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Assignment failed");
      const refreshed = await fetch(`/api/app?action=validation-assignments&projectId=${currentProjectId}`).then((value) => value.json());
      setValidationAssignments(refreshed.assignments ?? []);
      setImportMessage("Billboard assigned for validation");
      window.setTimeout(() => setImportMessage(""), 2500);
    } catch (error) {
      setImportMessage(error instanceof Error ? error.message : "Unable to assign validation");
      window.setTimeout(() => setImportMessage(""), 3000);
    } finally {
      setValidationSaving(false);
    }
  }

  async function approveValidationAssignment(assignment: ValidationAssignment) {
    const remark = (validationApprovalDrafts[assignment.id] ?? "").trim();
    if (!remark) {
      setImportMessage("Write approval remark before marking okay");
      window.setTimeout(() => setImportMessage(""), 2500);
      return;
    }
    setValidationApprovalSaving((current) => ({ ...current, [assignment.id]: true }));
    try {
      const response = await fetch("/api/app?action=approve-validation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignmentId: assignment.id, remark }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Approval failed");
      const refreshed = await fetch(`/api/app?action=validation-assignments&projectId=${currentProjectId}`).then((value) => value.json());
      setValidationAssignments(refreshed.assignments ?? []);
      setBillboards((current) => current.map((item) => item.id === Number(assignment.asset_id)
        ? { ...item, validationStatus: "ok", validatedAt: Date.now() }
        : item));
      setValidationApprovalDrafts((current) => ({ ...current, [assignment.id]: "" }));
      setImportMessage("Validation marked as okay");
      window.setTimeout(() => setImportMessage(""), 2500);
    } catch (error) {
      setImportMessage(error instanceof Error ? error.message : "Unable to approve validation");
      window.setTimeout(() => setImportMessage(""), 3000);
    } finally {
      setValidationApprovalSaving((current) => ({ ...current, [assignment.id]: false }));
    }
  }

  async function addUser(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const response = await fetch("/api/app?action=users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    if (response.ok) {
      event.currentTarget.reset();
      setAddUserOpen(false);
      loadUsers();
    }
  }

  async function saveUser(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingUserId) return;
    const formData = new FormData(event.currentTarget);
    const values = Object.fromEntries(formData);
    const projectIds = formData.getAll("projectIds").map(Number).filter(Boolean);
    const response = await fetch("/api/app?action=update-user", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...values, id: editingUserId, projectIds }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      window.alert(data.error ?? "Unable to update user");
      return;
    }
    if (editingUserId === user?.id) setUser((current) => current && { ...current, name: String(values.name), email: String(values.email).toLowerCase() });
    setEditingUserId(null);
    loadUsers();
  }

  async function removeUser(id: number) {
    const account = users.find((item) => item.id === id);
    if (!window.confirm(`Remove ${account?.name ?? "this user"}? Their sessions and group/project assignments will also be removed.`)) return;
    const response = await fetch(`/api/app?id=${id}`, { method: "DELETE" });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      window.alert(data.error ?? "Unable to remove user");
      return;
    }
    setUsers((current) => current.filter((item) => item.id !== id));
    setUserGroups((current) => current.map((group) => ({ ...group, members: group.members?.filter((member: any) => member.id !== id) ?? [] })));
  }

  function resetFilters() {
    setSummaryAssetIds(null);setSummaryFilterLabel("");
    setExcludeFabricated(false);
    setCentralProject("all");
    setInventoryGeo(emptyGeoFilters());setInventoryVendor("");setInventoryPriority("");setShowSelectedOnly(false);
    setQuery("");
    setDistrict("All areas");
    setAvailability("All status");
    setBoardTypeFilter("All types");
    setFacesFilter("All faces");
    setMapFlightFilter("All flight status");
    setAllProjectsProjectFilter("All projects");
  }

  function openCentralAssignment(){
    if(!centralScope||user?.role!=="admin")return;
    setSelected(null);
    setCentralAssignmentBoards(centralAllBoards.filter(item=>projectShortlist.includes(item.id)));
  }
  function openProjectRemoval(){
    if(!inventoryScope||user?.role!=="admin")return;
    setSelected(null);
    setProjectRemovalBoards((centralScope?centralAllBoards:billboards).filter(item=>projectShortlist.includes(item.id)));
  }

  const activeFilters = [
    ...(summaryAssetIds!==null?[{label:`Summary: ${summaryFilterLabel}`,clear:()=>{setSummaryAssetIds(null);setSummaryFilterLabel("");}}]:[]),
    ...(query ? [{ label: `Search: ${query}`, clear: () => setQuery("") }] : []),
    ...(district !== "All areas" ? [{ label: district, clear: () => setDistrict("All areas") }] : []),
    ...(availability !== "All status" ? [{ label: statusLabel(availability), clear: () => setAvailability("All status") }] : []),
    ...(boardTypeFilter !== "All types" ? [{ label: mediaTypeLabel(boardTypeFilter as BoardType), clear: () => setBoardTypeFilter("All types") }] : []),
    ...(facesFilter !== "All faces" ? [{ label: facesFilter, clear: () => setFacesFilter("All faces") }] : []),
    ...(mapFlightFilter !== "All flight status" ? [{ label: `Flight: ${mapFlightFilter}`, clear: () => setMapFlightFilter("All flight status") }] : []),
    ...(isAllProjectsMap && allProjectsProjectFilter !== "All projects" ? [{ label: allProjectsProjectFilter, clear: () => setAllProjectsProjectFilter("All projects") }] : []),
  ];

  if (!authReady) {
    return <main className="auth-screen"><div className="auth-loading">Loading inventory…</div></main>;
  }

  if (sharedToken && !sharedProject) {
    return (
      <main className="auth-screen">
        {shareChecking && !shareRequiresCode ? (
          <div className="login-card share-access-card">
            <span className="brand-mark brand-mark--logo"><img decoding="async" loading="lazy" src="/favicon.svg" alt="Billboard 360" /></span>
            <span className="eyebrow">Shared map</span>
            <h1>Opening map</h1>
            <p>Checking the project sharing settings.</p>
            {shareError && <div className="login-error">{shareError}</div>}
          </div>
        ) : (
        <form className="login-card share-access-card" onSubmit={openSharedMap}>
          <span className="brand-mark brand-mark--logo"><img decoding="async" loading="lazy" src="/favicon.svg" alt="Billboard 360" /></span>
          <span className="eyebrow">Shared map</span>
          <h1>Billboard 360</h1>
          <p>Enter the secret code supplied with this project map link.</p>
          <label>
            <span>Secret code</span>
            <input
              value={shareCodeInput}
              onChange={(event) => setShareCodeInput(event.target.value.toUpperCase())}
              placeholder="ABC123"
              required
              autoComplete="off"
            />
          </label>
          {shareError && <div className="login-error">{shareError}</div>}
          <button className="primary-button" type="submit">
            <LockKeyhole size={16} /> Open map
          </button>
        </form>
        )}
      </main>
    );
  }

  if (!user && !sharedProject) {
    return (
      <main className="auth-screen auth-entry">
        <FieldMapArt/>
        <form className="login-card" onSubmit={login}>
          <span className="brand-mark brand-mark--logo"><img decoding="async" loading="lazy" src="/favicon.svg" alt="Spotlight OOH" /></span>
          <h1>Sign in to Spotlight OOH</h1>
          <p>Manage outdoor media inventory and campaigns.</p>
          <label><span>Email</span><input name="email" type="email" required autoComplete="username" /></label>
          <label><span>Password</span><input name="password" type="password" required autoComplete="current-password" /></label>
          {loginError && <div className="login-error" role="alert">{loginError}</div>}
          <button className="primary-button" type="submit" disabled={signingIn} aria-busy={signingIn}>{signingIn ? "Signing in…" : "Sign in"}</button>
        </form>
      </main>
    );
  }

  if(user?.role==="field_user"){
    return <main className="fv-field-page"><header><div><h1>Spotlight field workspace</h1><p>{user.name}</p></div>
     <button className="text-button" onClick={logout}>Sign out</button></header>
     <Deferred label="Loading assigned face checks…"><FaceVerificationWork key={user.id}/></Deferred>
    </main>;
  }

  const workspaceDestination=(id:typeof activeTab,label:string,hint:string,icon:WorkspaceItem["icon"],singleProject=false):WorkspaceItem=>({
    id,label,hint,icon,active:activeTab===id,
    open:()=>{if(singleProject&&!currentProjectId&&projects[0])setCurrentProjectId(projects[0].id);setActiveTab(id);},
  });
  const mapDestination:WorkspaceItem={id:"planner",label:canPlan?"Planner":"Map",hint:"Explore locations and build media plans",icon:MapPin,
    active:mapTab&&!isAllProjectsMap&&(mapPurpose==="planning"||isSharedView),
    open:()=>{if(isAllProjectsMap&&projects[0])setCurrentProjectId(projects[0].id);setMapPurpose("planning");setActiveTab("planner");},
  };
  const workspaceGroups:WorkspaceGroup[]=isSharedView?[{label:"Shared project",items:[mapDestination,workspaceDestination("library","Image Library","Browse project evidence",ImageIcon)]}]:[
    {label:"Overview",items:[
      ...(canSeeDashboard?[workspaceDestination("dashboard","Dashboard","Review portfolio counts and project delivery",LayoutDashboard)]:[]),
      ...(canView?[workspaceDestination("inventory-summary","Inventory Summary","Review the asset and face counts for a project",ChartNoAxesCombined,true)]:[]),
    ]},
    {label:"Media planning",items:[
      ...(["admin","creator","viewer"].includes(user?.role||"")?[{id:"inventory",label:"Inventory",hint:"Find, filter and manage billboard records",icon:ClipboardList,active:mapTab&&mapPurpose==="inventory"&&!isAllProjectsMap,
        open:()=>{if(isAllProjectsMap&&projects[0])setCurrentProjectId(projects[0].id);setMapPurpose("inventory");setPlanOpen(false);setSelected(null);setActiveTab("planner");}}]:[]),
      mapDestination,
      ...(user?.role==="admin"||isViewer?[{id:"all-projects",label:"All Projects Map",hint:"Explore billboard locations across projects",icon:Layers3,active:mapTab&&isAllProjectsMap,
        open:()=>{setMapPurpose("inventory");setInventoryView("split");setInventoryMapShare(65);setPlanOpen(false);setCurrentProjectId(0);setActiveTab("planner");}}]:[]),
    ]},
    {label:"Campaign delivery",items:[
      ...(canPlan?[workspaceDestination("flighting","Flighting","Manage billboard schedules and expiry reminders",CalendarDays,true),workspaceDestination("tracker","Execution","Track artwork, production and delivery",Workflow,true)]:[]),
      ...(canView?[workspaceDestination("operations","Operations","Review bookings, notifications and activity",ClipboardList),workspaceDestination("costs","Costs","Compare rental, print, transport and flighting rates",ReceiptText,true)]:[]),
      ...(canManage?[workspaceDestination("field","Field Management","Organize field teams, missions and validation",Users,true)]:[]),
    ]},
    {label:"Evidence & reporting",items:[
      workspaceDestination("library","Image Library","Find billboard photos and lamp-post route evidence",ImageIcon),
      ...(canPlan?[workspaceDestination("reports","Reports","Assemble and export visibility reports",FileDown,true)]:[]),
    ]},
    ...(user?.role==="admin"?[{label:"Administration",items:[workspaceDestination("settings","Settings","Manage access and inventory dictionaries",Settings2)]}]:[]),
  ];
  const currentWorkspace=workspaceGroups.flatMap(group=>group.items).find(item=>item.active);

  return (
    <main className={isSharedView ? "app-shell app-shell--shared-view" : "app-shell app-shell--studio"}>
      <a className="studio-skip" href="#studio-workspace">Skip to workspace</a>
      {user&&user.role!=='admin'&&projectsLoaded&&projects.length===0&&!noProjectsDismissed&&(
        <>
          <button className="plan-backdrop" onClick={() => setNoProjectsDismissed(true)} aria-label="Dismiss" />
          <div className="notice-card" role="dialog" aria-modal="true" aria-label="No projects assigned">
            <span className="eyebrow">Account</span>
            <h2>No projects yet</h2>
            <p>No projects have been assigned to your account yet. Please contact an administrator.</p>
            <button className="primary-button" onClick={() => setNoProjectsDismissed(true)}>Got it</button>
          </div>
        </>
      )}
      {projectLoadError&&activeTab!=='dashboard'&&<div className="ops-error studio-load-error" role="alert">{projectLoadError} <button className="text-button" onClick={()=>setProjectLoadRevision(value=>value+1)}>Retry loading</button></div>}
      <header className="topbar">
        {user ? <div className="studio-context"><strong>{currentWorkspace?.label||"Workspace"}</strong><span>{currentProject?.name||"All projects"}</span></div> : <div className="brand">
          <span className="brand-mark brand-mark--logo"><img decoding="async" loading="lazy" src="/favicon.svg" alt="" /></span>
          <span>
            <strong>Spotlight OOH</strong>
            <small>Inventory management</small>
          </span>
        </div>}
        <div className="topbar-actions">
          {user ? <label className="project-select">
            <span>Project</span>
            <SearchSelect aria-label="Active project" value={currentProjectId} onChange={(event) => setCurrentProjectId(Number(event.target.value))}>
              {(user.role==="admin"||activeTab==="dashboard")&&<option value={0}>{activeTab==="dashboard"?"All projects":"All projects map"}</option>}
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </SearchSelect>
          </label> : (
            <div className="project-view-label">
              <span>Project</span>
              <strong>{sharedProject?.name}</strong>
            </div>
          )}
          {user&&mapTab&&inventoryScope&&!centralScope&&<label className="project-select header-board-type"><span>Board type</span><SearchSelect aria-label="Header board type" value={boardTypeFilter} onChange={event=>{setBoardTypeFilter(event.target.value);setSelected(null);}}><option value="All types">All types</option>{dictionaries.mediaType.map(([value,title])=><option key={value} value={value}>{title}</option>)}</SearchSelect></label>}
          {canManage && (
            <WorkspaceActions>
              <span className="action-section-label">Project</span>
              <button className="text-button" onClick={() => { setActiveTab("planner"); setProjectOpen(true); }}><Plus size={15} /> Create project</button>
              {canDeleteCurrentProject && (
                <button className="text-button clear-project-button" onClick={deleteProject}>
                  <Trash2 size={15} /> Delete project
                </button>
              )}
              <span className="action-section-label">Inventory</span>
              <button className="text-button" onClick={() => { setActiveTab("planner"); resetAssetDraft(); setPlacingAsset(true); }}>
                <Plus size={15} /> Add billboard
              </button>
              {shortlist.length > 0 && (
                <button className="text-button" onClick={() => setAssignProjectOpen(true)}>
                  <Plus size={15} /> Assign selected
                </button>
              )}
              {user?.role === "admin" && <>
                <label className="text-button import-button"><FileUp size={16} /> Import billboards
                  <input type="file" accept=".csv,.kml" onChange={(event) => { if (event.target.files?.[0]) { setActiveTab("planner"); importInventory(event.target.files[0]); } }} />
                </label>
                <button className="text-button" onClick={downloadCsvTemplate}><Download size={16} /> Download CSV template</button>
                <span className="action-section-label">Administration</span>
                <button className="text-button" onClick={() => { setSettingsSection("users"); setActiveTab("settings"); }}><UserCog size={16} /> Manage users</button>
                <button className="text-button clear-project-button" onClick={clearProjectBillboards}><Trash2 size={16} /> Clear project inventory</button>
              </>}
            </WorkspaceActions>
          )}
          {user && (
            <button
              className="text-button"
              onClick={() => setSharePanelOpen(true)}
            >
              Share link
            </button>
          )}
          {canPlan && !centralScope && (
            <button className="primary-button" onClick={() => { setActiveTab("planner"); setMapPurpose("planning"); setSelected(null); setPlanOpen(true); }}>
              <MapPin size={16} /> Build a plan
              {shortlist.length > 0 && <span>{shortlist.length}</span>}
            </button>
          )}
          {user ? (
            <UserMenu
              initials={user.name.split(" ").map((part) => part[0]).join("").slice(0, 2)}
              label={user.name}
              isAdmin={user.role === "admin"}
              onSettings={() => setActiveTab("settings")}
              onProfile={() => { setAccount(null); void loadAccountOverview(); setProfileOpen(true); }}
              onChangePassword={() => setPasswordOpen(true)}
              onLogout={logout}
            />
          ) : (
            <span className="view-only-pill">View only</span>
          )}
        </div>
      </header>

      <WorkspaceDock groups={workspaceGroups} shared={isSharedView}/>
      <div className="studio-workspace" id="studio-workspace" tabIndex={-1}>
      {projectToDelete&&<DeleteProjectModal key={projectToDelete.id} project={projectToDelete} onClose={()=>setProjectToDelete(null)} onDelete={confirmDeleteProject}/>}
      {activeTab === "settings" && user?.role === "admin" && <Deferred label="Loading settings…"><Settings section={settingsSection} onSection={setSettingsSection} onChanged={data=>setDictionaries(data.dictionaries)} userManagement={<section className="admin-page">
                <div className="admin-page-head admin-page-head--bar">
                  <div>
                    <span className="eyebrow">Administration</span>
                    <h2>User management</h2>
                    <p>Add team members, set their role, and assign them to projects.</p>
                  </div>
                  <button className="primary-button" onClick={() => setAddUserOpen(true)}><Plus size={15} /> Add user</button>
                </div>
                <div className="user-list">
                  {users.map((account) => (
                    <article key={account.id}>
                      <span className="user-avatar">{account.name.slice(0, 1).toUpperCase()}</span>
                      <span><strong>{account.name}</strong><small>{account.email} · {account.role}</small></span>
                      <span className="user-actions">
                        <button onClick={() => setEditingUserId(account.id)} aria-label={`Edit ${account.name}`}><Pencil size={15} /></button>
                        {account.id !== user?.id && <button onClick={() => removeUser(account.id)} aria-label={`Remove ${account.name}`}><Trash2 size={15} /></button>}
                      </span>
                    </article>
                  ))}
                  {!users.length && <div className="empty-state">No users yet. Add your first team member.</div>}
                </div>
              </section>}/></Deferred>}

      {activeTab==='reports'&&canPlan&&<Deferred label="Loading reports…"><ReportBuilder key={currentProjectId} projectId={currentProjectId} readOnly={!canPlan}/></Deferred>}

      {activeTab==='operations'&&canView&&<Deferred label="Loading operations…"><Operations key={`${currentProjectId}:${operationsSection}`} initialSection={operationsSection} projectId={currentProjectId} boards={billboards} role={user?.role||''}/></Deferred>}
      {importReview&&<Deferred label="Preparing import review…"><ImportReview key={currentProjectId} dictionaries={dictionaries} items={importReview} projectId={currentProjectId} onCancel={()=>setImportReview(null)} onImport={finishReviewedImport}/></Deferred>}
      <div className={`workspace planning-workspace${inventoryScope ? " inventory-workspace" : ""}${centralScope?" central-workspace":""}${planningScope ? " planner-desk" : ""}${planOpen && planningScope ? " planning-workspace--review" : ""}${activeTab !== "planner" ? " workspace--hidden" : ""}`} aria-hidden={activeTab !== "planner"}
        data-inventory-view={inventoryScope?inventoryView:undefined}
        style={inventoryScope?{"--inventory-map-share":`${inventoryMapShare}fr`,"--inventory-table-share":`${100-inventoryMapShare}fr`} as React.CSSProperties:undefined}>
        {centralScope&&<Deferred label="Loading project map…"><CentralProjects boards={centralFilterBoards} flightFilter={mapFlightFilter} projects={projects} value={centralProject} loading={loading}
          onChange={(value:string)=>{setCentralProject(value);setAllProjectsProjectFilter("All projects");setSelected(null);setInventoryFocusedId(null);setShowSelectedOnly(false);}}
          onOpen={(id:number)=>{setSelected(null);setCurrentProjectId(id);}}/></Deferred>}
        {inventoryScope&&<Deferred label="Preparing inventory controls…"><InventoryControls summaryFilter={summaryFilterLabel} onClearSummary={()=>{setSummaryAssetIds(null);setSummaryFilterLabel("");}} enrichmentPending={enrichmentPending} excludeFabricated={excludeFabricated} onExcludeFabricated={()=>setExcludeFabricated(value=>!value)} dictionaries={dictionaries} central={centralScope} boards={centralScope?centralAllBoards:billboards} rows={filtered} evidence={inventoryEvidence} geo={inventoryGeo} onGeo={setInventoryGeo}
          geoLoading={inventoryGeoLoading} geoError={inventoryGeoError} loading={loading} error={projectLoadError}
          type={boardTypeFilter} onType={setBoardTypeFilter} status={availability} onStatus={setAvailability} query={query} onQuery={setQuery}
          flight={mapFlightFilter} onFlight={setMapFlightFilter} vendor={inventoryVendor} onVendor={setInventoryVendor}
          priority={inventoryPriority} onPriority={setInventoryPriority}
          onRoad={()=>setRoadOpen(true)}
          onRefresh={()=>setProjectLoadRevision(value=>value+1)} onReset={resetFilters}
          onAdd={()=>{setInventoryView('split');resetAssetDraft();setAddOpen(true);}} onImport={(file:File)=>{setInventoryView('split');importInventory(file);}} onTemplate={downloadCsvTemplate}
          canManage={canManage} isAdmin={user?.role==='admin'} projectFilter={allProjectsProjectFilter}
          onProject={setAllProjectsProjectFilter} projectNames={null}
          view={inventoryView} onView={(view:string)=>{setInventoryView(view);setSelected(null);}} message={importMessage}/></Deferred>}
        {centralScope&&<Deferred label="Loading map context…"><CentralMapContext name={centralProject==="all"?"All projects":centralProject==="unassigned"?"Unassigned":projects.find(p=>String(p.id)===centralProject)?.name??"Project"}
          visible={visibleAssets.length} total={filtered.length} selected={projectShortlist.length} onlySelected={showSelectedOnly} loading={loading}
          onOnlySelected={()=>setShowSelectedOnly(!showSelectedOnly)} onClear={()=>{setProjectShortlist([]);setShowSelectedOnly(false);}}
          onAssign={openCentralAssignment}
          onRemove={openProjectRemoval}
          onFit={()=>fitMapToBillboardExtent(visibleAssets,true)}/></Deferred>}
        {mapTab&&!inventoryScope&&<aside className={sidebarOpen ? "sidebar" : "sidebar sidebar--closed"}>
          <div className="sidebar-inner">
            <section className="sidebar-head">
              <div>
                <span className="eyebrow">{planningScope ? "Find billboards" : "Billboard inventory"}</span>
                {importMessage && <p className="import-message">{importMessage}</p>}
                {planningScope && <div className="planning-inventory-scope">
                  <label>Browse by project
                    <SearchSelect aria-label="Planning source project" value={allProjectsProjectFilter} onChange={event=>setAllProjectsProjectFilter(event.target.value)}>
                      <option>All projects</option>{allProjectNames.map(name=><option key={name}>{name}</option>)}
                    </SearchSelect>
                  </label>
                  <button className="planner-refresh" aria-label="Refresh planning inventory" title="Refresh planning inventory" disabled={planningLoading} onClick={()=>setPlanningRevision(value=>value+1)}><RefreshCw size={17} aria-hidden="true" className={planningLoading ? "planner-spinning" : ""} /><span className="planner-sr-only">{planningLoading ? "Refreshing" : "Refresh"}</span></button>
                  {planningLoadError && <p role="alert">{planningLoadError}</p>}
                </div>}
                {isAllProjectsMap && <p className="import-message">Central map showing all projects</p>}
              </div>
              {planningScope ? <InventorySummary faces={filteredTotalFaces} large={largeFormatFaces} digital={digitalScreenFaces} banners={fabricatedBannerFaces} lamps={filteredLampPosts} /> : <div className="metrics-grid">
                <Metric value={largeFormatFaces} label="Large format faces" />
                <Metric value={digitalScreenFaces} label="Digital screen faces" accent />
                <Metric value={fabricatedBannerFaces} label="Fabricated banner faces" />
                <Metric value={filteredLampPosts} label="Lamp posts" />
                <Metric value={filteredTotalFaces} label="Total faces" />
              </div>}
            </section>

            <section className="controls">
              <label className="search-box">
                <Search size={17} />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search area, street or owner"
                  aria-label="Search billboard inventory"
                />
                {query && (
                  <button onClick={() => setQuery("")} aria-label="Clear search">
                    <X size={15} />
                  </button>
                )}
              </label>
              <button
                className={showFilters ? "filter-toggle active" : "filter-toggle"}
                onClick={() => setShowFilters(!showFilters)}
                aria-expanded={showFilters}
                aria-controls="inventory-filters"
              >
                <SlidersHorizontal size={16} /> Filters {activeFilters.length > 0 && <span className="filter-count">{activeFilters.length}</span>}
                <ChevronDown size={14} />
              </button>
              {showFilters && (
                <div className="filter-grid" id="inventory-filters">
                  {isAllProjectsMap && (
                    <label>
                      <span>Project</span>
                      <SearchSelect
                        value={allProjectsProjectFilter}
                        onChange={(event) => setAllProjectsProjectFilter(event.target.value)}
                      >
                        <option>All projects</option>
                        {allProjectNames.map((item) => (
                          <option key={item}>{item}</option>
                        ))}
                      </SearchSelect>
                    </label>
                  )}
                  <label>
                    <span>Area</span>
                    <SearchSelect
                      value={district}
                      onChange={(event) => setDistrict(event.target.value)}
                    >
                      <option>All areas</option>
                      {districts.map((item) => (
                        <option key={item}>{item}</option>
                      ))}
                    </SearchSelect>
                  </label>
                  <label>
                    <span>{planningScope ? "Inventory status" : "Status"}</span>
                    <SearchSelect
                      value={availability}
                      onChange={(event) => setAvailability(event.target.value)}
                    >
                      <option>All status</option>
                      {dictionaries.status.map(([value,label])=><option key={value} value={value}>{label}</option>)}
                    </SearchSelect>
                  </label>
                  <label>
                    <span>Board type</span>
                    <SearchSelect
                      value={boardTypeFilter}
                      onChange={(event) => setBoardTypeFilter(event.target.value)}
                    >
                      <option value="All types">All types</option>
                      {dictionaries.mediaType.map(([value,label])=><option key={value} value={value}>{label}</option>)}
                    </SearchSelect>
                  </label>
                  <label>
                    <span>Faces</span>
                    <SearchSelect value={facesFilter} onChange={(event) => setFacesFilter(event.target.value)}>
                      <option>All faces</option>
                      <option>1 face</option>
                      <option>2 faces</option>
                      <option>3+ faces</option>
                    </SearchSelect>
                  </label>
                  <label>
                    <span>Flight status</span>
                    <SearchSelect value={mapFlightFilter} onChange={(event) => setMapFlightFilter(event.target.value)}>
                      <option>All flight status</option>
                      <option value="flighted">Flighted</option>
                      <option value="unflighted">Unflighted</option>
                      <option value="deflighted">Deflighted</option>
                      <option value="expired">Expired</option>
                    </SearchSelect>
                  </label>
                </div>
              )}
            </section>

            {activeFilters.length > 0 && <div className="active-filter-list" aria-label="Active inventory filters">
              {activeFilters.map((filter, index) => <button key={`${index}-${filter.label}`} onClick={filter.clear} aria-label={`Remove filter: ${filter.label}`}>{filter.label}<X size={13} /></button>)}
            </div>}
            <div className="result-heading">
              <span role="status" aria-live="polite">{(planningScope ? planningLoading : loading) ? "Loading inventory…" : `${filtered.length} results`}</span>
              {(query ||
                district !== "All areas" ||
                availability !== "All status" ||
                boardTypeFilter !== "All types" ||
                facesFilter !== "All faces" ||
                mapFlightFilter !== "All flight status" ||
                allProjectsProjectFilter !== "All projects") && (
                <button onClick={resetFilters}>Reset</button>
              )}
            </div>

            <section className="result-list">
              {(planningScope ? planningLoading : loading) && <div className="empty-state">Loading inventory…</div>}
              {!(planningScope ? planningLoading : loading) && !filtered.length && (
                <div className="empty-state">
                  No assets match these filters.
                  <button onClick={resetFilters}>Clear filters</button>
                </div>
              )}
              {mapResultPage.rows.map((item) => (
                <div
                  key={item.id}
                  data-in-plan={planningScope && shortlist.includes(item.id) ? "true" : undefined}
                  className={
                    selected?.id === item.id
                      ? "asset-row asset-row--selected"
                      : "asset-row"
                  }
                >
                  <button className="asset-row-main" onClick={() => focusItem(item)}>
                    <span
                      className={
                        item.mediaType === "large-format"
                          ? "row-icon row-icon--large"
                          : item.mediaType === "digital-screen"
                            ? "row-icon row-icon--digital"
                            : item.mediaType === "fabricated-banner"
                              ? "row-icon row-icon--fabricated"
                          : item.occupied ? "row-icon" : "row-icon row-icon--available"
                      }
                    >
                      <MapPin size={16} aria-hidden="true" />
                    </span>
                    <span className="row-copy">
                      <strong>{item.street}</strong>
                      <small>{planningScope ? item.district : `${isAllProjectsMap && item.projectName ? `${item.projectName} · ` : ""}${item.district} · ${item.from} → ${item.to}`}</small>
                      <span>
                        {item.width > 0 && item.height > 0 ? `${item.width} × ${item.height} m` : "Dimensions not recorded"} · {item.faces} {item.faces === 1 ? "face" : "faces"}
                      </span>
                      {planningScope && <small className="planner-source-projects" title={item.projectName}>{item.projectName}</small>}
                    </span>
                    {!planningScope && <span
                      className={
                        (item.status ?? "not-selected") === "selected" ? "status status--selected" : "status status--not-selected"
                      }
                    >
                      {statusLabel(item.status)}
                    </span>}
                  </button>
                  {planningScope && <PlanSelectionButton name={item.street} selected={shortlist.includes(item.id)} disabled={planSaving} onClick={()=>toggleShortlist(item.id)} />}
                  {canManage && !planningScope && (
                    <button
                      className="asset-row-delete"
                      onClick={(event) => { event.stopPropagation(); deleteBillboard(item.id); }}
                      aria-label="Delete billboard"
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              ))}
              <WorkspacePagination label="Map results pages" range={mapResultPage}/>
            </section>
          </div>
          <button
            className="collapse-button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            aria-label={sidebarOpen ? "Close inventory panel" : "Open inventory panel"}
          >
            <PanelLeftClose size={18} />
          </button>
        </aside>}

        <section className="map-area">
          <div ref={mapNode} className="map" />
          {!mapReady&&<div className="map-load-state" role="status">
            {mapError?<><strong>Map could not be loaded</strong><span>{mapError}</span><button onClick={()=>window.location.reload()}>Retry map</button></>:<><span className="map-load-spinner" aria-hidden="true"/><span>Loading map…</span></>}
          </div>}
          {centralScope&&!loading&&!visibleAssets.length&&<div className="central-map-empty" role="status"><strong>{showSelectedOnly?"No selected billboards in these results":"No billboards match this view"}</strong><span>Choose another project or clear the filters.</span><button onClick={resetFilters}>Show all billboards</button></div>}
          <div className="map-search-toolbar" aria-label="Map tools">
            <form className="address-search" onSubmit={searchAddress}>
              <Search size={16} />
              <input value={addressQuery} onChange={(event) => setAddressQuery(event.target.value)} placeholder="Search a place" aria-label="Search address" />
              <button type="submit" aria-label="Go to address"><LocateFixed size={17} /></button>
            </form>
            <label className="basemap-select"><Layers3 size={16} /><SearchSelect value={baseMap} onChange={(event) => setBaseMap(event.target.value)} aria-label="Basemap">
              <option value="street">Street</option><option value="light">Light street</option><option value="satellite">Satellite</option>
            </SearchSelect></label>
            {planningScope && <div className="planner-map-actions">
              <button onClick={()=>fitMapToBillboardExtent(visibleAssets.length ? visibleAssets : billboards,true)} title="Fit all visible billboards"><Scan size={16} aria-hidden="true" /> Fit billboards</button>
              <button aria-pressed={boxSelectMode} onClick={()=>setBoxSelectMode(value=>!value)} title="Drag a rectangle to add billboards to this plan"><SquareDashedMousePointer size={16} aria-hidden="true" />{boxSelectMode ? "Cancel selection" : "Select by box"}</button>
            </div>}
          </div>
          <PlanningMapLegend inventory={inventoryScope} central={centralScope&&centralProject==="all"} />
          {!planningScope && !centralScope && <button
            className="map-control locate"
            onClick={() => fitMapToBillboardExtent(visibleAssets.length ? visibleAssets : billboards, true)}
            aria-label="Zoom to billboard extent"
            title="Zoom to billboard extent"
          >
            <LocateFixed size={18} />
          </button>}
          {canPlan && !planningScope && (
            <button
              className={boxSelectMode ? "map-control bulk-select active" : "map-control bulk-select"}
              onClick={() => setBoxSelectMode((current) => !current)}
              aria-label="Box select billboards"
              title={inventoryScope?"Select billboards in the map and table":"Drag a box around billboards to add them to the plan"}
            >
              Box
            </button>
          )}
          <div className="map-summary">
            <BarChart3 size={16} />
            <span>
              Showing <strong>{visibleAssets.length}</strong> of {billboards.length} assets
            </span>
          </div>

          {editingPosition && selected && (
            <div className="position-edit-hint">
              Drag the marker to reposition <strong>{selected.street}</strong>
              <button type="button" onClick={() => setEditingPosition(false)}>Done</button>
            </div>
          )}

          {positionHint && (
            <div className="position-toast">{positionHint}</div>
          )}

          {placingAsset && (
            <div className="position-edit-hint place-hint">
              Click on the map to place the new billboard
              <button type="button" onClick={() => setPlacingAsset(false)}>Cancel</button>
            </div>
          )}

          {boxSelectMode && (
            <div className="position-edit-hint bulk-select-hint">
              {inventoryScope?"Drag a box to select billboards. Shift-click markers to select individually.":"Drag a box around billboards to add them to the current plan. Shift-click markers for one-by-one selection."}
              <button type="button" onClick={() => setBoxSelectMode(false)}>Cancel</button>
            </div>
          )}

          {selected && planningContext && <Deferred label="Loading billboard planner…"><PlanningBillboard key={selected.id}
            board={selected} costs={selectedPlanCosts} inPlan={shortlist.includes(selected.id)}
            type={mediaTypeLabel(selected.mediaType)} image={billboardImageUrl(selected)}
            flightStatus={flightByAssetId.get(selected.id)?.flight_status ?? selected.flightStatus ?? "unflighted"}
            onCost={(category, value) => setCosts(current => ({ ...current, [selected.id]: { ...selectedPlanCosts, [category]: value } }))}
            onToggle={() => toggleShortlist(selected.id)}
            onReview={() => { if (!shortlist.includes(selected.id)) toggleShortlist(selected.id); setSelected(null); setPlanOpen(true); }}
            onClose={() => setSelected(null)}
            onLocate={() => { mapRef.current?.flyTo([selected.lat, selected.lng], 18); setSelected(null); }}
            onPhoto={() => { setViewingPhoto(billboardImageUrl(selected)); setPhotoViewerOpen(true); }}
          /></Deferred>}
          {selected && !planningContext && !(inventoryScope&&editingPosition) && (
            <article ref={inventoryDetailRef} className={`detail-card detail-card--asset${inventoryScope?" inventory-detail":""}`}
              role={inventoryScope?"dialog":undefined} aria-label={inventoryScope?`${selected.street} details`:undefined}
              data-category={inventoryDetailCategory} onKeyDown={event=>{if(inventoryScope&&event.key==="Escape"){event.stopPropagation();setSelected(null);}}}>
              <button
                className="close-detail"
                onClick={() => setSelected(null)}
                aria-label="Close details"
              >
                <X size={17} />
              </button>
              <div className="detail-title">
                <span
                  className={
                    selected.occupied
                      ? "detail-pin"
                      : "detail-pin detail-pin--available"
                  }
                >
                  <MapPin size={18} />
                </span>
                <div>
                  <span className="eyebrow">{mediaTypeLabel(selected.mediaType)} · {selected.district}</span>
                  <h2>{selected.street}</h2>
                  <p>
                    {isAllProjectsMap && selected.projectName ? `${selected.projectName} · ` : ""}{selected.from} → {selected.to}
                  </p>
                </div>
              </div>
              {inventoryScope&&<nav className="inventory-detail-tabs" aria-label="Billboard detail sections">
                {[["overview","Overview"],...canPlan&&!isAllProjectsMap?[["flight","Flighting"]]:[],...(!isSharedView&&selected.inventoryDbId)?[["history","Flight history"]]:[],...canManage?[["validation","Validation"]]:[],...(centralScope||selected.sourceAttributes&&Object.keys(selected.sourceAttributes).length)?[["attributes","Attributes"]]:[]].map(([key,title])=>
                  <button key={key} aria-pressed={inventoryDetailCategory===key} onClick={()=>{setInventoryDetailCategory(key);inventoryDetailRef.current?.querySelector(".inventory-detail-content")?.scrollTo({top:0});}}>{title}</button>)}
              </nav>}
              <div className={inventoryScope?"inventory-detail-content":"detail-content-legacy"}>
              {inventoryDetailCategory==="history"&&selected.inventoryDbId&&<Deferred label="Loading flight history…"><FlightHistory key={selected.inventoryDbId} inventoryId={selected.inventoryDbId} projectId={centralScope?(Number(centralProject)||0):currentProjectId}/></Deferred>}
              <Deferred label="Loading billboard details…">
                <AssetOverview dictionaries={dictionaries} board={selected} type={mediaTypeLabel(selected.mediaType)} flight={markerState(selected)}
                  selection={statusLabel(selected.status)} onEdit={inventoryScope&&canEditInventoryAttributes?()=>{setBulkEditBoards([selected]);setSelected(null);}:undefined}/>
                {centralScope&&<CentralMemberships board={selected} onOpen={(id:number)=>{setSelected(null);setCurrentProjectId(id);}}/>}
              </Deferred>
              {canPlan && !centralScope && (
                <section className="flight-card">
                  <div className="flight-card-head">
                    <span className="eyebrow">Flight schedule</span>
                    <strong>{flightByAssetId.get(selected.id)?.flight_status ?? "unflighted"}</strong>
                  </div>
                  {selected.activeFlightElsewhere&&<p className="studio-occupied-label">Active on another project. Confirm availability before flighting here.</p>}
                  <div className="flight-grid">
                    <label><span>Stage</span>
                      <SearchSelect value={flightDraft.stage} onChange={(event) => setFlightDraft((current) => ({ ...current, stage: event.target.value, flightStatus: event.target.value === "flighted" ? "flighted" : event.target.value === "removed" ? "deflighted" : current.flightStatus }))}>
                        <option value="design">Design</option>
                        <option value="printing">Printing</option>
                        <option value="transport">Transport</option>
                        <option value="ready">Ready</option>
                        <option value="flighted">Flighted</option>
                        <option value="removed">Deflighted / removed</option>
                      </SearchSelect>
                    </label>
                    <label><span>Status</span>
                      <SearchSelect value={flightDraft.stage === "flighted" ? "flighted" : flightDraft.flightStatus} onChange={(event) => {
                        const value = event.target.value;
                        setFlightDraft((current) => ({
                          ...current,
                          stage: value === "flighted" ? "flighted" : value === "deflighted" ? "removed" : current.stage,
                          flightStatus: current.stage === "flighted" ? "flighted" : value,
                        }));
                      }}>
                        <option value="unflighted" disabled={flightDraft.stage === "flighted"}>Unflighted</option>
                        <option value="flighted">Flighted</option>
                        <option value="deflighted" disabled={flightDraft.stage === "flighted"}>Deflighted</option>
                      </SearchSelect>
                    </label>
                    <label><span>Days flighted</span><input type="number" min="0" value={flightDraft.durationDays} onChange={(event) => setFlightDraft((current) => ({ ...current, durationDays: event.target.value }))} /></label>
                    <label><span>Reminder days</span><input type="number" min="0" value={flightDraft.reminderDays} onChange={(event) => setFlightDraft((current) => ({ ...current, reminderDays: event.target.value }))} /></label>
                  </div>
                  <label className="flight-note"><span>Note</span><input value={flightDraft.note} onChange={(event) => setFlightDraft((current) => ({ ...current, note: event.target.value }))} placeholder="Removal notes or memo" /></label>
                  <small>Expiry: {shortDate(flightByAssetId.get(selected.id)?.end_at)}</small>
                  <button className="primary-button" disabled={flightSaving} onClick={() => saveFlightSchedule([selected.id])}>
                    {flightSaving ? "Saving..." : "Save flight status"}
                  </button>
                </section>
              )}
              <div className="selected-media-panel">
                {billboardImageUrl(selected) ? (
                  <button className="linked-image-preview" onClick={() => { setViewingPhoto(billboardImageUrl(selected)); setPhotoViewerOpen(true); }}>
                    <img decoding="async" loading="lazy" src={billboardImageUrl(selected)} alt={`${selected.street} linked media`} onError={markImageFailed} />
                    <em>Image unavailable. Replace it by uploading a photo or attaching a new link.</em>
                    <span><Eye size={14} /> Preview linked photo</span>
                  </button>
                ) : (
                  <div className="linked-image-empty"><ImageIcon size={32}/><strong>No image attached</strong><span>{canManage?"Upload a clear billboard photo or attach an image link below.":"A billboard photo has not been added yet."}</span></div>
                )}
                {canManage && (
                  <div className="selected-media-tools">
                    <label className={photoSaving ? "photo-upload-button disabled" : "photo-upload-button"}>
                      <FileUp size={14} /> Upload image
                      <input
                        type="file"
                        accept="image/*"
                        disabled={photoSaving}
                        onChange={(event) => uploadSelectedPhoto(event.target.files?.[0])}
                      />
                    </label>
                    <form className="photo-link-form" onSubmit={attachSelectedPhotoLink}>
                      <input
                        value={photoLinkDraft}
                        onChange={(event) => setPhotoLinkDraft(event.target.value)}
                        placeholder="Paste image URL"
                        aria-label="Billboard image link"
                        disabled={photoSaving}
                      />
                      <button type="submit" disabled={photoSaving}>
                        {photoSaving ? "Saving..." : "Attach link"}
                      </button>
                    </form>
                    {billboardImageUrl(selected) && (
                      <button className="remove-photo-button" type="button" disabled={photoSaving} onClick={() => saveSelectedPhoto("")}>
                        Remove image
                      </button>
                    )}
                  </div>
                )}
              </div>
              {canManage && (
                <section className="validation-panel">
                  <div className="flight-card-head">
                    <span className="eyebrow">Field validation</span>
                    <strong>{selectedValidationAssignments.length}</strong>
                  </div>
                  <div className="validation-assign-row">
                    {estimatedPole(selected)?<button className="primary-button" disabled={user?.role!=='admin'} onClick={()=>{void ensureUsersLoaded();setPoleBoards([selected]);setSelected(null);}}>Assign GPS verification</button>:<>
                    <SearchSelect
                      value={validationAssigneeId}
                      onFocus={() => { void ensureUsersLoaded(); }}
                      onChange={(event) => setValidationAssigneeId(event.target.value)}
                    >
                      <option value="">Select field user</option>
                      {fieldUsers.map((account) => (
                        <option key={account.id} value={account.id}>{account.name} · {account.email}</option>
                      ))}
                    </SearchSelect>
                    <button className="primary-button" type="button" disabled={validationSaving || !validationAssigneeId} onClick={assignSelectedForValidation}>
                      {validationSaving ? "Assigning..." : "Assign"}
                    </button>
                    </>}
                  </div>
                  <div className="validation-list">
                    {selectedValidationAssignments.map((assignment) => (
                      <div key={assignment.id} className="validation-row">
                        <span>{assignment.assignee_name || assignment.assignee_email || `User ${assignment.assigned_to}`}</span>
                        <strong>{validationStatusLabel(assignment.status)}</strong>
                        {(assignment.status === "issue" || Boolean(assignment.report?.adminRemark)) && (
                          <div className="validation-report-details">
                            {validationReportLines(assignment.report).map(([label, value]) => (
                              <span key={label}><b>{label}</b>{String(value)}</span>
                            ))}
                            {Boolean(assignment.report?.photo) && (
                              <button type="button" onClick={() => { setViewingPhoto(String(assignment.report?.photo)); setPhotoViewerOpen(true); }}>
                                <Eye size={13} /> View issue photo
                              </button>
                            )}
                            {user?.role === "admin" && assignment.status === "issue" && (
                              <div className="validation-approval-box">
                                <label>
                                  <span>Admin remark</span>
                                  <textarea
                                    value={validationApprovalDrafts[assignment.id] ?? ""}
                                    onChange={(event) => setValidationApprovalDrafts((current) => ({ ...current, [assignment.id]: event.target.value }))}
                                    placeholder="Write why this issue is approved as okay"
                                  />
                                </label>
                                <button
                                  type="button"
                                  className="primary-button"
                                  disabled={Boolean(validationApprovalSaving[assignment.id])}
                                  onClick={() => approveValidationAssignment(assignment)}
                                >
                                  {validationApprovalSaving[assignment.id] ? "Approving..." : "Mark approved / okay"}
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                    {!selectedValidationAssignments.length && <small>No validation assignment yet.</small>}
                  </div>
                </section>
              )}
              {(centralScope||selected.sourceAttributes && Object.keys(selected.sourceAttributes).length > 0) && (
                <details className="source-attributes" open>
                  <summary>{centralScope?"Billboard attributes":`Uploaded CSV attributes · ${Object.keys(sourceAttrDraft).length} fields`}</summary>
                  {centralScope&&canEditInventoryAttributes&&<div className="source-attributes-actions"><p>Changes to a shared billboard apply to all its projects. Review the changes before saving.</p><button type="button" className="primary-button" onClick={()=>{setBulkEditBoards([selected]);setSelected(null);}}><Pencil size={15}/> Edit attributes</button></div>}
                  <div className="source-attributes-grid">
                    {Object.entries(sourceAttrDraft)
                      .filter(([key, value]) => !isTransportAttribute(key)&&(key.trim() || String(value ?? "").trim()))
                      .map(([key, value]) => (
                        <label key={key}>
                          <span>{attributeLabel(key)}</span>
                          <input
                            value={String(value ?? "")}
                            disabled={!canManage || sourceAttrSaving}
                            onChange={(event) =>
                              setSourceAttrDraft((current) => ({
                                ...current,
                                [key]: event.target.value,
                              }))
                            }
                          />
                        </label>
                      ))}
                  </div>
                  {canManage && (
                    <div className="source-attributes-actions">
                      <button type="button" className="text-button" disabled={sourceAttrSaving} onClick={() => setSourceAttrDraft(selected.sourceAttributes ?? {})}>
                        Reset
                      </button>
                      <button type="button" className="primary-button" disabled={sourceAttrSaving} onClick={saveSelectedSourceAttributes}>
                        {sourceAttrSaving ? "Saving..." : "Save attributes"}
                      </button>
                    </div>
                  )}
                </details>
              )}
              </div>
              <div className="detail-actions">
                {canPlan && <button
                  className={
                    shortlist.includes(selected.id)
                      ? "primary-button selected-plan"
                      : "primary-button"
                  }
                  onClick={() => toggleShortlist(selected.id)}
                >
                  {shortlist.includes(selected.id) ? (
                    <>
                      <Check size={16} /> {inventoryScope?"Selected":"Added to plan"}
                    </>
                  ) : (
                    <>
                      <Plus size={16} /> {inventoryScope?"Select billboard":"Add to plan"}
                    </>
                  )}
                </button>}
                <button
                  className="icon-button"
                  onClick={() => inventoryScope?focusItem(selected,false):mapRef.current?.flyTo([selected.lat, selected.lng], 18)}
                  aria-label="Zoom to asset"
                >
                  <Maximize2 size={17} />
                </button>
                {canManage && <button
                    className={editingPosition ? "icon-button active" : "icon-button"}
                    onClick={() => setEditingPosition(!editingPosition)}
                    aria-label="Edit position"
                    title="Edit position"
                  >
                    <Move size={17} />
                  </button>}
                {canManage && (
                  <button
                    className="icon-button"
                    onClick={() => selected && deleteBillboard(selected.id)}
                    aria-label="Delete billboard"
                    title="Delete billboard"
                  >
                    <Trash2 size={17} />
                  </button>
                )}
              </div>
            </article>
          )}

          {planOpen && planningScope && (
            <>
              <aside className="plan-panel" aria-label="Campaign planning workspace">
                <div className="plan-head">
                  <div>
                    <label className="planner-name-label" htmlFor="planner-plan-name">Your plan <span>{currentPlanId ? "Editing saved plan" : "Draft"}</span></label>
                    <input id="planner-plan-name" className="plan-name-input" value={planName} onChange={(event) => setPlanName(event.target.value)} aria-label="Plan name" maxLength={200} disabled={planSaving} />
                    <p>{plannedAssets.length} {plannedAssets.length === 1 ? "billboard" : "billboards"} <span aria-hidden="true">/</span> {plannedAssets.reduce((sum,item)=>sum+(Number(item.faces)||0),0)} faces in this plan</p>
                  </div>
                  <button
                    className="close-detail"
                    onClick={() => setPlanOpen(false)}
                    aria-label="Collapse plan workspace"
                    title="Collapse plan workspace"
                  >
                    <X size={17} />
                  </button>
                </div>
                <div className="planning-panel-body">
                <button className="decision-launch" disabled={planSaving} onClick={()=>setDecisionOpen(true)}><SlidersHorizontal size={17}/>Decision support</button>
                <div className="plan-switcher">
                  <label className="planner-saved-label">Open a saved plan
                  <SearchSelect aria-label="Saved plans" disabled={planSaving} value={currentPlanId ?? ""} onChange={(event) => {
                    const plan = plans.find((item) => item.id === Number(event.target.value));
                    if (plan) loadPlan(plan);
                  }}>
                    <option value="">Current unsaved plan</option>
                    {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}{plan.project_name ? ` — ${plan.project_name}` : ""}</option>)}
                  </SearchSelect>
                  </label>
                  <button onClick={newPlan} disabled={planSaving}><Plus size={14} /> New</button>
                  <button onClick={() => setCompareOpen(true)}><BarChart3 size={14} /> Compare</button>
                </div>
                <div className="planning-destination">
                  {planLoadWarning && <p className="planning-notice" role="alert">{planLoadWarning}</p>}
                  <label>Destination project
                    <SearchSelect aria-label="Plan destination project" disabled={planSaving} value={planTarget} onChange={event=>{setPlanTarget(event.target.value);setPlanSaveMessage("");}}>
                      <option value="">Choose a project when ready</option>
                      {projects.map(project=><option key={project.id} value={project.id}>{project.name}</option>)}
                      {["admin","creator"].includes(user?.role ?? "") && <option value="new">+ Create a new project</option>}
                    </SearchSelect>
                  </label>
                  {planTarget === "new" && <><label>New project name<input aria-label="New plan project name" maxLength={200} value={planProjectName} disabled={planSaving} onChange={event=>setPlanProjectName(event.target.value)} placeholder="Campaign or client name" /></label><div className="studio-project-date-fields"><label>Start date<input type="date" value={planProjectDates.starts_on} onChange={e=>setPlanProjectDates(d=>({...d,starts_on:e.target.value}))} disabled={planSaving}/></label><label>End date<input type="date" min={planProjectDates.starts_on||undefined} value={planProjectDates.ends_on} onChange={e=>setPlanProjectDates(d=>({...d,ends_on:e.target.value}))} disabled={planSaving}/></label></div></>}
                  <small>Billboards stay in their original projects. Saving also links them here.</small>
                </div>

                {plannedAssets.length > 0 && <button className="selected-map-toggle" onClick={browsePlanInventory}>
                  <Plus size={16} /> Add more billboards
                </button>}
                <button
                  className={
                    showSelectedOnly
                      ? "selected-map-toggle active"
                      : "selected-map-toggle"
                  }
                  onClick={() => setShowSelectedOnly(!showSelectedOnly)}
                  aria-pressed={showSelectedOnly}
                  disabled={!plannedAssets.length && !showSelectedOnly}
                >
                  {showSelectedOnly ? <Eye size={16} /> : <EyeOff size={16} />}
                  {showSelectedOnly
                    ? "Map: this plan only"
                    : "Show this plan on map"}
                </button>
                <div className="plan-list">
                  {!plannedAssets.length && (
                    <div className="empty-plan">
                      <span><Plus size={19} /></span>
                      <strong>Build your shortlist</strong>
                      <p>Use Add beside a billboard, inspect a map marker, or draw a box to select several.</p>
                      <button className="primary-button" onClick={browsePlanInventory}>Browse billboards</button>
                    </div>
                  )}
                  {plannedAssets.map((item, index) => (
                    <article className="plan-item" key={item.id}>
                      <button
                        className="plan-item-main"
                        onClick={() => { if (window.matchMedia("(max-width: 1000px)").matches) setPlanOpen(false); focusItem(item); }}
                      >
                        <span className="plan-index">{index + 1}</span>
                        <span>
                          <strong>{item.street}</strong>
                          <small>
                            {item.district} · {item.width > 0 && item.height > 0 ? `${item.width} × ${item.height} m` : "Dimensions not recorded"} ·{" "}
                            {item.faces} {item.faces === 1 ? "face" : "faces"}
                          </small>
                        </span>
                      </button>
                      <details className="planning-cost-details">
                      <summary>Costs · TZS {itemTotal(item.id).toLocaleString("en-US")}
                        <small>{(["rental", "printing", "transport", "flighting"] as const).filter(type => costs[item.id]?.[type] !== "" && costs[item.id]?.[type] != null).length}/4 entered</small>
                      </summary>
                      <div className="cost-grid">
                        {(["rental", "printing", "transport", "flighting"] as const).map((costType) => (
                          <label key={costType}>
                            <span>{costType}</span>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              inputMode="decimal"
                              value={costs[item.id]?.[costType] ?? ""}
                              onChange={(event) => setCosts((current) => ({
                                ...current,
                                [item.id]: {
                                  ...(current[item.id] ?? { rental: "", printing: "", transport: "", flighting: "" }),
                                  [costType]: event.target.value,
                                },
                              }))}
                              placeholder="Not entered"
                              aria-label={`${costType} price for ${item.street}`}
                            />
                          </label>
                        ))}
                        <strong className="item-cost-total">TZS {itemTotal(item.id).toLocaleString("en-US")}</strong>
                      </div>
                      </details>
                      <button
                        className="remove-plan"
                        onClick={() => removeFromPlan(item.id)}
                        aria-label={`Remove ${item.street} from plan`}
                      >
                        <Trash2 size={15} /> Remove
                      </button>
                    </article>
                  ))}
                </div>

                  <details className="planning-cost-details">
                  <summary>Planning notes {planNote && <small>Note added</small>}</summary>
                  <label className="plan-note">
                    <span>Planning memo / notes</span>
                    <textarea
                      value={planNote}
                      onChange={(event) => setPlanNote(event.target.value)}
                      placeholder="Add placement notes, approvals, deadlines or reminders…"
                    />
                  </label>
                  </details>
                </div>
                <footer className="plan-footer">
                  <div className="plan-total">
                    <span>Entered campaign cost</span>
                    <strong>TZS {totalCost.toLocaleString("en-US")}</strong>
                  </div>
                  {plannedAssets.some(item => (["rental", "printing", "transport", "flighting"] as const).some(type => costs[item.id]?.[type] === "" || costs[item.id]?.[type] == null)) &&
                    <p className="planning-notice">Some prices are missing. This is a partial total; enter 0 only when a cost does not apply.</p>}
                  <details className="planner-cost-breakdown"><summary>Cost breakdown <ChevronDown size={14} aria-hidden="true" /></summary><div className="cost-digest">
                    {(["rental", "printing", "transport", "flighting"] as const).map((type) => (
                      <span key={type}><small>{type}</small><strong>{plannedAssets.reduce((sum, item) => sum + Number(costs[item.id]?.[type] || 0), 0).toLocaleString("en-US")}</strong></span>
                    ))}
                  </div></details>
                  <div className="planning-actions">
                  <button
                    className="primary-button export-button"
                    onClick={exportPlan}
                    disabled={!plannedAssets.length}
                  >
                    <Download size={16} /> Export plan
                  </button>
                  <button className="save-plan-button" onClick={savePlan} disabled={planSaving} aria-busy={planSaving}>
                    <Save size={16} aria-hidden="true" /> {planSaving ? "Saving…" : "Save plan"}
                  </button>
                  </div>
                  {planSaveMessage && <div className="planning-save-state" data-error={planSaveError} role={planSaveError ? "alert" : "status"}>{planSaveMessage}</div>}
                </footer>
              </aside>
            </>
          )}


          {projectOpen && (
            <>
              <button className="plan-backdrop" onClick={() => setProjectOpen(false)} aria-label="Close project form" />
              <form className="modal-card compact-modal" onSubmit={createProject}>
                <button type="button" className="close-detail" onClick={() => setProjectOpen(false)} aria-label="Close project form"><X size={17} /></button>
                <span className="eyebrow">New project</span>
                <h2>Create project</h2>
                <label><span>Project name</span><input name="name" placeholder="e.g. Spotlight OOH" required /></label>
                <label><span>Project type</span><input name="projectType" placeholder="e.g. Outdoor media audit" required /></label>
                <div className="studio-project-date-fields"><label><span>Start date</span><input name="starts_on" type="date" required /></label><label><span>End date</span><input name="ends_on" type="date" required /></label></div>
                <label><span>Billboard list (optional)</span><input type="file" name="inventoryFile" accept=".csv,.kml" /><small>Export Excel lists as CSV. You’ll review matches to the central register before saving any billboards.</small></label>
                {projectCreateState.error&&<p className="ops-error" role="alert">{projectCreateState.error}</p>}
                <button className="primary-button" type="submit" disabled={projectCreateState.busy}><Plus size={15} /> {projectCreateState.busy?"Creating…":"Create project"}</button>
              </form>
            </>
          )}

          {addOpen && (
            <>
              <button className="plan-backdrop" onClick={() => setAddOpen(false)} aria-label="Close add billboard form" />
              <form className="modal-card asset-form" onSubmit={saveNewAsset}>
                <button type="button" className="close-detail" onClick={() => setAddOpen(false)} aria-label="Close add billboard form"><X size={17} /></button>
                <span className="eyebrow">Add asset</span>
                <h2>Add a new billboard</h2>
                <div className="mapping-grid">
                  <label><span>Street / name *</span><input name="street" value={assetDraft.street ?? ""} onChange={(event) => setAssetDraft((current) => ({ ...current, street: event.target.value }))} required /></label>
                  <label><span>Area / district</span><input name="district" value={assetDraft.district ?? ""} onChange={(event) => setAssetDraft((current) => ({ ...current, district: event.target.value }))} /></label>
                  <label><span>Vendor</span><input name="owner" value={assetDraft.owner ?? ""} onChange={(event) => setAssetDraft((current) => ({ ...current, owner: event.target.value }))} /></label>
                  <label><span>Registration number (provided by KM)</span><input maxLength={300} value={assetDraft.registrationNumber??""} onChange={e=>setAssetDraft(d=>({...d,registrationNumber:e.target.value}))}/></label>
                  <label><span>Priority</span><SearchSelect value={assetDraft.priority??""} onChange={e=>setAssetDraft(d=>({...d,priority:e.target.value}))}><option value="">Not assigned</option>{dictionaries.priority.map(([value,label]:any)=><option key={value} value={value}>{label}</option>)}</SearchSelect></label>
                  <label><span>Media group</span><input maxLength={300} value={assetDraft.mediaGroup??""} onChange={e=>setAssetDraft(d=>({...d,mediaGroup:e.target.value}))}/></label>
                  <label><span>Installations</span><input type="number" min="0" max="100000" step="1" placeholder="Not recorded" value={assetDraft.installations??""} onChange={e=>setAssetDraft(d=>({...d,installations:e.target.value===""?null:Number(e.target.value)}))}/></label>
                  <label><span>From</span><input name="from" value={assetDraft.from ?? ""} onChange={(event) => setAssetDraft((current) => ({ ...current, from: event.target.value }))} /></label>
                  <label><span>To</span><input name="to" value={assetDraft.to ?? ""} onChange={(event) => setAssetDraft((current) => ({ ...current, to: event.target.value }))} /></label>
                  <label><span>Media type</span>
                    <SearchSelect value={assetDraft.mediaType ?? "lamp-post"} onChange={(event) => setAssetDraft((current) => ({ ...current, mediaType: event.target.value as Billboard["mediaType"] }))}>
                      {dictionaries.mediaType.map(([value,label])=><option key={value} value={value}>{label}</option>)}
                    </SearchSelect>
                  </label>
                  <label><span>Status</span>
                    <SearchSelect value={assetDraft.status ?? "not-selected"} onChange={(event) => setAssetDraft((current) => ({ ...current, status: event.target.value }))}>
                      {dictionaries.status.map(([value,label])=><option key={value} value={value}>{label}</option>)}
                    </SearchSelect>
                  </label>
                  <label><span>Faces</span><input type="number" min="1" value={assetDraft.faces ?? 1} onChange={(event) => setAssetDraft((current) => ({ ...current, faces: Number(event.target.value) }))} /></label>
                  <label><span>Width (m)</span><input type="number" min="0" step="0.1" value={assetDraft.width ?? 0} onChange={(event) => setAssetDraft((current) => ({ ...current, width: Number(event.target.value) }))} /></label>
                  <label><span>Height (m)</span><input type="number" min="0" step="0.1" value={assetDraft.height ?? 0} onChange={(event) => setAssetDraft((current) => ({ ...current, height: Number(event.target.value) }))} /></label>
                  {assetDraft.mediaType === "lamp-post" && (
                    <label><span>Lamp posts</span><input type="number" min="0" value={assetDraft.lampPosts ?? 1} onChange={(event) => setAssetDraft((current) => ({ ...current, lampPosts: Number(event.target.value) }))} /></label>
                  )}
                  <label className="checkbox-label"><input type="checkbox" checked={Boolean(assetDraft.occupied)} onChange={(event) => setAssetDraft((current) => ({ ...current, occupied: event.target.checked }))} /> Occupied</label>
                  <label><span>Current advert</span><input value={assetDraft.advert ?? ""} onChange={(event) => setAssetDraft((current) => ({ ...current, advert: event.target.value }))} /></label>
                  <label><span>Photo URL</span><input value={assetDraft.photoUrl ?? ""} onChange={(event) => setAssetDraft((current) => ({ ...current, photoUrl: event.target.value }))} placeholder="https://..." /></label>
                </div>
                <div className="mapping-grid">
                  <label><span>Latitude *</span><input type="number" step="any" required value={assetDraft.lat ?? ""} onChange={(event) => setAssetDraft((current) => ({ ...current, lat: Number(event.target.value) }))} /></label>
                  <label><span>Longitude *</span><input type="number" step="any" required value={assetDraft.lng ?? ""} onChange={(event) => setAssetDraft((current) => ({ ...current, lng: Number(event.target.value) }))} /></label>
                </div>
                <div className="mapping-grid">
                  <label><span>Rental price (TZS)</span><input type="number" min="0" step="1000" value={assetDraft.rentalPrice ?? ""} onChange={(event) => setAssetDraft((current) => ({ ...current, rentalPrice: Number(event.target.value) }))} /></label>
                  <label><span>Printing price (TZS)</span><input type="number" min="0" step="1000" value={assetDraft.printingPrice ?? ""} onChange={(event) => setAssetDraft((current) => ({ ...current, printingPrice: Number(event.target.value) }))} /></label>
                  <label><span>Flighting price (TZS)</span><input type="number" min="0" step="1000" value={assetDraft.flightingPrice ?? ""} onChange={(event) => setAssetDraft((current) => ({ ...current, flightingPrice: Number(event.target.value) }))} /></label>
                </div>
                <div className="asset-form-actions">
                  <button type="button" className="text-button use-center" onClick={() => { const center = mapRef.current?.getCenter(); if (center) setAssetDraft((current) => ({ ...current, lat: center.lat, lng: center.lng })); }}>Use current map center</button>
                  <button className="primary-button" type="submit"><Plus size={15} /> Add billboard</button>
                </div>
              </form>
            </>
          )}

          {csvImport && (
            <>
              <button className="plan-backdrop" onClick={() => setCsvImport(null)} aria-label="Close field mapping" />
              <aside className="mapping-panel">
                <div className="plan-head">
                  <span className="eyebrow">CSV import</span>
                  <h2>Map your fields</h2>
                  <p>{csvImport.rows.length} rows detected. Latitude and longitude are required.</p>
                  <button className="close-detail" onClick={() => setCsvImport(null)} aria-label="Close field mapping"><X size={17} /></button>
                </div>
                <div className="mapping-grid">
                  {[
                    ["street", "Billboard / street"], ["district", "Area / region"],
                    ["from", "From"], ["to", "To"],
                    ["latitude", "Latitude *"], ["longitude", "Longitude *"],
                    ["dimensions", "Dimensions"], ["width", "Width"], ["height", "Height"], ["faces", "Faces"],
                    ["owner", "Vendor"], ["mediaType", "Media type"], ["status", "Planning selection"],
                    ["registrationNumber", "Registration number (KM)"], ["priority", "Priority A / B / C"], ["installations", "Installations"], ["mediaGroup", "Media group"],
                    ["photoUrl", "Photo / image URL"],
                    ["rental", "Rental / space price"], ["printing", "Printing price"],
                    ["transport", "Transport price"], ["flighting", "Flighting price"],
                  ].map(([field, label]) => (
                    <label key={field}><span>{label}</span><SearchSelect value={csvMap[field] ?? ""} onChange={(event) => setCsvMap((current) => ({ ...current, [field]: event.target.value }))}>
                      <option value="">Not mapped</option>
                      {csvImport.headers.map((header) => <option key={header}>{header}</option>)}
                    </SearchSelect></label>
                  ))}
                </div>
                <button className="primary-button mapping-import" disabled={!csvMap.latitude || !csvMap.longitude} onClick={commitMappedCsv}>Review mapped billboards</button>
              </aside>
            </>
          )}

          {compareOpen && (
            <>
              <button className="plan-backdrop" onClick={() => setCompareOpen(false)} aria-label="Close plan comparison" />
              <aside className="compare-panel" role="dialog" aria-label="Plan comparison" onKeyDown={event=>{if(event.key==="Escape")setCompareOpen(false);}}>
                <div className="plan-head">
                  <span className="eyebrow">Plan comparison</span>
                  <h2>Campaign cost analysis</h2>
                  <p>Compare saved plans by total and cost category.</p>
                  <button className="close-detail" onClick={() => setCompareOpen(false)} aria-label="Close plan comparison"><X size={17} /></button>
                </div>
                <div className="comparison-list">
                  {!plans.length && <div className="empty-plan"><strong>No saved plans yet</strong><p>Save two or more plans to compare their cost structure.</p></div>}
                  {plans.map((plan) => {
                    const digest = (["rental", "printing", "transport", "flighting"] as const).reduce((acc, type) => {
                      acc[type] = (plan.data.shortlist ?? []).reduce((sum, id) => sum + Number(plan.data.costs?.[id]?.[type] || 0), 0);
                      return acc;
                    }, {} as Record<string, number>);
                    const total = Object.values(digest).reduce((sum, value) => sum + value, 0);
                    return <article key={plan.id}>
                      <div><strong>{plan.name}</strong><small>{plan.project_name} · {plan.data.shortlist?.length ?? 0} billboards · {plan.creator ?? "Creator"}</small></div>
                      <b>TZS {total.toLocaleString("en-US")}</b>
                      <div className="comparison-bars">{Object.entries(digest).map(([type, value]) => <span key={type}><i style={{ width: `${total ? Math.max(3, value / total * 100) : 0}%` }} /><small>{type} · {value.toLocaleString("en-US")}</small></span>)}</div>
                      <button className="text-button" onClick={()=>loadPlan(plan)}>Open {plan.name}</button>
                    </article>;
                  })}
                </div>
              </aside>
            </>
          )}
        </section>
        {inventoryScope&&<div className="inventory-divider" role="separator" tabIndex={0} aria-label="Resize map and table" aria-orientation="horizontal" aria-valuemin={25} aria-valuemax={65} aria-valuenow={inventoryMapShare}
          onDoubleClick={()=>setInventoryMapShare(45)}
          onKeyDown={event=>{if(['ArrowUp','ArrowDown','Home','End'].includes(event.key)){event.preventDefault();setInventoryMapShare(v=>event.key==='Home'?25:event.key==='End'?65:Math.max(25,Math.min(65,v+(event.key==='ArrowDown'?5:-5))));}}}
          onPointerDown={event=>{event.currentTarget.setPointerCapture(event.pointerId);}}
          onPointerMove={event=>{if(!event.currentTarget.hasPointerCapture(event.pointerId))return;const parent=event.currentTarget.parentElement!;const box=parent.getBoundingClientRect();const controls=parent.querySelector(".inventory-controls")?.getBoundingClientRect().height??0;setInventoryMapShare(Math.max(25,Math.min(65,100*(event.clientY-box.top-controls)/(box.height-controls-10))));}}
          onPointerUp={event=>event.currentTarget.releasePointerCapture(event.pointerId)}><span/></div>}
        {inventoryScope&&<Deferred label="Loading inventory table…"><InventoryTable dictionaries={dictionaries} central={centralScope} boards={centralScope?centralAllBoards:billboards} rows={filtered} evidence={inventoryEvidence} loading={loading}
          onSharedPhoto={!centralScope&&canEditInventoryAttributes?(items:Billboard[])=>setSharedPhotoBoards(items):undefined}
          onVerifyGps={!centralScope&&user?.role==='admin'?()=>{void ensureUsersLoaded();setSelected(null);setPoleBoards(billboards.filter(b=>projectShortlist.includes(b.id)&&estimatedPole(b)));}:undefined}
          onRemove={user?.role==="admin"?openProjectRemoval:undefined}
          selected={projectShortlist} onSelection={setProjectShortlist} onOpen={focusItem}
          onLocate={(item:Billboard)=>focusItem(item,false)} focusedId={inventoryFocusedId} focusRevision={inventoryFocusRevision} onReset={resetFilters}
          onAssign={()=>centralScope?openCentralAssignment():setAssignProjectOpen(true)} canAssign={canManage||centralScope} onBulkEdit={()=>{setSelected(null);setBulkEditBoards(billboards.filter(item=>projectShortlist.includes(item.id)));}} canManage={canEditInventoryAttributes} isAdmin={user?.role==='admin'}
          projectName={isAllProjectsMap?'All projects':projects.find(p=>p.id===currentProjectId)?.name??'Current project'}
          projectFilter={allProjectsProjectFilter} onProject={setAllProjectsProjectFilter} projectNames={isAllProjectsMap?allProjectNames:null}/></Deferred>}
      </div>

          {addUserOpen && (
            <div className="user-modal-backdrop" role="dialog" aria-modal="true" aria-label="Add user">
              <div className="user-modal">
                <div className="user-modal-head">
                  <h3>Add user</h3>
                  <button className="close-detail" onClick={() => setAddUserOpen(false)} aria-label="Close"><X size={17} /></button>
                </div>
                <form className="add-user-form" onSubmit={addUser} autoComplete="off">
                  <label><span>Full name</span><input name="name" placeholder="Full name" required autoComplete="off" /></label>
                  <label><span>Email</span><input name="email" type="email" placeholder="Email" required autoComplete="off" /></label>
                  <label><span>Temporary password</span><input name="password" type="password" placeholder="At least 8 characters" minLength={8} required autoComplete="new-password" /></label>
                  <label><span>Role</span><SearchSelect name="role"><option value="viewer">Viewer</option><option value="creator">Creator</option><option value="planner">Planner</option><option value="field_user">Field User</option><option value="admin">Administrator</option></SearchSelect></label>
                  <label><span>Project</span><SearchSelect name="projectId" required>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</SearchSelect></label>
                  <div className="user-modal-actions">
                    <button type="button" className="text-button" onClick={() => setAddUserOpen(false)}>Cancel</button>
                    <button className="primary-button" type="submit"><Plus size={15} /> Add user</button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {editingUserId !== null && (() => {
            const account = users.find((item) => item.id === editingUserId);
            if (!account) return null;
            return (
              <div className="user-modal-backdrop" role="dialog" aria-modal="true" aria-label="Edit user">
                <div className="user-modal user-modal--wide">
                  <div className="user-modal-head">
                    <h3>Edit {account.name}</h3>
                    <button className="close-detail" onClick={() => setEditingUserId(null)} aria-label="Close"><X size={17} /></button>
                  </div>
                  <form className="add-user-form" onSubmit={saveUser} autoComplete="off">
                    <label><span>Full name</span><input name="name" defaultValue={account.name} required autoComplete="off" /></label>
                    <label><span>Email</span><input name="email" type="email" defaultValue={account.email} required autoComplete="off" /></label>
                    <label><span>Role</span><SearchSelect name="role" defaultValue={account.role} disabled={account.id === user?.id}>
                      <option value="viewer">Viewer</option><option value="creator">Creator</option><option value="planner">Planner</option><option value="field_user">Field User</option><option value="admin">Administrator</option>
                    </SearchSelect></label>
                    {account.id === user?.id && <input type="hidden" name="role" value={account.role} />}
                    <label><span>New password</span><input name="password" type="password" placeholder="Leave blank to keep" minLength={8} autoComplete="new-password" /></label>
                    {projects.length > 0 && (
                      <fieldset className="assign-projects assign-projects--switches">
                        <legend>Projects</legend>
                        <div className="assign-projects-grid">
                          {projects.map((project) => (
                            <label key={project.id} className="switch-row">
                              <span>{project.name}</span>
                              <input type="checkbox" className="switch" name="projectIds" value={project.id} defaultChecked={account.projectIds?.includes(project.id)} />
                            </label>
                          ))}
                        </div>
                      </fieldset>
                    )}
                    <div className="user-modal-actions">
                      <button type="button" className="text-button" onClick={() => setEditingUserId(null)}>Cancel</button>
                      <button className="primary-button" type="submit"><Save size={15} /> Save</button>
                    </div>
                  </form>
                </div>
              </div>
            );
          })()}

          {profileOpen && user && (
            <>
              <button className="plan-backdrop" onClick={() => setProfileOpen(false)} aria-label="Close profile" />
              <aside className="admin-panel">
                <div className="plan-head">
                  <span className="eyebrow">Account</span>
                  <h2>My Profile</h2>
                  <p>Update the name and email on your account.</p>
                  <button className="close-detail" onClick={() => setProfileOpen(false)} aria-label="Close profile"><X size={17} /></button>
                </div>
                <form className="add-user-form" onSubmit={saveProfile} autoComplete="off">
                  <label><span>Full name</span><input name="name" defaultValue={user.name} required autoComplete="name" /></label>
                  <label><span>Email</span><input name="email" type="email" defaultValue={user.email} required autoComplete="email" /></label>
                  <label><span>Role</span><input value={user.role} disabled /></label>
                  <button className="primary-button" type="submit"><Save size={15} /> Save profile</button>
                </form>
                <div className="account-overview">
                  <section>
                    <span className="eyebrow">Account</span>
                    {account ? (
                      <dl className="account-facts">
                        <div><dt>Role</dt><dd>{account.account.role}</dd></div>
                        <div><dt>Member since</dt><dd>{account.account.createdAt ? new Date(account.account.createdAt).toLocaleDateString() : "—"}</dd></div>
                      </dl>
                    ) : <p className="account-muted">Loading…</p>}
                  </section>
                  {account && (
                    <>
                      <section>
                        <span className="eyebrow">Your projects ({account.projects.length})</span>
                        {account.projects.length ? <ul className="account-list">{account.projects.map((project) => <li key={project.id}>{project.name}</li>)}</ul> : <p className="account-muted">No projects assigned.</p>}
                      </section>
                      <section>
                        <span className="eyebrow">Your groups ({account.groups.length})</span>
                        {account.groups.length ? <ul className="account-list">{account.groups.map((group) => <li key={group.id}>{group.name}</li>)}</ul> : <p className="account-muted">Not in any group.</p>}
                      </section>
                      <section>
                        <span className="eyebrow">Active sessions ({account.sessions.length})</span>
                        <ul className="account-list">{account.sessions.map((session, index) => <li key={index}>{session.current ? "This device" : "Another device"} · expires {new Date(session.expiresAt).toLocaleDateString()}</li>)}</ul>
                        {account.sessions.length > 1 && <button type="button" className="text-button" onClick={signOutOthers}><LogOut size={15} /> Sign out everywhere else</button>}
                      </section>
                    </>
                  )}
                </div>
              </aside>
            </>
          )}

          {passwordOpen && user && (
            <>
              <button className="plan-backdrop" onClick={() => setPasswordOpen(false)} aria-label="Close change password" />
              <aside className="admin-panel">
                <div className="plan-head">
                  <span className="eyebrow">Account</span>
                  <h2>Change Password</h2>
                  <p>Enter your current password, then your new one.</p>
                  <button className="close-detail" onClick={() => setPasswordOpen(false)} aria-label="Close change password"><X size={17} /></button>
                </div>
                <form className="add-user-form" onSubmit={changeOwnPassword} autoComplete="off">
                  <label><span>Current password</span><input name="currentPassword" type="password" required autoComplete="current-password" /></label>
                  <label><span>New password</span><input name="newPassword" type="password" minLength={8} required autoComplete="new-password" /></label>
                  <label><span>Confirm new password</span><input name="confirmPassword" type="password" minLength={8} required autoComplete="new-password" /></label>
                  <button className="primary-button" type="submit"><LockKeyhole size={15} /> Update password</button>
                </form>
              </aside>
            </>
          )}

      {roadOpen&&inventoryScope&&canManage&&<Deferred label="Opening road-stretch tool…"><RoadStretch key={currentProjectId} projectId={currentProjectId} projectName={projects.find(p=>p.id===currentProjectId)?.name}
        center={projectBillboards[0]} onClose={()=>setRoadOpen(false)} onSaved={(result:any)=>{setRoadOpen(false);setProjectLoadRevision(v=>v+1);setPlanningRevision(v=>v+1);setImportMessage(result.updated?`${result.name} updated: ${result.moved} estimated poles repositioned; ${result.verifiedPreserved} field GPS locations preserved.`:`${result.count} estimated lamp-post locations added for ${result.name}. Field GPS verification is required.`);}}/></Deferred>}
      {sharedPhotoBoards&&inventoryScope&&canEditInventoryAttributes&&<Deferred label="Preparing photo assignment…"><SharedLamppostPhoto boards={sharedPhotoBoards} projectId={currentProjectId} onClose={()=>setSharedPhotoBoards(null)} onSaved={(result:any)=>{const changedIds=new Set(sharedPhotoBoards.filter(item=>result.assetIds?.includes(item.inventoryDbId)).map(item=>item.id));setSharedPhotoBoards(null);setProjectShortlist(current=>current.filter(id=>!changedIds.has(id)));setProjectLoadRevision(value=>value+1);setImportMessage(`One shared photo attached to ${result.updated} lamp posts on ${result.road}.`);window.setTimeout(()=>setImportMessage(''),3500);}}/></Deferred>}
      {poleBoards&&user?.role==='admin'&&<Deferred label="Loading pole assignments…"><PoleAssignment key={currentProjectId} boards={poleBoards} projectId={currentProjectId} projectName={projects.find(p=>p.id===currentProjectId)?.name} users={fieldUsers} onClose={()=>setPoleBoards(null)} onSaved={(result:any)=>{setPoleBoards(null);setProjectShortlist([]);setProjectLoadRevision(v=>v+1);setImportMessage(`${result.assigned} poles assigned for GPS verification. ${result.alreadyAssigned} already assigned to this field user.`);}}/></Deferred>}
      {inventoryScope&&user?.role==="admin"&&projectRemovalBoards&&<Deferred label="Preparing project removal…"><ProjectRemoval boards={projectRemovalBoards} projects={projects}
        initialProjectId={centralScope?Number(centralProject)||0:currentProjectId} lockedProject={!centralScope}
        hiddenCount={projectRemovalBoards.filter(item=>!filtered.some(row=>row.id===item.id)).length}
        onClose={()=>setProjectRemovalBoards(null)} onSaved={(result:any)=>{
          setProjectRemovalBoards(null);setProjectShortlist([]);setShowSelectedOnly(false);setSelected(null);
          setProjectLoadRevision(value=>value+1);setPlanningRevision(value=>value+1);
          setImportMessage(`${result.removed} billboard${result.removed===1?"":"s"} removed from ${result.project.name}. Central inventory and other projects preserved.${result.skipped?` ${result.skipped} not linked; skipped.`:""}`);
        }}/></Deferred>}
      {centralScope&&user?.role==="admin"&&centralAssignmentBoards&&<Deferred label="Preparing project assignment…"><CentralAssignment boards={centralAssignmentBoards} projects={projects}
        hiddenCount={centralAssignmentBoards.filter(item=>!filtered.some(row=>row.id===item.id)).length}
        onClose={()=>setCentralAssignmentBoards(null)} onSaved={(result:any)=>{
          setCentralAssignmentBoards(null);setProjectShortlist([]);setShowSelectedOnly(false);setSelected(null);
          setProjects(current=>current.some(p=>p.id===result.project.id)?current:[...current,result.project]);
          setProjectLoadRevision(value=>value+1);setPlanningRevision(value=>value+1);
          setImportMessage(`${result.assigned} billboard${result.assigned===1?"":"s"} added to ${result.project.name}. ${result.alreadyAssigned?`${result.alreadyAssigned} already linked. `:""}Current project memberships preserved.`);
        }}/></Deferred>}
      {inventoryScope&&canEditInventoryAttributes&&bulkEditBoards&&<Deferred label="Preparing bulk edit…"><InventoryBulkEdit dictionaries={dictionaries} boards={bulkEditBoards} projectId={currentProjectId}
        projectName={centralScope?'All projects':projects.find(p=>p.id===currentProjectId)?.name??'Current project'}
        hiddenCount={bulkEditBoards.filter(item=>!filtered.some(row=>row.id===item.id)).length}
        onClose={()=>setBulkEditBoards(null)}
        onSaved={(result:any)=>{
          const updates=new Map<number,any>(result.updates.map((row:any)=>[row.inventoryDbId,row.values]));
          setBillboards(current=>current.map(item=>({...item,...updates.get(item.inventoryDbId??-1)})));
          setPlanningRevision(value=>value+1);
          setBulkEditBoards(null);
          setImportMessage(`${result.changedCount} billboard${result.changedCount===1?'':'s'} updated. ${result.unchangedCount} unchanged. Changes recorded in Activity history.`);
        }}/></Deferred>}
      {planningScope && decisionOpen && <Deferred label="Preparing planning recommendations…"><PlanningDecision boards={filtered} allBoards={planningInventory} costs={planningCosts} selected={planningShortlist} settings={decision} onSettings={setDecision}
        onClose={()=>setDecisionOpen(false)} onLocate={board=>{setDecisionOpen(false);focusItem(board as Billboard);}}
        onAdd={ids=>{
          const additions=ids.filter(id=>planningInventory.some(board=>board.id===id));
          setPlanningShortlist(current=>[...new Set([...current,...additions])]);
          setPlanningCosts(current=>{const next={...current};for(const id of additions){const board=planningInventory.find(item=>item.id===id)!;next[id]={
            rental:String(current[id]?.rental??board.rentalPrice??""),printing:String(current[id]?.printing??board.printingPrice??""),
            transport:String(current[id]?.transport??board.transportPrice??""),flighting:String(current[id]?.flighting??board.flightingPrice??"")};}return next;});
        }}/></Deferred>}

      {activeTab === "flighting" && canPlan && (
        <div className="workspace flighting-workspace">
          <section className="flighting-page">
            <div className="flighting-hero">
              <div>
                <h2>Flighting schedule</h2>
                <p>Track what’s ready to install, what’s live, and when each billboard needs to come down.</p>
              </div>
              <div className="flighting-hero-actions">
                <button className="text-button" onClick={() => setActiveTab("planner")}>Back to map</button>
                <button className="text-button" onClick={() => exportTracker("design")}><Download size={15} /> Design tracker</button>
                <button className="text-button" onClick={() => exportTracker("cost")}><Download size={15} /> Cost tracker</button>
                <button className="text-button" onClick={() => exportTracker("comprehensive")}><Download size={15} /> Full workbook</button>
                {canPlan && <button className="primary-button" onClick={sendDueFlightReminders}>Run reminder check now</button>}
              </div>
            </div>

            <div className="flighting-stats">
              <Metric value={readyForFlightAssets.length} label="Ready for flighting" />
              <Metric value={flightedSchedules.length} label="Currently flighted" accent />
              <Metric value={stagedSchedules.length} label="Before flighting" />
              <Metric value={dueFlightSchedules.length} label="Due for removal" />
            </div>

            <details className="studio-flight-actions">
              <summary><CalendarDays size={17}/><span>Bulk scheduling and notification contacts</span><ChevronDown size={16}/></summary>
            <div className="flighting-layout">
              <section className="flighting-card flighting-card--wide">
                <div className="flighting-card-head">
                  <div>
                    <span className="eyebrow">Bulk schedule</span>
                    <h3>Update ready billboard list</h3>
                  </div>
                  <small>{readyForFlightAssets.length} delivered / received billboard(s)</small>
                </div>
                {readyForFlightAssets.some(asset=>asset.activeFlightElsewhere)&&<p className="studio-occupied-label">Some ready billboards are still active on another project. Check availability before applying a new flight.</p>}
                <div className="flight-grid flight-grid--wide">
                  <label><span>Stage</span><SearchSelect value={flightDraft.stage} onChange={(event) => setFlightDraft((current) => ({ ...current, stage: event.target.value, flightStatus: event.target.value === "flighted" ? "flighted" : event.target.value === "removed" ? "deflighted" : current.flightStatus }))}><option value="design">Design</option><option value="printing">Printing</option><option value="transport">Transport</option><option value="ready">Ready</option><option value="flighted">Flighted</option><option value="removed">Deflighted / removed</option></SearchSelect></label>
                  <label><span>Status</span><SearchSelect value={flightDraft.stage === "flighted" ? "flighted" : flightDraft.flightStatus} onChange={(event) => { const value = event.target.value; setFlightDraft((current) => ({ ...current, stage: value === "flighted" ? "flighted" : value === "deflighted" ? "removed" : current.stage, flightStatus: current.stage === "flighted" ? "flighted" : value })); }}><option value="unflighted" disabled={flightDraft.stage === "flighted"}>Unflighted</option><option value="flighted">Flighted</option><option value="deflighted" disabled={flightDraft.stage === "flighted"}>Deflighted</option></SearchSelect></label>
                  <label><span>Days flighted</span><input type="number" min="0" value={flightDraft.durationDays} onChange={(event) => setFlightDraft((current) => ({ ...current, durationDays: event.target.value }))} /></label>
                  <label><span>Reminder days</span><input type="number" min="0" value={flightDraft.reminderDays} onChange={(event) => setFlightDraft((current) => ({ ...current, reminderDays: event.target.value }))} /></label>
                </div>
                <label className="flight-note"><span>Bulk note</span><input value={flightDraft.note} onChange={(event) => setFlightDraft((current) => ({ ...current, note: event.target.value }))} placeholder="Optional flighting or removal note" /></label>
                <button className="primary-button" disabled={flightSaving || !readyForFlightAssets.length} onClick={() => saveFlightSchedule(readyForFlightAssets.map((item) => item.id))}>
                  {flightSaving ? "Saving..." : `Apply to ${readyForFlightAssets.length} ready billboard(s)`}
                </button>
              </section>

              <section className="flighting-card">
                <div className="flighting-card-head">
                  <div>
                    <span className="eyebrow">Contacts</span>
                    <h3>Notification recipients</h3>
                  </div>
                </div>
                <form className="contact-form" onSubmit={saveProjectContact}>
                  <label><span>Name</span><input value={contactDraft.name} onChange={(event) => setContactDraft((current) => ({ ...current, name: event.target.value }))} placeholder="Operations team" required /></label>
                  <label><span>Emails</span><textarea value={contactDraft.emails} onChange={(event) => setContactDraft((current) => ({ ...current, emails: event.target.value }))} placeholder="one@email.com, two@email.com" /></label>
                  <label><span>WhatsApp phones</span><textarea value={contactDraft.phones} onChange={(event) => setContactDraft((current) => ({ ...current, phones: event.target.value }))} placeholder="2557..." /></label>
                  {user?.role === "admin" && <label><span>Scope</span><SearchSelect value={contactDraft.projectId} onChange={(event) => setContactDraft((current) => ({ ...current, projectId: event.target.value }))}><option value="project">This project</option><option value="global">Global default</option></SearchSelect></label>}
                  <button className="primary-button" type="submit">{contactDraft.id ? "Update contact" : "Save contact"}</button>
                  {contactDraft.id && <button className="text-button" type="button" onClick={() => setContactDraft({ name: "", emails: "", phones: "", projectId: "project" })}>Cancel edit</button>}
                </form>
              </section>

              <section className="flighting-card contact-directory">
                <div className="flighting-card-head">
                  <div>
                    <span className="eyebrow">Directory</span>
                    <h3>Saved contacts</h3>
                  </div>
                </div>
                <div className="contact-list">
                  {projectContacts.map((contact) => (
                    <article key={contact.id}>
                      <strong>{contact.name}</strong>
                      <small>{contact.project_id === 0 ? "Global default" : "Project contact"}</small>
                      <span>{contact.emails || "No email"}</span>
                      <span>{contact.phones || "No WhatsApp"}</span>
                      {user?.role === "admin" && <button onClick={() => editProjectContact(contact)}>Edit contact</button>}
                    </article>
                  ))}
                  {!projectContacts.length && <div className="empty-state">No contacts yet.</div>}
                </div>
              </section>
            </div>

            </details>
            <section className="flighting-card billboard-flight-table-card" aria-busy={loading}>
              <div className="flighting-card-head">
                <div>
                  <span className="eyebrow">Billboard register</span>
                  <h3>Ready for flighting list</h3>
                </div>
                <small>{filteredFlightAssets.length} ready · Delivered must be RECEIVED</small>
              </div>
              <div className="flight-table-toolbar">
                <label className="search-box flight-search">
                  <Search size={16} />
                  <input value={flightSearch} onChange={(event) => setFlightSearch(event.target.value)} placeholder="Search billboard, route, vendor or stage" />
                </label>
                <SearchSelect className="flight-status-select" value={flightStatusFilter} onChange={(event) => setFlightStatusFilter(event.target.value)}>
                  <option value="all">All statuses</option>
                  <option value="flighted">Flighted</option>
                  <option value="unflighted">Unflighted</option>
                  <option value="deflighted">Deflighted</option>
                  <option value="due">Due for removal</option>
                  <option value="design">Design stage</option>
                  <option value="printing">Printing stage</option>
                  <option value="transport">Transport stage</option>
                  <option value="ready">Ready stage</option>
                  <option value="removed">Deflighted / removed stage</option>
                </SearchSelect>
              </div>
              <div className="billboard-flight-table">
                <div className="billboard-flight-row billboard-flight-row--head">
                  <span>Billboard</span><span>Type</span><span>Location</span><span>Stage</span><span>Status</span><span>End date</span><span>Remaining</span><span>Action</span>
                </div>
                <div className="billboard-flight-row billboard-flight-row--filters">
                  <span><input value={flightColumnFilters.billboard} onChange={(event) => setFlightColumnFilters((current) => ({ ...current, billboard: event.target.value }))} placeholder="Filter billboard" /></span>
                  <span><input value={flightColumnFilters.type} onChange={(event) => setFlightColumnFilters((current) => ({ ...current, type: event.target.value }))} placeholder="Type" /></span>
                  <span><input value={flightColumnFilters.location} onChange={(event) => setFlightColumnFilters((current) => ({ ...current, location: event.target.value }))} placeholder="Location" /></span>
                  <span><input value={flightColumnFilters.stage} onChange={(event) => setFlightColumnFilters((current) => ({ ...current, stage: event.target.value }))} placeholder="Stage" /></span>
                  <span><input value={flightColumnFilters.status} onChange={(event) => setFlightColumnFilters((current) => ({ ...current, status: event.target.value }))} placeholder="Status" /></span>
                  <span><input value={flightColumnFilters.endDate} onChange={(event) => setFlightColumnFilters((current) => ({ ...current, endDate: event.target.value }))} placeholder="End date" /></span>
                  <span><small>Auto</small></span>
                  <button onClick={() => setFlightColumnFilters({ billboard: "", type: "", location: "", stage: "", status: "", endDate: "" })}>Clear</button>
                </div>
                {flightResultPage.rows.map((asset) => {
                  const schedule = flightByAssetId.get(asset.id);
                  return (
                    <div className="billboard-flight-row" key={asset.id} role="button" tabIndex={0} onClick={() => openFlightAsset(asset)} onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") openFlightAsset(asset);
                    }}>
                      <span><strong>{asset.street}</strong><small>{asset.district}</small></span>
                      <span>{mediaTypeLabel(asset.mediaType)}</span>
                      <span><small>{asset.lat.toFixed(5)}, {asset.lng.toFixed(5)}</small></span>
                      <span>{schedule?.stage ?? "Not started"}</span>
                      <span className={schedule?.flight_status === "flighted" ? "flight-pill flight-pill--on" : "flight-pill"}>{schedule?.flight_status ?? "unflighted"}</span>
                      <span>{shortDate(schedule?.end_at)}</span>
                      <span>{remainingDays(schedule?.end_at)}</span>
                      {canPlan && <button onClick={(event) => { event.stopPropagation(); openFlightAsset(asset); }}>Manage</button>}
                    </div>
                  );
                })}
                {!filteredFlightAssets.length && <div className="empty-state">{loading?"Loading the flighting register…":"No billboards match. To schedule a new billboard, mark it as received in Execution."}</div>}
              </div>
              <WorkspacePagination label="Flighting results pages" range={flightResultPage}/>
            </section>

          </section>
        </div>
      )}

      {((activeTab === "tracker" && canPlan) || (activeTab === "costs" && canView)) && (
        <div className={`workspace flighting-workspace tracker-workspace tracker-workspace--${activeTab}`}>
          <section className="flighting-page tracker-page">
            <div className="flighting-hero tracker-hero">
              <div>
                <h2>{activeTab==="costs"?"Cost tracker":"Execution tracker"}</h2>
                <p>{activeTab==="costs"?"Compare billboard rates. Totals include any recorded transport costs.":"Follow each billboard from artwork approval through production, delivery and flighting."}</p>
              </div>
              <div className="flighting-hero-actions">
                <button className="text-button" onClick={() => setActiveTab("flighting")}>Flighting schedule</button>
                <button className="text-button" onClick={() => exportTracker("design")}><Download size={15} /> Design tracker</button>
                <button className="text-button" onClick={() => exportTracker("cost")}><Download size={15} /> Cost tracker</button>
                <button className="primary-button" onClick={() => exportTracker("comprehensive")}><Download size={15} /> Full workbook</button>
              </div>
            </div>

            <div className="flighting-stats">
              <Metric value={trackerSummary.totalRows} label="Filtered rows" />
              <Metric value={trackerSummary.flighted} label="Flighted" accent />
              <Metric value={trackerSummary.due} label="Due / expired" />
              {activeTab==="costs"&&<Metric value={`TZS ${trackerSummary.totalCost.toLocaleString("en-US")}`} label="Filtered cost" />}
            </div>

            <section className="flighting-card tracker-filter-card">
              <div className="flighting-card-head">
                <div>
                  <span className="eyebrow">Filters</span>
                  <h3>Narrow the tracker table</h3>
                </div>
                <button className="text-button" onClick={() => setTrackerFilters({
                  search: "",
                  type: "All",
                  vendor: "All",
                  artworkDelivery: "All",
                  artworkApproval: "All",
                  artworkToVendor: "All",
                  printingStatus: "All",
                  deliveredToDestination: "All",
                  flightStatus: "All",
                  rentalMin: "",
                  rentalMax: "",
                  totalMin: "",
                  totalMax: "",
                  remainingMin: "",
                  remainingMax: "",
                })}>Clear filters</button>
              </div>
              <div className="tracker-filter-grid">
                <label className="search-box tracker-search"><Search size={16} /><input value={trackerFilters.search} onChange={(event) => setTrackerFilters((current) => ({ ...current, search: event.target.value }))} placeholder="Search billboard, location, vendor" /></label>
                <label><span>Board type</span><SearchSelect value={trackerFilters.type} onChange={(event) => setTrackerFilters((current) => ({ ...current, type: event.target.value }))}><option>All</option>{trackerFilterOptions.types.map((option) => <option key={option}>{option}</option>)}</SearchSelect></label>
                <label><span>Vendor</span><SearchSelect value={trackerFilters.vendor} onChange={(event) => setTrackerFilters((current) => ({ ...current, vendor: event.target.value }))}><option>All</option>{trackerFilterOptions.vendors.map((option) => <option key={option}>{option}</option>)}</SearchSelect></label>
                {activeTab==="tracker"&&<><label><span>Artwork delivery</span><SearchSelect value={trackerFilters.artworkDelivery} onChange={(event) => setTrackerFilters((current) => ({ ...current, artworkDelivery: event.target.value }))}><option>All</option>{EXECUTION_STATUS_OPTIONS.artworkDelivery.map((option) => <option key={option}>{option}</option>)}</SearchSelect></label>
                <label><span>Approval</span><SearchSelect value={trackerFilters.artworkApproval} onChange={(event) => setTrackerFilters((current) => ({ ...current, artworkApproval: event.target.value }))}><option>All</option>{EXECUTION_STATUS_OPTIONS.artworkApproval.map((option) => <option key={option}>{option}</option>)}</SearchSelect></label>
                <label><span>To vendor</span><SearchSelect value={trackerFilters.artworkToVendor} onChange={(event) => setTrackerFilters((current) => ({ ...current, artworkToVendor: event.target.value }))}><option>All</option>{EXECUTION_STATUS_OPTIONS.artworkToVendor.map((option) => <option key={option}>{option}</option>)}</SearchSelect></label>
                <label><span>Printing</span><SearchSelect value={trackerFilters.printingStatus} onChange={(event) => setTrackerFilters((current) => ({ ...current, printingStatus: event.target.value }))}><option>All</option>{EXECUTION_STATUS_OPTIONS.printingStatus.map((option) => <option key={option}>{option}</option>)}</SearchSelect></label>
                <label><span>Delivered</span><SearchSelect value={trackerFilters.deliveredToDestination} onChange={(event) => setTrackerFilters((current) => ({ ...current, deliveredToDestination: event.target.value }))}><option>All</option>{EXECUTION_STATUS_OPTIONS.deliveredToDestination.map((option) => <option key={option}>{option}</option>)}</SearchSelect></label>
                <label><span>Flight status</span><SearchSelect value={trackerFilters.flightStatus} onChange={(event) => setTrackerFilters((current) => ({ ...current, flightStatus: event.target.value }))}><option>All</option><option>flighted</option><option>unflighted</option><option>deflighted</option></SearchSelect></label>
                </>}
                {activeTab==="costs"&&<><label><span>Rental range</span><div className="range-filter"><input type="number" value={trackerFilters.rentalMin} onChange={(event) => setTrackerFilters((current) => ({ ...current, rentalMin: event.target.value }))} placeholder="Min" /><input type="number" value={trackerFilters.rentalMax} onChange={(event) => setTrackerFilters((current) => ({ ...current, rentalMax: event.target.value }))} placeholder="Max" /></div></label>
                <label><span>Total range</span><div className="range-filter"><input type="number" value={trackerFilters.totalMin} onChange={(event) => setTrackerFilters((current) => ({ ...current, totalMin: event.target.value }))} placeholder="Min" /><input type="number" value={trackerFilters.totalMax} onChange={(event) => setTrackerFilters((current) => ({ ...current, totalMax: event.target.value }))} placeholder="Max" /></div></label>
                </>}
                {activeTab==="tracker"&&<label><span>Remaining days range</span><div className="range-filter"><input type="number" value={trackerFilters.remainingMin} onChange={(event) => setTrackerFilters((current) => ({ ...current, remainingMin: event.target.value }))} placeholder="Min" /><input type="number" value={trackerFilters.remainingMax} onChange={(event) => setTrackerFilters((current) => ({ ...current, remainingMax: event.target.value }))} placeholder="Max" /></div></label>}
              </div>
            </section>

            <section className="flighting-card tracker-table-card" aria-busy={loading}>
              <div className="flighting-card-head">
                <div>
                  <h3>{activeTab==="costs"?"Billboard rates":"Billboard tasks"}</h3>
                  <small role="status">{filteredTrackerRows.length.toLocaleString()} billboards match</small>
                </div>
                {trackerSavingId && <small className="tracker-saving">Saving tracker update…</small>}
                <label className="studio-tracker-sort">Sort by<SearchSelect aria-label="Sort tracker rows" value={(activeTab==="costs"&&trackerSort==="expiry")||(activeTab!=="costs"&&trackerSort==="cost")?"inventory":trackerSort} onChange={event=>setTrackerSort(event.target.value)}>
                  <option value="inventory">Inventory order</option>
                  <option value="name">Billboard name</option>
                  {activeTab==="costs"?<option value="cost">Highest total cost</option>:<option value="expiry">Earliest expiry</option>}
                </SearchSelect></label>
              </div>
              <div className="tracker-table">
                <div className="tracker-row tracker-row--head">
                  <span>Asset</span><span>Vendor</span>{activeTab==="tracker"?<><span>Artwork delivery</span><span>Approval</span><span>To vendor</span><span>Printing</span><span>Delivered</span><span>Flight status</span><span>Expiry date</span><span>Remaining days</span><span>Action</span></>:<><span>Rental</span><span>Printing cost</span><span>Flighting cost</span><span>Total incl. stored transport</span></>}
                </div>
                {trackerResultPage.rows.map(({ asset, schedule, total, vendor }) => (
                  <div className="tracker-row" key={`tracker-${asset.id}`}>
                    <span><strong>{asset.street}</strong><small>{asset.district} · {mediaTypeLabel(asset.mediaType)}</small></span>
                    <span>{vendor}</span>
                    {activeTab==="tracker"?<><SearchSelect value={trackerValue(asset, "artworkDelivery", "PENDING")} onChange={(event) => saveTrackerField(asset, "artworkDelivery", event.target.value)}>{EXECUTION_STATUS_OPTIONS.artworkDelivery.map((option) => <option key={option} value={option}>{option}</option>)}</SearchSelect>
                    <SearchSelect value={trackerValue(asset, "artworkApproval", "PENDING")} onChange={(event) => saveTrackerField(asset, "artworkApproval", event.target.value)}>{EXECUTION_STATUS_OPTIONS.artworkApproval.map((option) => <option key={option} value={option}>{option}</option>)}</SearchSelect>
                    <SearchSelect value={trackerValue(asset, "artworkToVendor", "PENDING")} onChange={(event) => saveTrackerField(asset, "artworkToVendor", event.target.value)}>{EXECUTION_STATUS_OPTIONS.artworkToVendor.map((option) => <option key={option} value={option}>{option}</option>)}</SearchSelect>
                    <SearchSelect value={trackerValue(asset, "printingStatus", "NOT STARTED")} onChange={(event) => saveTrackerField(asset, "printingStatus", event.target.value)}>{EXECUTION_STATUS_OPTIONS.printingStatus.map((option) => <option key={option} value={option}>{option}</option>)}</SearchSelect>
                    <SearchSelect value={trackerValue(asset, "deliveredToDestination", "PENDING")} onChange={(event) => saveTrackerField(asset, "deliveredToDestination", event.target.value)}>{EXECUTION_STATUS_OPTIONS.deliveredToDestination.map((option) => <option key={option} value={option}>{option}</option>)}</SearchSelect>
                    <span className={schedule?.flight_status === "flighted" ? "flight-pill flight-pill--on" : "flight-pill"}>{schedule?.flight_status ?? "unflighted"}</span>
                    <span>{shortDate(schedule?.end_at)}</span>
                    <strong>{remainingDays(schedule?.end_at)}</strong>
                    {canPlan && <button onClick={() => openFlightAsset(asset)}>Update flight</button>}
                    </>:<>
                    <span>{Number(asset.rentalPrice || 0).toLocaleString("en-US")}</span>
                    <span>{Number(asset.printingPrice || 0).toLocaleString("en-US")}</span>
                    <span>{Number(asset.flightingPrice || 0).toLocaleString("en-US")}</span>
                    <strong>{total.toLocaleString("en-US")}</strong>
                    </>}
                  </div>
                ))}
                {!filteredTrackerRows.length && <div className="empty-state">{loading?"Loading billboard records…":"No billboards match the current filters."}</div>}
              </div>
              <WorkspacePagination label="Tracker results pages" range={trackerResultPage}/>
            </section>
          </section>
        </div>
      )}

      {flightAssetPopup && (
        <>
          <button className="plan-backdrop" onClick={() => setFlightAssetPopup(null)} aria-label="Close billboard flighting popup" />
          <aside className="modal-card flight-asset-modal" aria-label="Selected billboard flighting">
            <button className="close-detail" onClick={() => setFlightAssetPopup(null)} aria-label="Close billboard flighting popup"><X size={17} /></button>
            <span className="eyebrow">Selected billboard</span>
            <h2>{flightAssetPopup.street}</h2>
            <p className="muted-line">{mediaTypeLabel(flightAssetPopup.mediaType)} · {flightAssetPopup.faces} face(s)</p>

            <div className="flight-location-card">
              <MapPin size={18} />
              <div>
                <strong>{flightAssetPopup.district}</strong>
                <span>{flightAssetPopup.from || "From not set"} → {flightAssetPopup.to || "To not set"}</span>
                <small>Latitude {flightAssetPopup.lat.toFixed(6)} · Longitude {flightAssetPopup.lng.toFixed(6)}</small>
              </div>
            </div>

            <iframe className="flight-mini-map" title={`${flightAssetPopup.street} location map`} src={miniMapUrl(flightAssetPopup)} loading="lazy" />

            <div className="flight-current">
              <span>Current status</span>
              <strong>{flightByAssetId.get(flightAssetPopup.id)?.flight_status ?? "unflighted"}</strong>
              <small>Expiry: {shortDate(flightByAssetId.get(flightAssetPopup.id)?.end_at)}</small>
            </div>
            {flightAssetPopup.activeFlightElsewhere&&<p className="studio-occupied-label">Active on another project. Confirm availability before flighting here.</p>}

            <div className="flight-grid">
              <label><span>Stage</span><SearchSelect value={flightDraft.stage} onChange={(event) => setFlightDraft((current) => ({ ...current, stage: event.target.value, flightStatus: event.target.value === "flighted" ? "flighted" : event.target.value === "removed" ? "deflighted" : current.flightStatus }))}><option value="design">Design</option><option value="printing">Printing</option><option value="transport">Transport</option><option value="ready">Ready</option><option value="flighted">Flighted</option><option value="removed">Deflighted / removed</option></SearchSelect></label>
              <label><span>Status</span><SearchSelect value={flightDraft.stage === "flighted" ? "flighted" : flightDraft.flightStatus} onChange={(event) => { const value = event.target.value; setFlightDraft((current) => ({ ...current, stage: value === "flighted" ? "flighted" : value === "deflighted" ? "removed" : current.stage, flightStatus: current.stage === "flighted" ? "flighted" : value })); }}><option value="unflighted" disabled={flightDraft.stage === "flighted"}>Unflighted</option><option value="flighted">Flighted</option><option value="deflighted" disabled={flightDraft.stage === "flighted"}>Deflighted</option></SearchSelect></label>
              <label><span>Days flighted</span><input type="number" min="0" value={flightDraft.durationDays} onChange={(event) => setFlightDraft((current) => ({ ...current, durationDays: event.target.value }))} /></label>
              <label><span>Reminder days</span><input type="number" min="0" value={flightDraft.reminderDays} onChange={(event) => setFlightDraft((current) => ({ ...current, reminderDays: event.target.value }))} /></label>
            </div>
            <label className="flight-note"><span>Memo / removal note</span><input value={flightDraft.note} onChange={(event) => setFlightDraft((current) => ({ ...current, note: event.target.value }))} placeholder="Example: remove creative after campaign end" /></label>
            <div className="flight-modal-actions">
              <button className="text-button" onClick={() => showFlightAssetOnMap(flightAssetPopup)}><MapPin size={15} /> Show on main map</button>
              {canPlan && <button className="primary-button" disabled={flightSaving} onClick={() => saveFlightSchedule([flightAssetPopup.id])}>
                {flightSaving ? "Saving..." : "Save flight status"}
              </button>}
            </div>
          </aside>
        </>
      )}

      {activeTab === "library" && (
        <div className="workspace image-library-workspace">
          <section className="library-panel">
            <div className="library-head">
              <div>
                <h2>Image library</h2>
                <p>Browse billboard and field photos by area, and lamp-post photos by road route.</p>
              </div>
              <button className="text-button" onClick={() => setActiveTab("planner")}>Back to map</button>
            </div>
            <div className="studio-library-tools">
              <label><Search size={17}/><input type="search" aria-label="Search images and routes" placeholder="Search by asset, road or area" value={libraryQuery} onChange={event=>setLibraryQuery(event.target.value)}/></label>
              <span role="status">{libraryRoutes.length.toLocaleString()} routes / {libraryPhotoRows.length.toLocaleString()} other images</span>
            </div>
            {!imageLibraryRouteGroups.length&&!imageLibraryGroups.length && (
              <div className="empty-state library-empty">
                No image links yet.
                <small>Add Photo URL values during CSV import, manual billboard entry, or field collection.</small>
              </div>
            )}
            {Boolean(libraryTerms.length&&(imageLibraryRouteGroups.length||imageLibraryGroups.length)&&!libraryRoutes.length&&!libraryPhotoRows.length)&&<div className="empty-state library-empty">No photos match “{deferredLibraryQuery.trim()}”<button className="text-button" onClick={()=>setLibraryQuery("")}>Clear search</button></div>}
            {!!libraryRoutes.length&&(
              <section className="image-library-area image-library-route-area">
                <div className="image-library-area-head">
                  <div><h3>Lamp-post routes</h3><p>One evidence entry per road route</p></div>
                  <strong>{libraryRoutes.length.toLocaleString()} routes</strong>
                </div>
                <div className="image-library-route-list">
                  {libraryRoutePage.rows.map(route=>(
                    <article className="image-library-route-row" key={route.key}>
                      <button className="image-library-route-photo" type="button" onClick={()=>{setViewingPhoto(route.photo.image);setPhotoViewerOpen(true);}} aria-label={`Preview shared photo for ${route.label}`}>
                        <img decoding="async" src={route.photo.image} alt={`${route.label} lamp-post route`} loading="lazy" onError={markImageFailed}/>
                        <span><Eye size={14}/> Preview route photo</span>
                        <em>Image unavailable</em>
                      </button>
                      <div className="image-library-route-copy">
                        <span className="eyebrow">{route.recorded?'Lamp-post route':'Route needs a road name'}</span>
                        <h3>{route.label}</h3>
                        <div className="image-library-route-facts"><strong>{route.poleCount}</strong><span>lamp posts</span><strong>{route.faceCount}</strong><span>faces</span></div>
                        <small>{route.areas.length?route.areas.join(' · '):'Area not recorded'} · {route.photos.length} distinct photo{route.photos.length===1?'':'s'}</small>
                        {route.photos.length>1&&<details className="image-library-route-more">
                          <summary>View {route.photos.length-1} other distinct photo{route.photos.length===2?'':'s'}</summary>
                          <div>{route.photos.slice(1).map(photo=><button key={photo.id} type="button" onClick={()=>{setViewingPhoto(photo.image);setPhotoViewerOpen(true);}} aria-label={`Preview another ${route.label} photo`}><img decoding="async" loading="lazy" src={photo.image} alt={`${route.label} additional view`} onError={markImageFailed}/></button>)}</div>
                        </details>}
                      </div>
                      <div className="image-library-route-actions">
                        <button type="button" onClick={()=>focusLampPostRoute(route)}><MapPin size={15}/> Map route</button>
                        <a href={route.photo.originalImage||route.photo.image} target="_blank" rel="noreferrer">Open photo URL</a>
                      </div>
                    </article>
                  ))}
                </div>
                <WorkspacePagination label="Lamp-post photo route pages" range={libraryRoutePage}/>
              </section>
            )}
            <div className="image-library-groups">
              {visibleLibraryGroups.map(([area,items]) => (
                <section className="image-library-area" key={area}>
                  <div className="image-library-area-head">
                    <div>
                      <span className="eyebrow">Area</span>
                      <h3>{area}</h3>
                    </div>
                    <strong>{items.length} shown</strong>
                  </div>
                  <div className="image-library-grid">
                    {items.map((item) => (
                      <article className="image-library-card" key={item.id}>
                        <button className="image-library-thumb" onClick={() => { setViewingPhoto(item.image); setPhotoViewerOpen(true); }}>
                          <img decoding="async" src={item.image} alt={item.title} loading="lazy" onError={markImageFailed} />
                          <em>Image unavailable</em>
                          <span><Eye size={14} /> Preview</span>
                        </button>
                        <div className="image-library-copy">
                          <span>{item.source}</span>
                          <strong>{item.title}</strong>
                          <small>{item.subtitle}</small>
                        </div>
                        <div className="image-library-actions">
                          <button onClick={() => { setActiveTab("planner"); window.setTimeout(() => {
                            if (item.assetId) {
                              const asset = billboards.find((assetItem) => assetItem.id === item.assetId);
                              if (asset) focusItem(asset);
                            } else if (Number.isFinite(item.lat) && Number.isFinite(item.lng)) {
                              mapRef.current?.flyTo([item.lat, item.lng], 17, { duration: 0.7 });
                            }
                          }, 120); }}>Map</button>
                          <a href={item.originalImage || item.image} target="_blank" rel="noreferrer">Open URL</a>
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              ))}
            </div>
            <WorkspacePagination label="Other image pages" range={libraryPhotoPage}/>
          </section>
        </div>
      )}

      {activeTab==='inventory-summary'&&canView&&<Deferred label="Loading inventory summary…"><InventorySummaryReport projectId={currentProjectId} projects={projects} onProject={setCurrentProjectId} onOpenInventory={(ids:number[],label:string)=>{
        resetFilters();dashboardInventoryFilters.current={ids,label};setSummaryAssetIds(ids);setSummaryFilterLabel(label);
        setMapPurpose(user?.role==='planner'?'planning':'inventory');setPlanOpen(false);setInventoryView('split');setSelected(null);setActiveTab('planner');
      }}/></Deferred>}
      {activeTab === "dashboard" && canSeeDashboard && <Deferred label="Loading dashboard…"><Dashboard projectId={currentProjectId} projects={projects} user={user} onProject={setCurrentProjectId} onCreateProject={()=>{setProjectCreateState({busy:false,error:""});setActiveTab("planner");setProjectOpen(true);}} onDatesChanged={(id:number,dates:Partial<Project>)=>setProjects(rows=>rows.map(p=>p.id===id?{...p,...dates}:p))}
        onNavigate={(destination:string,filters:any={})=>{
          if(destination==='master-map'){resetFilters();setMapPurpose("inventory");setInventoryView("split");setPlanOpen(false);setSelected(null);setCurrentProjectId(0);setActiveTab("planner");return;}
          // Viewers can only reach the read-only inventory; other dashboard tiles are inert for them.
          if(user?.role==='viewer'){
            if(destination==='inventory'){dashboardInventoryFilters.current=filters;setMapPurpose("inventory");setPlanOpen(false);setInventoryView("split");setSelected(null);setActiveTab("planner");}
            return;
          }
          if(destination==='history'||destination==='notifications'||destination==='bookings'){
            setOperationsSection(destination);setActiveTab('operations');return;
          }
          if(destination==='inventory'){
            dashboardInventoryFilters.current=filters;
            setMapPurpose("inventory");setPlanOpen(false);setInventoryView("split");setSelected(null);setActiveTab("planner");return;
          }
          if(destination==='field'&&!canManage){setActiveTab('operations');setOperationsSection('issues');return;}
          setActiveTab(destination as typeof activeTab);
        }}/></Deferred>}

      {activeTab === "field" && canManage && (
        <div className="workspace field-workspace field-workspace--command">
          <div className="field-command-page">
            <section className="field-command-hero">
              <div>
                <h2>Field management</h2>
                <p>Coordinate missions, manage field teams, and review collected evidence for {currentProject?.name ?? "this project"}.</p>
              </div>
              {canManage && <div className="field-command-actions">
                <button className="primary-button" onClick={() => { setEditingMission(null); setMissionFormOpen(true); }}><Plus size={15} /> New mission</button>
                <button className="text-button" onClick={() => { setEditingGroup(null); setGroupFormOpen(true); }}><Plus size={15} /> New group</button>
              </div>}
            </section>

            <section className="field-kpis">
              <Metric value={missions.length} label="Total missions" />
              <Metric value={activeMissions.length} label="Active missions" accent />
              <Metric value={fieldUsers.length} label="Field users" />
              <Metric value={userGroups.length} label="Groups" />
              <Metric value={boundaries.length} label="Boundaries" />
            </section>
            <nav className="studio-field-links" aria-label="Field management sections">
              <a href="#field-missions">Missions</a><a href="#field-team">Teams &amp; groups</a><a href="#field-boundaries">Boundaries</a><button type="button" onClick={()=>setActiveTab("library")}>Image evidence</button>
            </nav>

            <section className="field-management-grid">
              <section className="field-panel field-panel--wide" id="field-missions" tabIndex={-1}>
                <div className="field-panel-head field-panel-head--table">
                  <div>
                    <span className="eyebrow">Missions</span>
                    <h3>{missions.length} missions - {inactiveMissions.length} inactive</h3>
                    <small>{missionAssignedUserCount} direct user assignments - {missionAssignedGroupCount} group assignments</small>
                  </div>
                  {canManage && <button className="primary-button" onClick={() => { setEditingMission(null); setMissionFormOpen(true); }}><Plus size={15} /> Add mission</button>}
                </div>
                <div className="mission-table">
                  <div className="mission-table-head">
                    <span>Mission</span><span>Assignment</span><span>Rules</span><span>Status</span><span>Actions</span>
                  </div>
                  {missions.map((m) => {
                    const assignedUsers = parseJsonArray(m.assigned_users);
                    const assignedGroups = parseJsonArray(m.assigned_groups);
                    const config = parseJsonObject(m.config);
                    const boundary = boundaries.find((item) => Number(item.id) === Number(m.boundary_id));
                    const assignedUserNames = assignedUsers.map((id) => users.find((account) => Number(account.id) === Number(id))?.name || `User ${id}`);
                    const assignedGroupNames = assignedGroups.map((id) => userGroups.find((group) => Number(group.id) === Number(id))?.name || `Group ${id}`);
                    return (
                      <article key={m.id} className="mission-row">
                        <div className="mission-main">
                          <strong>{m.name}</strong>
                          <small>{m.description || "No description"}</small>
                          <em>{boundary ? `Boundary: ${boundary.name}` : "No boundary attached"}</em>
                        </div>
                        <div className="mission-tags">
                          <span>{assignedUsers.length} users</span>
                          <span>{assignedGroups.length} groups</span>
                          {(assignedUserNames.length || assignedGroupNames.length) ? <small>{[...assignedUserNames, ...assignedGroupNames].slice(0, 4).join(", ")}{assignedUserNames.length + assignedGroupNames.length > 4 ? "..." : ""}</small> : <small>No one assigned</small>}
                        </div>
                        <div className="mission-tags">
                          <span>{config.photoRequired ? "Photo required" : "Photo optional"}</span>
                          <span>{Number(config.minPhotos) || 0} min photos</span>
                          {config.lamppostCapture && <span>Lamppost capture</span>}
                        </div>
                        <div><span className={`status ${m.status === "active" ? "" : "status--occupied"}`}>{m.status}</span></div>
                        <div className="mission-actions">
                          {canManage ? <>
                            <button onClick={() => { setEditingMission(m); setMissionFormOpen(true); }}>Edit</button>
                            <button className="danger-link" onClick={() => deleteMission(m)}><Trash2 size={13} /> Delete</button>
                          </> : <span className="field-view-only">View only</span>}
                        </div>
                      </article>
                    );
                  })}
                  {!missions.length && <div className="empty-state">No missions created yet.<br />Create a mission and assign field users or groups to start collection work.</div>}
                </div>
              </section>

              <section className="field-panel" id="field-team" tabIndex={-1}>
                <div className="field-panel-head field-panel-head--table">
                  <div><span className="eyebrow">Field Team &amp; Groups</span><h3>{fieldUsers.length} field users - {userGroups.length} groups</h3><small>Group field users to assign missions faster.</small></div>
                  {canManage && <button className="text-button" onClick={() => { setEditingGroup(null); setGroupFormOpen(true); }}><Plus size={15} /> New group</button>}
                </div>
                <div className="field-list field-list--open">
                  <div className="field-section-label">Groups</div>
                  {userGroups.map((g) => (
                    <article key={g.id} className="field-card field-card--interactive">
                      <div className="field-card-head"><strong>{g.name}</strong><span>{g.members?.length ?? 0} members</span></div>
                      <small>{g.description || "No description"}</small>
                      {g.members?.length > 0 && <div className="field-card-members">{g.members.map((m: any) => <span key={m.id}>{m.name}</span>)}</div>}
                      {canManage && <div className="field-card-actions">
                        <button onClick={() => { setEditingGroup(g); setGroupFormOpen(true); }}>Manage members</button>
                        {user?.role === "admin" && <button className="danger-link" onClick={() => deleteGroup(g.id)}><Trash2 size={13} /> Delete</button>}
                      </div>}
                    </article>
                  ))}
                  {!userGroups.length && <div className="empty-state">No groups yet.</div>}
                  <div className="field-section-label">Field Users</div>
                  {fieldUsers.map((u) => (
                    <article key={u.id} className="field-card field-card--interactive">
                      <div className="field-card-head"><strong>{u.name}</strong><span>{u.role}</span></div>
                      <small>{u.email}</small>
                      {user?.role === "admin" && <button className="danger-link remove-field-user" onClick={() => removeUser(u.id)}><Trash2 size={13} /> Remove field user</button>}
                    </article>
                  ))}
                  {!fieldUsers.length && <div className="empty-state">No field users available.</div>}
                </div>
              </section>

              <section className="field-panel" id="field-boundaries" tabIndex={-1}>
                <div className="field-panel-head field-panel-head--table">
                  <div>
                    <span className="eyebrow">Admin Boundaries</span>
                    <h3>{boundaries.length} uploaded</h3>
                    <small>Use boundaries to guide missions by Region, District, Ward, Shehia, Street, Village, or Mtaa.</small>
                  </div>
                  <label className="text-button import-button">
                    <FileUp size={15} /> Upload GeoJSON
                    <input type="file" accept=".geojson,.json" hidden onChange={(event) => event.target.files?.[0] && uploadBoundary(event.target.files[0])} />
                  </label>
                </div>
                <div className="field-list field-list--open">
                  {boundaries.map((b) => (
                    <article key={b.id} className="field-card field-card--interactive">
                      <strong>{b.name}</strong>
                      <small>{b.boundary_type} - Levels: {b.levels?.join(" -> ") || "auto-detected"}</small>
                    </article>
                  ))}
                  {!boundaries.length && <div className="empty-state">No boundaries uploaded yet.<br />Upload a GeoJSON file with administrative attributes.</div>}
                </div>
              </section>
            </section>
          </div>

          {missionFormOpen && (
            <>
              <button className="plan-backdrop" onClick={() => { setMissionFormOpen(false); setEditingMission(null); }} />
              <form className="modal-card asset-form" onSubmit={saveMission}>
                <button type="button" className="close-detail" onClick={() => { setMissionFormOpen(false); setEditingMission(null); }}><X size={17} /></button>
                <span className="eyebrow">{editingMission ? "Edit mission" : "Create mission"}</span>
                <h2>{editingMission ? editingMission.name : "New field mission"}</h2>
                <p className="form-context">Project: {projects.find((project) => project.id === currentProjectId)?.name ?? "Selected project"}</p>
                <div className="mapping-grid">
                  <label><span>Mission name *</span><input name="name" defaultValue={editingMission?.name ?? ""} required /></label>
                  <label><span>Status</span><SearchSelect name="status" defaultValue={editingMission?.status ?? "active"}><option value="active">Active</option><option value="paused">Paused</option><option value="closed">Closed</option></SearchSelect></label>
                  <label><span>Description</span><input name="description" defaultValue={editingMission?.description ?? ""} /></label>
                  <fieldset className="member-picker"><legend>Assign individual field users</legend>{users.filter((u) => u.role === "field_user").map((fieldUser) => <label key={fieldUser.id}><input type="checkbox" name="assignedUsers" value={fieldUser.id} defaultChecked={parseJsonArray(editingMission?.assigned_users).map(Number).includes(Number(fieldUser.id))} /><span>{fieldUser.name}<small>{fieldUser.email}</small></span></label>)}</fieldset>
                  <fieldset className="member-picker"><legend>Assign groups</legend>{userGroups.map((group) => <label key={group.id}><input type="checkbox" name="assignedGroups" value={group.id} defaultChecked={parseJsonArray(editingMission?.assigned_groups).map(Number).includes(Number(group.id))} /><span>{group.name}<small>{group.members?.length ?? 0} members</small></span></label>)}</fieldset>
                  <label><span>Boundary</span><SearchSelect name="boundaryId" defaultValue={editingMission?.boundary_id ?? ""}><option value="">None</option>{boundaries.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</SearchSelect></label>
                  <label><span>Required fields</span><input name="requiredFields" defaultValue={(parseJsonObject(editingMission?.config).requiredFields ?? ["district","street"]).join(",")} /></label>
                  <label><span>Min photos</span><input type="number" name="minPhotos" defaultValue={Number(parseJsonObject(editingMission?.config).minPhotos ?? 1)} min={0} /></label>
                  <label className="checkbox-label"><input type="checkbox" name="photoRequired" defaultChecked={editingMission ? Boolean(parseJsonObject(editingMission?.config).photoRequired) : true} /> Photos required</label>
                  <label className="checkbox-label"><input type="checkbox" name="lamppostCapture" defaultChecked={Boolean(parseJsonObject(editingMission?.config).lamppostCapture)} /> Enable lamppost bulk capture</label>
                </div>
                <div className="asset-form-actions">
                  <button type="button" className="text-button" onClick={() => { setMissionFormOpen(false); setEditingMission(null); }}>Cancel</button>
                  <button className="primary-button" type="submit"><Check size={15} /> {editingMission ? "Save mission" : "Create mission"}</button>
                </div>
              </form>
            </>
          )}

          {groupFormOpen && (
            <>
              <button className="plan-backdrop" onClick={() => { setGroupFormOpen(false); setEditingGroup(null); }} />
              <form className="modal-card group-form" onSubmit={saveGroup}>
                <button type="button" className="close-detail" onClick={() => { setGroupFormOpen(false); setEditingGroup(null); }}><X size={17} /></button>
                <span className="eyebrow">Field team</span>
                <h2>{editingGroup ? "Manage group" : "Create field group"}</h2>
                <label><span>Group name *</span><input name="name" defaultValue={editingGroup?.name ?? ""} required /></label>
                <label><span>Description</span><input name="description" defaultValue={editingGroup?.description ?? ""} /></label>
                <fieldset className="member-picker"><legend>Select field users</legend>{users.filter((u) => u.role === "field_user").map((fieldUser) => <label key={fieldUser.id}><input type="checkbox" name="memberIds" value={fieldUser.id} defaultChecked={Boolean(editingGroup?.members?.some((member: any) => member.id === fieldUser.id))} /><span>{fieldUser.name}<small>{fieldUser.email}</small></span></label>)}</fieldset>
                <button className="primary-button" type="submit"><Check size={15} /> {editingGroup ? "Save group members" : "Create group"}</button>
              </form>
            </>
          )}
        </div>
      )}
      {photoViewerOpen && viewingPhoto && (
        <>
          <button className="plan-backdrop" tabIndex={-1} aria-label="Close photo preview backdrop" onClick={() => { setPhotoViewerOpen(false); setViewingPhoto(null); }} />
          <div className="photo-viewer" role="dialog" aria-modal="true" aria-label="Billboard photo preview" onKeyDown={event=>{
            if(event.key==="Tab"){event.preventDefault();}
            if(event.key==="Escape"){event.stopPropagation();setPhotoViewerOpen(false);setViewingPhoto(null);inventoryDetailRef.current?.querySelector<HTMLButtonElement>(".linked-image-preview")?.focus();}
          }}>
            <button autoFocus className="close-detail" aria-label="Close photo preview" onClick={() => { setPhotoViewerOpen(false); setViewingPhoto(null); inventoryDetailRef.current?.querySelector<HTMLButtonElement>(".linked-image-preview")?.focus(); }}><X size={17} /></button>
            <img decoding="async" loading="lazy" src={viewingPhoto} alt="Billboard media preview" />
          </div>
        </>
      )}
      {assignProjectOpen && (
        <>
          <button className="plan-backdrop" onClick={() => setAssignProjectOpen(false)} />
          <form className="modal-card assign-project-card" onSubmit={assignSelectedToProject}>
            <button type="button" className="close-detail" onClick={() => setAssignProjectOpen(false)}><X size={17} /></button>
            <span className="eyebrow">Project assignment</span>
            <h2>Assign {shortlist.length} selected billboard{shortlist.length === 1 ? "" : "s"}</h2>
            <p className="share-mode-copy">
              The billboard records stay in {projects.find((project) => project.id === currentProjectId)?.name ?? "this project"} and will also appear in the target project map, tracker, flighting, and shared views.
            </p>
            <div className="mapping-grid assign-project-grid">
              <label>
                <span>Existing target project</span>
                <SearchSelect
                  value={assignTargetProjectId}
                  onChange={(event) => {
                    setAssignTargetProjectId(event.target.value);
                    if (event.target.value) setAssignNewProjectName("");
                  }}
                  disabled={assignProjectSaving || Boolean(assignNewProjectName.trim())}
                >
                  <option value="">Select project</option>
                  {projects
                    .filter((project) => project.id !== currentProjectId && project.id !== 0)
                    .map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </SearchSelect>
              </label>
              <label>
                <span>Or create new project</span>
                <input
                  value={assignNewProjectName}
                  onChange={(event) => {
                    setAssignNewProjectName(event.target.value);
                    if (event.target.value.trim()) setAssignTargetProjectId("");
                  }}
                  disabled={assignProjectSaving || Boolean(assignTargetProjectId)}
                  placeholder="New project name"
                />
              </label>
            </div>
            {assignNewProjectName.trim()&&<div className="studio-project-date-fields"><label>Start date<input type="date" name="starts_on" required /></label><label>End date<input type="date" name="ends_on" required /></label></div>}
            <div className="assign-project-summary">
              <strong>{shortlist.length}</strong>
              <span>selected from the current map</span>
            </div>
            <button className="primary-button export-button" type="submit" disabled={assignProjectSaving || !shortlist.length || (!assignTargetProjectId && !assignNewProjectName.trim())}>
              {assignProjectSaving ? "Assigning..." : "Assign billboards"}
            </button>
          </form>
        </>
      )}
      {sharePanelOpen && (
        <>
          <button className="plan-backdrop" onClick={() => setSharePanelOpen(false)} />
          <div className="modal-card share-mode-card">
            <button type="button" className="close-detail" onClick={() => setSharePanelOpen(false)}><X size={17} /></button>
            <span className="eyebrow">Share project map</span>
            <h2>Choose access</h2>
            <p className="share-mode-copy">Select how people with this project link should open the map.</p>
            <div className="share-choice-list">
              <button type="button" className="share-choice-button" onClick={() => copyProjectShare(false)}>
                <strong>Unprotected link</strong>
                <span>Opens the map directly with no login and no secret code.</span>
              </button>
              <button type="button" className="share-choice-button" onClick={() => copyProjectShare(true)}>
                <strong>Protected link</strong>
                <span>Requires the shared secret code before the map opens.</span>
              </button>
            </div>
          </div>
        </>
      )}
      </div>
    </main>
  );
}

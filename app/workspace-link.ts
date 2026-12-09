const workspacePages = [
  "inventory", "all-projects-map", "planner", "dashboard", "inventory-summary",
  "library", "flighting", "tracker", "costs", "field", "operations", "reports", "settings",
] as const;

export type WorkspacePage = typeof workspacePages[number];

export function workspaceLink(page: WorkspacePage, projectId?: number) {
  const params = new URLSearchParams({ view: page });
  if (page !== "settings" && page !== "all-projects-map" && projectId && Number.isSafeInteger(projectId) && projectId > 0) {
    params.set("projectId", String(projectId));
  }
  return `/?${params}`;
}

export function readWorkspaceLink(search: string) {
  const params = new URLSearchParams(search);
  const page = workspacePages.find(value => value === params.get("view"));
  if (!page) return null;
  const projectId = Number(params.get("projectId"));
  return {
    page,
    projectId: Number.isSafeInteger(projectId) && projectId > 0 ? projectId : undefined,
  };
}

export function normalizeWorkspaceLink(value: unknown) {
  if (typeof value !== "string" || !value.startsWith("/?") || value.length > 256) return "";
  const location = readWorkspaceLink(value.slice(1));
  return location ? workspaceLink(location.page, location.projectId) : "";
}

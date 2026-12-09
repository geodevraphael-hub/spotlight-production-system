export const supportCategories = ["Bug", "Access issue", "Request", "Other"] as const;

export const supportStatuses = {
  open: "Open",
  in_progress: "In progress",
  resolved: "Resolved",
} as const;

export type SupportTicket = {
  id: number;
  title: string;
  description: string;
  category: typeof supportCategories[number];
  workspace: string;
  page_link: string;
  status: keyof typeof supportStatuses;
  reporter: string;
  assignee: string | null;
  assignee_id: number | null;
  created_at: number;
};

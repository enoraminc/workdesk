import type { Role } from "./roles";

export const STATUSES = ["open", "in_progress", "on_hold", "done", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABELS: Record<Status, string> = {
  open: "Open",
  in_progress: "In progress",
  on_hold: "On hold",
  done: "Done",
  cancelled: "Cancelled",
};

type Transition = {
  from: Status;
  to: Status;
  /** What the button says. */
  action: string;
  /** Technicians may do this on work orders assigned to them. */
  technician: boolean;
};

/**
 * The whole life of a work order. Anything not listed is refused.
 *
 *   open -> in_progress <-> on_hold        cancelled is final
 *             |      ^
 *             v      | (reopen)
 *             done --+
 */
const TRANSITIONS: readonly Transition[] = [
  { from: "open", to: "in_progress", action: "Start work", technician: true },
  { from: "open", to: "cancelled", action: "Cancel work order", technician: false },
  { from: "in_progress", to: "done", action: "Mark done", technician: true },
  { from: "in_progress", to: "on_hold", action: "Put on hold", technician: true },
  { from: "in_progress", to: "cancelled", action: "Cancel work order", technician: false },
  { from: "on_hold", to: "in_progress", action: "Resume work", technician: true },
  { from: "on_hold", to: "cancelled", action: "Cancel work order", technician: false },
  { from: "done", to: "in_progress", action: "Reopen", technician: false },
];

export function transitionsFrom(status: Status, role: Role): readonly Transition[] {
  return TRANSITIONS.filter((t) => t.from === status && (role !== "technician" || t.technician));
}

/** Finished work orders keep their assignee as a record of who did the work. */
export function canReassign(status: Status): boolean {
  return status !== "done" && status !== "cancelled";
}

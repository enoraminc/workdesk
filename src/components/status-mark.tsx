import { STATUS_LABELS, type Status } from "@/domain/status";

/** The label carries the meaning; the shape and color only repeat it. */
export function StatusMark({ status }: { status: Status }) {
  return <span className={`status status-${status}`}>{STATUS_LABELS[status]}</span>;
}

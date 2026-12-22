import Link from "next/link";
import type { ReactNode } from "react";
import { Moment } from "@/components/dates";
import { ActivityCursor } from "@/domain/input";
import { ROLE_LABELS } from "@/domain/roles";
import { STATUS_LABELS } from "@/domain/status";
import { listActivity, type ActivityEntry } from "@/server/activity";
import { orNotFound, requireOrganization } from "@/server/request";
import { database } from "@/server/runtime";

export const metadata = { title: "Activity" };

export default async function ActivityPage({ params, searchParams }: PageProps<"/o/[orgId]/activity">) {
  const { orgId } = await params;
  const { actor } = await requireOrganization(orgId);
  const { before } = ActivityCursor.parse(await searchParams);
  const { entries, hasMore } = await orNotFound(listActivity(await database(), actor, before));

  return (
    <>
      <h1>Activity</h1>
      <p className="hint">Every change in this organization, newest first. Workdesk has no way to edit or delete an entry.</p>
      <ol className="activity">
        {entries.map((entry) => (
          <li key={entry.id}>
            <Moment at={entry.at} />
            <p>
              <strong>{entry.actor_name}</strong> {describe(entry, orgId)}
            </p>
          </li>
        ))}
      </ol>
      {hasMore && (
        <p>
          <Link href={{ query: { before: entries.at(-1)?.id } }}>Older activity</Link>
        </p>
      )}
    </>
  );
}

function describe(entry: ActivityEntry, orgId: string): ReactNode {
  const order = <Link href={`/o/${orgId}/orders/${entry.subject_id}`}>work order {entry.order_number}</Link>;
  const person = entry.person_name;
  switch (entry.action) {
    case "organization.created":
      return `created ${entry.detail.name}`;
    case "member.added":
      return `added ${person} as ${ROLE_LABELS[entry.detail.role].toLowerCase()}`;
    case "member.role_changed":
      return `changed ${person} from ${ROLE_LABELS[entry.detail.from].toLowerCase()} to ${ROLE_LABELS[entry.detail.to].toLowerCase()}`;
    case "member.removed":
      return `removed ${person}`;
    case "member.left":
      return "left";
    case "member.restored":
      return `added ${person} back`;
    case "work_order.created":
      return (
        <>
          created {order}
          {person && ` for ${person}`}: {entry.detail.title}
        </>
      );
    case "work_order.assigned":
      return person ? <>assigned {order} to {person}</> : <>unassigned {order}</>;
    case "work_order.status_changed":
      return (
        <>
          moved {order} from {STATUS_LABELS[entry.detail.from].toLowerCase()} to{" "}
          {STATUS_LABELS[entry.detail.to].toLowerCase()}
        </>
      );
    case "note.added":
      return <>added a note to {order}</>;
  }
}

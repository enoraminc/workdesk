import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addNoteAction, assignAction, changeStatusAction } from "@/app/actions/work-orders";
import { Day, Moment } from "@/components/dates";
import { ActionForm, SelectField, SubmitButton, TextArea } from "@/components/form";
import { StatusMark } from "@/components/status-mark";
import { Id, PRIORITY_LABELS } from "@/domain/input";
import { can } from "@/domain/roles";
import { canReassign, transitionsFrom } from "@/domain/status";
import { listMembers } from "@/server/organizations";
import { orNotFound, requireOrganization } from "@/server/request";
import { database } from "@/server/runtime";
import { getWorkOrder } from "@/server/work-orders";

export const metadata: Metadata = { title: "Work order" };

export default async function WorkOrderPage({ params }: PageProps<"/o/[orgId]/orders/[orderId]">) {
  const { orgId, orderId } = await params;
  const { actor, organization } = await requireOrganization(orgId);
  if (!Id.safeParse(orderId).success) notFound();
  const db = await database();
  const order = await orNotFound(getWorkOrder(db, actor, orderId));
  const mayAssign = can(organization.role, "work_order.assign") && canReassign(order.status);
  const members = mayAssign ? await listMembers(db, actor) : [];
  const transitions = transitionsFrom(order.status, organization.role).filter(
    (transition) => transition.to !== "in_progress" || order.assignee_id !== null,
  );

  return (
    <>
      <p>
        <Link href={`/o/${orgId}/orders`}>All work orders</Link>
      </p>
      <article className="sheet">
        <header className="order-head">
          <span className="stub">
            <span className="visually-hidden">Number </span>
            {order.number}
          </span>
          <div>
            <h1>{order.title}</h1>
            <StatusMark status={order.status} />
          </div>
        </header>

        <dl className="facts">
          <div>
            <dt>Assigned to</dt>
            <dd>{order.assignee_name ?? "Nobody yet"}</dd>
          </div>
          <div>
            <dt>Priority</dt>
            <dd className={order.priority === "urgent" ? "urgent" : undefined}>{PRIORITY_LABELS[order.priority]}</dd>
          </div>
          <div>
            <dt>{order.overdue ? "Overdue since" : "Due"}</dt>
            <dd className={order.overdue ? "urgent" : undefined}>
              {order.due_on ? <Day date={order.due_on} /> : "No date"}
            </dd>
          </div>
          <div>
            <dt>Location</dt>
            <dd>{order.location || "Not given"}</dd>
          </div>
          <div>
            <dt>Created</dt>
            <dd>
              <Moment at={order.created_at} /> by {order.created_by_name}
            </dd>
          </div>
        </dl>

        {order.description && <p className="prose">{order.description}</p>}

        {transitions.length > 0 && (
          <ActionForm action={changeStatusAction.bind(null, orgId, orderId)} className="buttons">
            {transitions.map(({ to, action }, index) => (
              <SubmitButton key={to} name="to" value={to} className={index === 0 ? "primary" : undefined}>
                {action}
              </SubmitButton>
            ))}
          </ActionForm>
        )}

        {mayAssign && (
          <ActionForm action={assignAction.bind(null, orgId, orderId)} className="inline-form">
            <SelectField
              name="assigneeId"
              label="Assign to"
              defaultValue={order.assignee_id ?? ""}
              options={[
                ...(order.status === "open" ? [{ value: "", label: "Nobody yet" }] : []),
                ...members.map(({ id, name }) => ({ value: id, label: name })),
              ]}
            />
            <SubmitButton>Save</SubmitButton>
          </ActionForm>
        )}
      </article>

      <section aria-labelledby="notes">
        <h2 id="notes">Notes</h2>
        {order.notes.length > 0 ? (
          <ol className="notes">
            {order.notes.map((note) => (
              <li key={note.id}>
                <p className="hint">
                  <strong>{note.author_name}</strong>, <Moment at={note.created_at} />
                </p>
                <p className="prose">{note.body}</p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="hint">No notes yet.</p>
        )}
        <ActionForm action={addNoteAction.bind(null, orgId, orderId)} className="stack">
          <TextArea name="body" label="Add a note" rows={3} maxLength={2000} required />
          <SubmitButton>Add note</SubmitButton>
        </ActionForm>
      </section>
    </>
  );
}

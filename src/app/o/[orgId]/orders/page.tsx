import Link from "next/link";
import { Day } from "@/components/dates";
import { LinkPending } from "@/components/link-pending";
import { StatusMark } from "@/components/status-mark";
import { WorkOrderFilter } from "@/domain/input";
import { can } from "@/domain/roles";
import { STATUS_LABELS, STATUSES } from "@/domain/status";
import { listMembers } from "@/server/organizations";
import { requireOrganization } from "@/server/request";
import { database } from "@/server/runtime";
import { listWorkOrders, type WorkOrderSummary } from "@/server/work-orders";

export const metadata = { title: "Work orders" };

export default async function WorkOrdersPage({ params, searchParams }: PageProps<"/o/[orgId]/orders">) {
  const { orgId } = await params;
  const { actor, organization } = await requireOrganization(orgId);
  const filter = WorkOrderFilter.parse(await searchParams);
  const db = await database();
  const seesEveryone = can(organization.role, "work_order.assign");
  const [{ orders, hasMore }, members] = await Promise.all([
    listWorkOrders(db, actor, filter),
    seesEveryone ? listMembers(db, actor) : [],
  ]);
  const filtered = filter.status !== "unfinished" || !!filter.assignee || !!filter.q || !!filter.before;

  return (
    <>
      <div className="page-head">
        <h1>Work orders</h1>
        {can(organization.role, "work_order.create") && (
          <Link href={`/o/${orgId}/orders/new`} className="button primary">
            New work order
          </Link>
        )}
      </div>

      <search>
        {/* A plain GET form: the filter lives in the URL and can be shared. */}
        <form className="filters">
          <div className="field">
            <label htmlFor="q">Search</label>
            <input id="q" name="q" type="search" maxLength={80} placeholder="Title, place or number" defaultValue={filter.q} />
          </div>
          <details className="more-filters" open={filter.status !== "unfinished" || !!filter.assignee}>
            <summary>More filters</summary>
            <div className="more-filters-body">
          <div className="field">
            <label htmlFor="status">Status</label>
            <select id="status" name="status" defaultValue={filter.status}>
              <option value="unfinished">Unfinished</option>
              {STATUSES.map((status) => (
                <option key={status} value={status}>
                  {STATUS_LABELS[status]}
                </option>
              ))}
              <option value="all">All</option>
            </select>
          </div>
          {seesEveryone && (
            <div className="field">
              <label htmlFor="assignee">Assigned to</label>
              <select id="assignee" name="assignee" defaultValue={filter.assignee ?? ""}>
                <option value="">Anyone</option>
                <option value="none">Nobody yet</option>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
              </select>
            </div>
          )}
            </div>
          </details>
          <button type="submit">Filter</button>
        </form>
      </search>

      {orders.length > 0 ? (
        <ol className="tickets">
          {orders.map((order) => (
            <Ticket key={order.id} order={order} href={`/o/${orgId}/orders/${order.id}`} />
          ))}
        </ol>
      ) : (
        <p className="empty">
          {filtered ? (
            <>
              Nothing matches. <Link href={`/o/${orgId}/orders`}>Clear the filter</Link>
            </>
          ) : seesEveryone ? (
            "No unfinished work orders."
          ) : (
            "Nothing is assigned to you right now."
          )}
        </p>
      )}

      {hasMore && (
        <p>
          <Link href={{ query: definedOnly({ ...filter, before: orders.at(-1)?.number }) }}>Older work orders</Link>
        </p>
      )}
    </>
  );
}

function Ticket({ order, href }: { order: WorkOrderSummary; href: string }) {
  return (
    <li className="ticket">
      <span className="stub">
        <span className="visually-hidden">Number </span>
        {order.number}
      </span>
      <div className="ticket-body">
        <h2>
          <Link href={href}>
            {order.title}
            <LinkPending />
          </Link>
        </h2>
        {order.location && <p className="hint">{order.location}</p>}
      </div>
      <div className="ticket-facts">
        <StatusMark status={order.status} />
        {order.priority === "urgent" && <strong className="urgent">Urgent</strong>}
        <span>{order.assignee_name ?? "Nobody assigned"}</span>
        {order.due_on && (
          <span className={order.overdue ? "urgent" : undefined}>
            {order.overdue ? "Overdue since " : "Due "}
            <Day date={order.due_on} />
          </span>
        )}
      </div>
    </li>
  );
}

/** Next.js would write a missing value into the URL as an empty one. */
function definedOnly(query: Record<string, string | number | undefined>) {
  return Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined));
}

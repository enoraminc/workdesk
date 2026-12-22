import Link from "next/link";
import { NavLink } from "@/components/nav-link";
import { can, ROLE_LABELS } from "@/domain/roles";
import { requireOrganization } from "@/server/request";

export default async function OrganizationLayout({ children, params }: LayoutProps<"/o/[orgId]">) {
  const { orgId } = await params;
  // Shapes the menu only. Every page checks access again for itself, because a
  // layout is not rendered again when moving between its pages.
  const { organization, user } = await requireOrganization(orgId);
  const base = `/o/${orgId}`;
  return (
    <>
      <header className="masthead">
        <div className="masthead-top">
          <p className="organization-name">{organization.name}</p>
          <p className="who">
            <span>
              {user.displayName}, {ROLE_LABELS[organization.role].toLowerCase()}
            </span>
            <Link href="/organizations">Switch</Link>
            <Link href="/account">Account</Link>
          </p>
        </div>
        <nav aria-label="Main">
          <NavLink href={`${base}/orders`}>Work orders</NavLink>
          <NavLink href={`${base}/members`}>People</NavLink>
          {can(organization.role, "activity.read") && <NavLink href={`${base}/activity`}>Activity</NavLink>}
        </nav>
      </header>
      <main id="main">{children}</main>
    </>
  );
}

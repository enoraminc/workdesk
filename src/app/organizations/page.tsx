import Link from "next/link";
import { signOutAction } from "@/app/actions/account";
import { createOrganizationAction } from "@/app/actions/organizations";
import { ActionForm, SubmitButton, TextField } from "@/components/form";
import { PlainPage } from "@/components/page-frame";
import { ROLE_LABELS } from "@/domain/roles";
import { listOrganizations } from "@/server/organizations";
import { requireUser } from "@/server/request";
import { database } from "@/server/runtime";

export const metadata = { title: "Organizations" };

export default async function OrganizationsPage() {
  const user = await requireUser();
  const organizations = await listOrganizations(await database(), user.id);
  return (
    <PlainPage title="Organizations">
      {organizations.length > 0 ? (
        <ul className="choices">
          {organizations.map((organization) => (
            <li key={organization.id}>
              <Link href={`/o/${organization.id}/orders`}>{organization.name}</Link>
              <span className="hint">{ROLE_LABELS[organization.role]}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p>
          You are not in an organization yet. Create one below, or ask an owner to add {user.email}.
        </p>
      )}

      <section aria-labelledby="new-organization">
        <h2 id="new-organization">New organization</h2>
        <ActionForm action={createOrganizationAction} className="stack">
          <TextField name="name" label="Name" maxLength={80} required />
          <SubmitButton>Create organization</SubmitButton>
        </ActionForm>
      </section>

      <div className="page-end">
        <Link href="/account">Your account</Link>
        <ActionForm action={signOutAction}>
          <SubmitButton className="link">Sign out</SubmitButton>
        </ActionForm>
      </div>
    </PlainPage>
  );
}

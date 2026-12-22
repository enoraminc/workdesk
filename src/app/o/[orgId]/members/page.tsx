import { addMemberAction, changeRoleAction, removeMemberAction } from "@/app/actions/organizations";
import { ActionForm, SelectField, SubmitButton, TextField } from "@/components/form";
import { can, ROLE_LABELS, ROLES } from "@/domain/roles";
import { listMembers } from "@/server/organizations";
import { requireOrganization } from "@/server/request";
import { database } from "@/server/runtime";

export const metadata = { title: "People" };

const roleOptions = ROLES.map((value) => ({ value, label: ROLE_LABELS[value] }));

export default async function MembersPage({ params }: PageProps<"/o/[orgId]/members">) {
  const { orgId } = await params;
  const { actor, organization } = await requireOrganization(orgId);
  const members = await listMembers(await database(), actor);
  const manages = can(organization.role, "members.manage");

  return (
    <>
      <h1>People</h1>
      <ul className="members">
        {members.map((member) => (
          <li key={member.id}>
            <p>
              <strong>{member.name}</strong>
              {member.id === actor.userId && " (you)"}
              <br />
              <span className="hint">{member.email}</span>
            </p>
            {manages ? (
              <div className="member-actions">
                <ActionForm action={changeRoleAction.bind(null, orgId)} className="inline-form">
                  <input type="hidden" name="userId" value={member.id} />
                  <SelectField
                    name="role"
                    label={`Role of ${member.name}`}
                    hideLabel
                    defaultValue={member.role}
                    options={roleOptions}
                  />
                  <SubmitButton>
                    Save<span className="visually-hidden"> role of {member.name}</span>
                  </SubmitButton>
                </ActionForm>
                <ActionForm action={removeMemberAction.bind(null, orgId)} className="inline-form">
                  <input type="hidden" name="userId" value={member.id} />
                  <SubmitButton className="link">
                    Remove<span className="visually-hidden"> {member.name}</span>
                  </SubmitButton>
                </ActionForm>
              </div>
            ) : (
              <p>{ROLE_LABELS[member.role]}</p>
            )}
          </li>
        ))}
      </ul>

      {manages && (
        <section aria-labelledby="add-person">
          <h2 id="add-person">Add a person</h2>
          <p className="hint">They need a Workdesk account first.</p>
          <ActionForm action={addMemberAction.bind(null, orgId)} className="inline-form">
            <TextField name="email" label="Email" type="email" autoComplete="off" required />
            <SelectField name="role" label="Role" defaultValue="technician" options={roleOptions} />
            <SubmitButton>Add</SubmitButton>
          </ActionForm>
        </section>
      )}
    </>
  );
}

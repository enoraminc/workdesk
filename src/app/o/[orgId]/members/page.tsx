import { addMemberAction, changeRoleAction, leaveAction, removeMemberAction } from "@/app/actions/organizations";
import { Confirm } from "@/components/confirm";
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
            <div className="member-actions">
              {manages ? (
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
              ) : (
                <p>{ROLE_LABELS[member.role]}</p>
              )}
              {member.id === actor.userId ? (
                <Confirm label="Leave" question={`Leave ${organization.name}? Only an owner can add you back.`}>
                  <ActionForm action={leaveAction.bind(null, orgId)}>
                    <SubmitButton>Yes, leave</SubmitButton>
                  </ActionForm>
                </Confirm>
              ) : (
                manages && (
                  <Confirm
                    label={
                      <>
                        Remove<span className="visually-hidden"> {member.name}</span>
                      </>
                    }
                    question={`Remove ${member.name} from ${organization.name}? They lose access at once.`}
                  >
                    <ActionForm action={removeMemberAction.bind(null, orgId)} replacesForm>
                      <input type="hidden" name="userId" value={member.id} />
                      <SubmitButton>Yes, remove {member.name}</SubmitButton>
                    </ActionForm>
                  </Confirm>
                )
              )}
            </div>
          </li>
        ))}
      </ul>

      {manages && (
        <section aria-labelledby="add-person">
          <h2 id="add-person">Add a person</h2>
          <p className="hint">They need a Workdesk account first. Emails are not verified, so check the name that appears.</p>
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

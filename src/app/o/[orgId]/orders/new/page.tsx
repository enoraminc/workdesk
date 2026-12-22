import Link from "next/link";
import { notFound } from "next/navigation";
import { createWorkOrderAction } from "@/app/actions/work-orders";
import { ActionForm, SelectField, SubmitButton, TextArea, TextField } from "@/components/form";
import { PRIORITIES, PRIORITY_LABELS } from "@/domain/input";
import { can } from "@/domain/roles";
import { listMembers } from "@/server/organizations";
import { requireOrganization } from "@/server/request";
import { database } from "@/server/runtime";

export const metadata = { title: "New work order" };

export default async function NewWorkOrderPage({ params }: PageProps<"/o/[orgId]/orders/new">) {
  const { orgId } = await params;
  const { actor, organization } = await requireOrganization(orgId);
  if (!can(organization.role, "work_order.create")) notFound();
  const members = await listMembers(await database(), actor);

  return (
    <>
      <p>
        <Link href={`/o/${orgId}/orders`}>All work orders</Link>
      </p>
      <h1>New work order</h1>
      <ActionForm action={createWorkOrderAction.bind(null, orgId)} className="stack sheet">
        <TextField name="title" label="Title" hint="What needs doing, in a few words." maxLength={120} required />
        <TextField name="location" label="Location" maxLength={160} />
        <TextArea name="description" label="Description" rows={5} maxLength={4000} />
        <div className="field-row">
          <SelectField
            name="priority"
            label="Priority"
            defaultValue="normal"
            options={PRIORITIES.map((value) => ({ value, label: PRIORITY_LABELS[value] }))}
          />
          <TextField name="dueOn" label="Due date" type="date" />
          <SelectField
            name="assigneeId"
            label="Assign to"
            defaultValue=""
            options={[{ value: "", label: "Nobody yet" }, ...members.map(({ id, name }) => ({ value: id, label: name }))]}
          />
        </div>
        <SubmitButton className="primary">Create work order</SubmitButton>
      </ActionForm>
    </>
  );
}

"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { FormState } from "@/domain/form-state";
import { AssignInput, Id, NoteInput, StatusInput, WorkOrderInput } from "@/domain/input";
import { STATUS_LABELS } from "@/domain/status";
import { handleForm } from "@/server/form";
import { listMembers } from "@/server/organizations";
import { requireOrganization } from "@/server/request";
import { database } from "@/server/runtime";
import { addNote, assignWorkOrder, changeStatus, createWorkOrder } from "@/server/work-orders";

// orgId and orderId are bound on the page but come back from the browser, so
// they are as untrusted as any field. The services and the database check them.

export async function createWorkOrderAction(orgId: string, _: FormState, formData: FormData): Promise<FormState> {
  return handleForm(formData, WorkOrderInput, async (input) => {
    const { actor } = await requireOrganization(orgId);
    redirect(`/o/${orgId}/orders/${await createWorkOrder(await database(), actor, input)}`);
  });
}

export async function assignAction(
  orgId: string,
  orderId: string,
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  return handleForm(formData, AssignInput, async ({ assigneeId }) => {
    const { actor } = await requireOrganization(orgId);
    const db = await database();
    await assignWorkOrder(db, actor, Id.parse(orderId), assigneeId);
    revalidatePath(`/o/${orgId}/orders/${orderId}`);
    const name = (await listMembers(db, actor)).find(({ id }) => id === assigneeId)?.name;
    return { notice: name ? `Assigned to ${name}.` : "Nobody is assigned now." };
  });
}

export async function changeStatusAction(
  orgId: string,
  orderId: string,
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  return handleForm(formData, StatusInput, async ({ to }) => {
    const { actor } = await requireOrganization(orgId);
    const status = await changeStatus(await database(), actor, Id.parse(orderId), to);
    revalidatePath(`/o/${orgId}/orders/${orderId}`);
    return {
      notice:
        status === to
          ? `Status is now: ${STATUS_LABELS[status].toLowerCase()}.`
          : "Reopened. The person who did this work has left, so nobody is assigned.",
    };
  });
}

export async function addNoteAction(
  orgId: string,
  orderId: string,
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  return handleForm(formData, NoteInput, async ({ body }) => {
    const { actor } = await requireOrganization(orgId);
    await addNote(await database(), actor, Id.parse(orderId), body);
    revalidatePath(`/o/${orgId}/orders/${orderId}`);
    return { notice: "Note added." };
  });
}

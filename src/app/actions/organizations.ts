"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { FormState } from "@/domain/form-state";
import { AddMemberInput, ChangeRoleInput, OrganizationInput, RemoveMemberInput } from "@/domain/input";
import { handleForm } from "@/server/form";
import { addMember, changeMemberRole, createOrganization, removeMember } from "@/server/organizations";
import { requireOrganization, requireUser } from "@/server/request";
import { database } from "@/server/runtime";

export async function createOrganizationAction(_: FormState, formData: FormData): Promise<FormState> {
  return handleForm(formData, OrganizationInput, async ({ name }) => {
    const user = await requireUser();
    redirect(`/o/${await createOrganization(await database(), user.id, name)}/orders`);
  });
}

export async function addMemberAction(orgId: string, _: FormState, formData: FormData): Promise<FormState> {
  return handleForm(formData, AddMemberInput, async (input) => {
    const { actor } = await requireOrganization(orgId);
    await addMember(await database(), actor, input);
    revalidatePath(`/o/${orgId}/members`);
    return { notice: `Added ${input.email}.` };
  });
}

export async function changeRoleAction(orgId: string, _: FormState, formData: FormData): Promise<FormState> {
  return handleForm(formData, ChangeRoleInput, async (input) => {
    const { actor } = await requireOrganization(orgId);
    await changeMemberRole(await database(), actor, input);
    revalidatePath(`/o/${orgId}`, "layout");
    return { notice: "Role saved." };
  });
}

export async function removeMemberAction(orgId: string, _: FormState, formData: FormData): Promise<FormState> {
  return handleForm(formData, RemoveMemberInput, async ({ userId }) => {
    const { actor } = await requireOrganization(orgId);
    await removeMember(await database(), actor, userId);
    revalidatePath(`/o/${orgId}/members`);
  });
}

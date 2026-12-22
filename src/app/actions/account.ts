"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { FormState } from "@/domain/form-state";
import { CodeInput, SignInInput, SignUpInput } from "@/domain/input";
import {
  confirmTotp,
  disableTotp,
  signIn,
  signUp,
  startTotp,
  submitSignInCode,
} from "@/server/auth/accounts";
import { createSession, endOtherSessions, endSession } from "@/server/auth/sessions";
import { handleForm } from "@/server/form";
import { clearToken, clientAddress, readToken, requireUser, setToken } from "@/server/request";
import { config, database } from "@/server/runtime";

const NoInput = z.object({});

export async function signUpAction(_: FormState, formData: FormData): Promise<FormState> {
  return handleForm(formData, SignUpInput, async (input) => {
    const db = await database();
    const { userId } = await signUp(db, input, await clientAddress());
    await startSession(await createSession(db, userId, "active"));
    redirect("/organizations");
  });
}

export async function signInAction(_: FormState, formData: FormData): Promise<FormState> {
  return handleForm(formData, SignInInput, async (input) => {
    const { token, needsCode } = await signIn(await database(), input, await clientAddress());
    if (needsCode) {
      await setToken("awaiting_code", token);
      redirect("/sign-in/code");
    }
    await startSession(token);
    redirect("/");
  });
}

export async function submitCodeAction(_: FormState, formData: FormData): Promise<FormState> {
  return handleForm(formData, CodeInput, async ({ code }) => {
    const pending = await readToken("awaiting_code");
    if (!pending) redirect("/sign-in");
    const token = await submitSignInCode(await database(), config().encryptionKey, pending, code);
    await clearToken("awaiting_code");
    await startSession(token);
    redirect("/");
  });
}

export async function signOutAction(_: FormState, formData: FormData): Promise<FormState> {
  return handleForm(formData, NoInput, async () => {
    const token = await readToken("active");
    if (token) await endSession(await database(), token);
    await clearToken("active");
    redirect("/sign-in");
  });
}

export async function endOtherSessionsAction(_: FormState, formData: FormData): Promise<FormState> {
  return handleForm(formData, NoInput, async () => {
    const user = await requireUser();
    const ended = await endOtherSessions(await database(), user.id, (await readToken("active")) ?? "");
    return { notice: ended === 0 ? "You were not signed in anywhere else." : "Signed out everywhere else." };
  });
}

export async function startTotpAction(_: FormState, formData: FormData): Promise<FormState> {
  return handleForm(formData, NoInput, async () => {
    const user = await requireUser();
    await startTotp(await database(), config().encryptionKey, user.id);
    revalidatePath("/account");
  });
}

export async function confirmTotpAction(_: FormState, formData: FormData): Promise<FormState> {
  return handleForm(formData, CodeInput, async ({ code }) => {
    const user = await requireUser();
    const sessionToken = (await readToken("active")) ?? "";
    await confirmTotp(await database(), config().encryptionKey, { userId: user.id, sessionToken, code });
    revalidatePath("/account");
  });
}

export async function disableTotpAction(_: FormState, formData: FormData): Promise<FormState> {
  return handleForm(formData, CodeInput, async ({ code }) => {
    const user = await requireUser();
    await disableTotp(await database(), config().encryptionKey, { userId: user.id, code });
    revalidatePath("/account");
  });
}

/** Ends whatever session this browser had before, then switches to the new one. */
async function startSession(token: string): Promise<void> {
  const previous = await readToken("active");
  if (previous) await endSession(await database(), previous);
  await setToken("active", token);
}

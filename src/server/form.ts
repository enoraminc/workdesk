import "server-only";
import { unstable_rethrow } from "next/navigation";
import type { z } from "zod";
import type { FormState } from "@/domain/form-state";
import { AppError, toAppError } from "./errors";
import { assertSameOrigin } from "./request";

/**
 * Runs one form submission: checks where it came from, validates it, and turns
 * expected failures into messages. Anything unexpected is logged here and shown
 * without details.
 */
export async function handleForm<S extends z.ZodType>(
  formData: FormData,
  schema: S,
  work: (input: z.output<S>) => Promise<FormState | void>,
): Promise<FormState> {
  let fields: Record<string, string> = {};
  try {
    await assertSameOrigin();
    // The types say FormData, but the request is written by the browser's user.
    if (!((formData as unknown) instanceof FormData)) {
      throw new AppError("invalid", "This form was not sent correctly. Reload the page and try again.");
    }
    fields = textFields(formData);
    const parsed = schema.safeParse(fields);
    if (!parsed.success) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) fieldErrors[String(issue.path[0])] ??= issue.message;
      return { error: "Check the highlighted fields.", fieldErrors, values: withoutSecrets(fields) };
    }
    return (await work(parsed.data)) ?? {};
  } catch (error) {
    unstable_rethrow(error); // redirect() and notFound() work by throwing
    const expected = toAppError(error);
    if (!expected) console.error("Form submission failed:", error);
    return {
      error: expected?.message ?? "Something went wrong and nothing was saved. Please try again.",
      values: withoutSecrets(fields),
    };
  }
}

function textFields(formData: FormData): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [name, value] of formData) if (typeof value === "string") fields[name] = value;
  return fields;
}

/** What was typed goes back into the form, except what should not travel twice. */
function withoutSecrets(fields: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(fields).filter(([name]) => !/password|code/i.test(name)));
}

import "server-only";
import { unstable_rethrow } from "next/navigation";
import type { z } from "zod";
import type { FormState } from "@/domain/form-state";
import { toAppError } from "./errors";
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
  const fields = Object.fromEntries([...formData].filter(([, value]) => typeof value === "string")) as Record<
    string,
    string
  >;
  try {
    await assertSameOrigin();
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

/** What was typed goes back into the form, except what should not travel twice. */
function withoutSecrets({ password: _password, code: _code, ...rest }: Record<string, string>) {
  return rest;
}

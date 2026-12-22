export type AppErrorKind =
  | "invalid"
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited";

/** An error whose message is safe and useful to show to the person using the app. */
export class AppError extends Error {
  override readonly name = "AppError";
  constructor(
    readonly kind: AppErrorKind,
    message: string,
  ) {
    super(message);
  }
}

// Codes starting with WD are raised by the triggers in db/migrations.
const DATABASE_ERRORS: Record<string, [AppErrorKind, string]> = {
  "42501": ["forbidden", "You do not have permission to do that."],
  "23503": ["invalid", "That refers to something that does not exist in this organization."],
  WD001: ["conflict", "An organization needs at least one owner."],
  WD002: ["conflict", "Reassign this person's unfinished work orders first."],
  WD003: ["conflict", "That person is no longer a member."],
};

/** Turns an expected failure into an AppError. Returns undefined for a real bug. */
export function toAppError(error: unknown): AppError | undefined {
  if (error instanceof AppError) return error;
  const known = DATABASE_ERRORS[databaseErrorCode(error) ?? ""];
  return known && new AppError(...known);
}

export function databaseErrorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

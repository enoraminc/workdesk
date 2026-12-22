import { z } from "zod";
import { ROLES } from "./roles";
import { STATUSES } from "./status";

// The shape of everything that arrives from a browser. Nothing reaches a
// service without passing one of these.

export const PRIORITIES = ["low", "normal", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const PRIORITY_LABELS: Record<Priority, string> = {
  low: "Low",
  normal: "Normal",
  urgent: "Urgent",
};

/** Postgres text cannot hold a NUL character, and nobody types one. */
const storable = (value: string) => !value.includes("\0");
const NOT_STORABLE = "Contains a character that cannot be saved.";

const text = (label: string, max: number) =>
  z
    .string()
    .trim()
    .refine(storable, NOT_STORABLE)
    .min(1, `${label} is required.`)
    .max(max, `${label} can be at most ${max} characters.`);

const optionalText = (label: string, max: number) =>
  z
    .string()
    .trim()
    .refine(storable, NOT_STORABLE)
    .max(max, `${label} can be at most ${max} characters.`)
    .default("");

/** A form field that is empty when nothing is chosen. */
const blankAsNull = <S extends z.ZodType>(schema: S) =>
  z.preprocess((value) => (value === "" || value === undefined ? null : value), schema.nullable());

export const Id = z.uuid();

const Email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email("Enter an email address, like name@example.com."));

const NewPassword = z
  .string()
  .min(12, "Use at least 12 characters.")
  .max(200, "Use at most 200 characters.");
const ExistingPassword = z.string().min(1, "Enter your password.").max(200, "Use at most 200 characters.");

export const SignUpInput = z.object({
  displayName: text("Name", 80),
  email: Email,
  password: NewPassword,
});

export const SignInInput = z.object({
  email: Email,
  password: ExistingPassword,
});

export const ConfirmPasswordInput = z.object({ currentPassword: ExistingPassword });
export const ChangePasswordInput = z.object({ currentPassword: ExistingPassword, newPassword: NewPassword });

export const CodeInput = z.object({
  code: z
    .string()
    .transform((value) => value.replaceAll(/\s/g, ""))
    .pipe(z.string().regex(/^\d{6}$/, "Enter the 6 digits from your app.")),
});

export const OrganizationInput = z.object({ name: text("Name", 80) });

export const WorkOrderInput = z.object({
  title: text("Title", 120),
  description: optionalText("Description", 4000),
  location: optionalText("Location", 160),
  priority: z.enum(PRIORITIES),
  dueOn: blankAsNull(
    z.iso
      .date("Enter a valid date.")
      .refine((day) => day >= "2000-01-01" && day <= "2100-12-31", "Enter a date between 2000 and 2100."),
  ),
  assigneeId: blankAsNull(Id),
});
export type WorkOrderInput = z.output<typeof WorkOrderInput>;

export const AssignInput = z.object({ assigneeId: blankAsNull(Id) });
export const StatusInput = z.object({ to: z.enum(STATUSES) });
export const NoteInput = z.object({ body: text("Note", 2000) });

export const AddMemberInput = z.object({ email: Email, role: z.enum(ROLES) });
export const ChangeRoleInput = z.object({ userId: Id, role: z.enum(ROLES) });
export const RemoveMemberInput = z.object({ userId: Id });

/** The list filter comes from the URL, so bad values are ignored, not errors. */
export const WorkOrderFilter = z.object({
  status: z.enum(["unfinished", ...STATUSES, "all"]).catch("unfinished"),
  assignee: z.union([Id, z.literal("none")]).optional().catch(undefined),
  q: z.string().trim().max(80).refine(storable).optional().catch(undefined),
  before: z.coerce.number().int().positive().max(2 ** 31 - 1).optional().catch(undefined),
});
export type WorkOrderFilter = z.output<typeof WorkOrderFilter>;

export const ActivityCursor = z.object({
  before: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional().catch(undefined),
});

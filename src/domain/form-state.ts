/** What a form action tells the form that called it. */
export type FormState = {
  error?: string;
  fieldErrors?: Record<string, string>;
  /** Confirms something that is not otherwise visible on the page. */
  notice?: string;
  /** What was typed, so that a failed submission does not empty the form. */
  values?: Record<string, string>;
};

export function textFields(formData: FormData): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [name, value] of formData) if (typeof value === "string") fields[name] = value;
  return fields;
}

/** What was typed goes back into the form, except what should not end up in the page's HTML. */
export function withoutSecrets(fields: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(fields).filter(([name]) => !/password|code/i.test(name)));
}

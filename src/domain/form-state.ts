/** What a form action tells the form that called it. */
export type FormState = {
  error?: string;
  fieldErrors?: Record<string, string>;
  /** Confirms something that is not otherwise visible on the page. */
  notice?: string;
  /** What was typed, so that a failed submission does not empty the form. */
  values?: Record<string, string>;
};

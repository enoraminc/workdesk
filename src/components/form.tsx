"use client";

import { unstable_rethrow } from "next/navigation";
import {
  createContext,
  useActionState,
  useContext,
  useId,
  useState,
  useTransition,
  type ComponentProps,
  type ReactNode,
  type SubmitEvent,
} from "react";
import { requestFormReset } from "react-dom";
import type { FormState } from "@/domain/form-state";
import { useNotice } from "./notice";

const FormContext = createContext<{ state: FormState; pending: boolean }>({ state: {}, pending: false });

/**
 * A form for a server action. It hands field errors and earlier input to the
 * fields inside it.
 *
 * Without JavaScript the browser posts the form and the server renders the
 * result. With it, onSubmit takes over: the fields keep what they hold when a
 * request fails, and the result is announced even if the form itself disappears.
 */
export function ActionForm({
  action,
  className,
  replacesForm,
  children,
}: {
  action: (state: FormState, formData: FormData) => Promise<FormState>;
  className?: string;
  /** Success removes this form, so keyboard focus has to go somewhere else. */
  replacesForm?: boolean;
  children: ReactNode;
}) {
  const [serverState, formAction] = useActionState(action, {});
  const [clientState, setClientState] = useState<FormState>();
  const [pending, startTransition] = useTransition();
  const notice = useNotice();
  const state = clientState ?? serverState;

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const formData = new FormData(form, event.nativeEvent.submitter);
    notice.show("");
    startTransition(async () => {
      let result: FormState;
      try {
        result = await action(state, formData);
      } catch (error) {
        unstable_rethrow(error); // a redirect or "not found" arrives as an error
        result = {
          error: "Could not reach the server. What you typed is still here. Reload to see if it was saved.",
        };
      }
      startTransition(() => {
        // The fields are still on the page, perhaps edited since. The values that
        // come back are only older copies, and as new defaults they would replace
        // what a select shows now. So after a failure the defaults stay the same.
        setClientState(result.error ? { ...result, values: state.values } : result);
        if (result.error) return;
        requestFormReset(form);
        if (result.notice) notice.show(result.notice);
        if (replacesForm) notice.focusHeading();
      });
    });
  }

  return (
    <form action={formAction} onSubmit={submit} className={className}>
      <FormContext value={{ state, pending }}>{children}</FormContext>
      {state.error && (
        <p role="alert" className="message message-error">
          {state.error}
        </p>
      )}
      {serverState.notice && <p className="message">{serverState.notice}</p>}
    </form>
  );
}

type FieldProps = { name: string; label: string; hint?: string; hideLabel?: boolean };

function useField({ name, label, hint, hideLabel }: FieldProps) {
  const id = useId();
  const { fieldErrors, values } = useContext(FormContext).state;
  const error = fieldErrors?.[name];
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
  return {
    typed: values?.[name],
    control: {
      id,
      name,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": described || undefined,
    },
    wrap: (control: ReactNode) => (
      <div className="field">
        <label htmlFor={id} className={hideLabel ? "visually-hidden" : undefined}>
          {label}
        </label>
        {hint && (
          <p id={`${id}-hint`} className="hint">
            {hint}
          </p>
        )}
        {control}
        {error && (
          <p id={`${id}-error`} className="field-error">
            {error}
          </p>
        )}
      </div>
    ),
  };
}

export function TextField({ name, label, hint, hideLabel, ...input }: FieldProps & ComponentProps<"input">) {
  const field = useField({ name, label, ...(hint && { hint }), ...(hideLabel && { hideLabel }) });
  return field.wrap(<input {...input} {...field.control} defaultValue={field.typed ?? input.defaultValue} />);
}

export function TextArea({ name, label, hint, hideLabel, ...input }: FieldProps & ComponentProps<"textarea">) {
  const field = useField({ name, label, ...(hint && { hint }), ...(hideLabel && { hideLabel }) });
  return field.wrap(<textarea {...input} {...field.control} defaultValue={field.typed ?? input.defaultValue} />);
}

export function SelectField({
  name,
  label,
  hint,
  hideLabel,
  options,
  ...input
}: FieldProps & ComponentProps<"select"> & { options: { value: string; label: string }[] }) {
  const field = useField({ name, label, ...(hint && { hint }), ...(hideLabel && { hideLabel }) });
  const selected = field.typed ?? input.defaultValue;
  return field.wrap(
    // React ignores a new default on a select that is already there, so the key
    // makes a new one. Only a page with newer data may change the default.
    <select key={String(selected)} {...input} {...field.control} defaultValue={selected}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>,
  );
}

export function SubmitButton({ children, ...button }: ComponentProps<"button">) {
  const { pending } = useContext(FormContext);
  // aria-disabled rather than disabled, so keyboard focus is not lost. The form
  // ignores a second submit while the first is on its way.
  return (
    <button type="submit" {...button} aria-disabled={pending || undefined}>
      {children}
    </button>
  );
}

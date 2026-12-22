"use client";

import { createContext, useActionState, useContext, useId, type ComponentProps, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import type { FormState } from "@/domain/form-state";

const FormContext = createContext<FormState>({});

/**
 * A form for a server action. It shows the action's messages, and hands field
 * errors and earlier input to the fields inside it. Works without JavaScript.
 */
export function ActionForm({
  action,
  className,
  children,
}: {
  action: (state: FormState, formData: FormData) => Promise<FormState>;
  className?: string;
  children: ReactNode;
}) {
  const [state, submit] = useActionState(action, {});
  return (
    <form action={submit} className={className}>
      <FormContext value={state}>{children}</FormContext>
      {state.error && (
        <p role="alert" className="message message-error">
          {state.error}
        </p>
      )}
      {state.notice && (
        <p role="status" className="message">
          {state.notice}
        </p>
      )}
    </form>
  );
}

type FieldProps = { name: string; label: string; hint?: string; hideLabel?: boolean };

function useField({ name, label, hint, hideLabel }: FieldProps) {
  const id = useId();
  const { fieldErrors, values } = useContext(FormContext);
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
    // The key makes React apply a new default after the form has been reset.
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
  const { pending } = useFormStatus();
  // aria-disabled rather than disabled, so keyboard focus is not lost.
  return (
    <button
      type="submit"
      {...button}
      aria-disabled={pending || undefined}
      onClick={(event) => pending && event.preventDefault()}
    >
      {children}
    </button>
  );
}

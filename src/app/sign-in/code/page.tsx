import Link from "next/link";
import { redirect } from "next/navigation";
import { submitCodeAction } from "@/app/actions/account";
import { ActionForm, SubmitButton, TextField } from "@/components/form";
import { PlainPage } from "@/components/page-frame";
import { readToken } from "@/server/request";

export const metadata = { title: "Two-factor code" };

export default async function CodePage() {
  if (!(await readToken("awaiting_code"))) redirect("/sign-in");
  return (
    <PlainPage title="Enter your code">
      <p>Open your authenticator app and type the 6-digit code for Workdesk.</p>
      <ActionForm action={submitCodeAction} className="stack">
        <TextField name="code" label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required />
        <SubmitButton className="primary">Continue</SubmitButton>
      </ActionForm>
      <p>
        <Link href="/sign-in">Start again</Link>
      </p>
    </PlainPage>
  );
}

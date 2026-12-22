import Link from "next/link";
import { redirect } from "next/navigation";
import { signInAction } from "@/app/actions/account";
import { ActionForm, SubmitButton, TextField } from "@/components/form";
import { PlainPage } from "@/components/page-frame";
import { currentUser } from "@/server/request";
import { config } from "@/server/runtime";

export const metadata = { title: "Sign in" };

export default async function SignInPage() {
  if (await currentUser()) redirect("/");
  return (
    <PlainPage title="Sign in">
      <ActionForm action={signInAction} className="stack">
        <TextField name="email" label="Email" type="email" autoComplete="username" required />
        <TextField name="password" label="Password" type="password" autoComplete="current-password" required />
        <SubmitButton className="primary">Sign in</SubmitButton>
      </ActionForm>
      <p>
        New here? <Link href="/sign-up">Create an account</Link>
      </p>
      {!config().production && (
        <p className="hint">
          Demo data: sign in as olivia@example.com with the password from the README.
        </p>
      )}
    </PlainPage>
  );
}

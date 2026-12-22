import Link from "next/link";
import { redirect } from "next/navigation";
import { signUpAction } from "@/app/actions/account";
import { ActionForm, SubmitButton, TextField } from "@/components/form";
import { PlainPage } from "@/components/page-frame";
import { currentUser } from "@/server/request";

export const metadata = { title: "Create an account" };

export default async function SignUpPage() {
  if (await currentUser()) redirect("/");
  return (
    <PlainPage title="Create an account">
      <ActionForm action={signUpAction} className="stack">
        <TextField name="displayName" label="Your name" autoComplete="name" maxLength={80} required />
        <TextField name="email" label="Email" type="email" autoComplete="username" required />
        <TextField
          name="password"
          label="Password"
          hint="At least 12 characters. A few unrelated words work well."
          type="password"
          autoComplete="new-password"
          minLength={12}
          required
        />
        <SubmitButton className="primary">Create account</SubmitButton>
      </ActionForm>
      <p>
        Already have one? <Link href="/sign-in">Sign in</Link>
      </p>
    </PlainPage>
  );
}

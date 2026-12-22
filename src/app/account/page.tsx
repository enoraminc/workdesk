import Link from "next/link";
import {
  cancelTotpSetupAction,
  changePasswordAction,
  confirmTotpAction,
  disableTotpAction,
  endOtherSessionsAction,
  signOutAction,
  startTotpAction,
} from "@/app/actions/account";
import { ActionForm, SubmitButton, TextField } from "@/components/form";
import { PlainPage } from "@/components/page-frame";
import { totpState } from "@/server/auth/accounts";
import { otpauthUri, toBase32 } from "@/server/auth/totp";
import { requireUser } from "@/server/request";
import { config, database } from "@/server/runtime";

export const metadata = { title: "Your account" };

export default async function AccountPage() {
  const user = await requireUser();
  const totp = await totpState(await database(), config().encryptionKey, user.id);
  const code = (
    <TextField name="code" label="Code from the app" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required />
  );

  return (
    <PlainPage title="Your account">
      <p>
        {user.displayName}
        <br />
        <span className="hint">{user.email}</span>
      </p>

      <section aria-labelledby="two-factor">
        <h2 id="two-factor">Two-factor sign-in</h2>
        {totp.status === "off" && (
          <ActionForm action={startTotpAction} className="stack" replacesForm>
            <p>Off. Turn it on to need a code from your phone as well as your password.</p>
            <TextField
              name="currentPassword"
              label="Your password"
              type="password"
              autoComplete="current-password"
              required
            />
            <SubmitButton>Set up</SubmitButton>
          </ActionForm>
        )}
        {totp.status === "pending" && (
          <>
          <ActionForm action={confirmTotpAction} className="stack" replacesForm>
            <p>Add this key to your authenticator app, then enter the code it shows. It is not on until you do.</p>
            <p>
              <code className="secret">{toBase32(totp.secret).match(/.{1,4}/g)?.join(" ")}</code>
            </p>
            <p>
              <a href={otpauthUri(totp.secret, user.email)}>Open in an app on this device</a>
            </p>
            {code}
            <SubmitButton className="primary">Turn on</SubmitButton>
          </ActionForm>
          <ActionForm action={cancelTotpSetupAction} replacesForm>
            <SubmitButton className="link">Cancel set-up</SubmitButton>
          </ActionForm>
          </>
        )}
        {totp.status === "on" && (
          <ActionForm action={disableTotpAction} className="stack" replacesForm>
            <p>On. To turn it off, enter a current code.</p>
            {code}
            <SubmitButton>Turn off</SubmitButton>
          </ActionForm>
        )}
      </section>

      <section aria-labelledby="password">
        <h2 id="password">Password</h2>
        <ActionForm action={changePasswordAction} className="stack">
          <TextField
            name="currentPassword"
            label="Current password"
            type="password"
            autoComplete="current-password"
            required
          />
          <TextField
            name="newPassword"
            label="New password"
            hint="At least 12 characters. Other devices will be signed out."
            type="password"
            autoComplete="new-password"
            minLength={12}
            required
          />
          <SubmitButton>Change password</SubmitButton>
        </ActionForm>
      </section>

      <section aria-labelledby="sessions">
        <h2 id="sessions">Other devices</h2>
        <ActionForm action={endOtherSessionsAction} className="stack">
          <p>Lost a phone, or used a shared computer? This leaves only this browser signed in.</p>
          <SubmitButton>Sign out everywhere else</SubmitButton>
        </ActionForm>
      </section>

      <div className="page-end">
        <Link href="/">Back to work orders</Link>
        <ActionForm action={signOutAction}>
          <SubmitButton className="link">Sign out</SubmitButton>
        </ActionForm>
      </div>
    </PlainPage>
  );
}

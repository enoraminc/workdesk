import { expect, test } from "@playwright/test";
import { signIn } from "./people";

test("a form posted from another site is refused", async ({ request }) => {
  for (const headers of [{ Origin: "https://evil.example.com" }, {}]) {
    const response = await request.post("/sign-in", { headers, form: { email: "olivia@example.com" } });
    expect(response.status()).toBe(403);
  }
});

test("pages arrive with their protections, and scripts cannot read the session", async ({ page, request }) => {
  const nonces = new Set<string>();
  for (let i = 0; i < 2; i++) {
    const response = await request.get("/sign-in");
    const headers = response.headers();
    const nonce = /'nonce-([^']+)'/.exec(headers["content-security-policy"] ?? "")?.[1];
    expect(nonce).toBeTruthy();
    expect(await response.text()).toContain(`nonce="${nonce}"`);
    nonces.add(nonce!);
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");
  }
  expect(nonces.size).toBe(2);

  await signIn(page, "olivia");
  const session = (await page.context().cookies()).find(({ name }) => name === "workdesk-session");
  expect(session).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
  expect(await page.evaluate(() => document.cookie)).toBe("");
});

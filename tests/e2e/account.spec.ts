import { expect, test } from "@playwright/test";
import { notice, scriptsReady, signIn } from "./people";

test("a new person joins, changes their password, and leaves", async ({ browser, baseURL }) => {
  const open = async () => (await browser.newContext({ baseURL: baseURL! })).newPage();
  const person = await open();
  await person.goto("/sign-up");
  await person.getByLabel("Name").fill("Nora Field");
  await person.getByLabel("Email").fill("nora@example.com");
  await person.getByLabel("Password").fill("the first passphrase");
  await person.getByRole("button", { name: "Create account" }).click();
  await expect(person).toHaveURL(/organizations/);

  const owner = await open();
  await signIn(owner, "olivia");
  await owner.getByRole("link", { name: "People" }).click();
  await owner.getByLabel("Email").fill("nora@example.com");
  await owner.getByRole("button", { name: "Add" }).click();
  await expect(notice(owner)).toContainText("Added Nora Field");

  await person.goto("/account");
  await person.getByLabel("Current password").fill("a wrong passphrase");
  await person.getByLabel("New password").fill("the second passphrase");
  await person.getByRole("button", { name: "Change password" }).click();
  await expect(person.getByText("Your current password is incorrect.")).toBeVisible();
  await person.getByLabel("Current password").fill("the first passphrase");
  await person.getByLabel("New password").fill("the second passphrase");
  await person.getByRole("button", { name: "Change password" }).click();
  await expect(notice(person)).toHaveText("Password changed. Other devices are signed out.");

  await person.goto("/organizations");
  await person.getByRole("link", { name: /Lakeside/ }).click();
  await person.getByRole("link", { name: "People" }).click();
  await expect(person.getByRole("button", { name: /Save/ })).toHaveCount(0);
  await person.locator("summary", { hasText: "Leave" }).click();
  await person.getByRole("button", { name: "Yes, leave" }).click();
  await expect(person).toHaveURL(/organizations/);
  await expect(person.getByText("Lakeside")).toBeHidden();
});

test("typed passwords stay out of the page's HTML after a lost connection", async ({ page, context }) => {
  await signIn(page, "tessa");
  await page.goto("/account");
  await scriptsReady(page);
  const [current, next] = [page.getByLabel("Current password"), page.getByLabel("New password")];
  await current.fill("typed-current-passphrase");
  await next.fill("typed-new-passphrase");
  await context.setOffline(true);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Could not reach the server.")).toBeVisible();
  await expect(current).toHaveValue("typed-current-passphrase");
  await expect(next).toHaveValue("typed-new-passphrase");
  const html = await page.content();
  expect(html).toContain("Could not reach the server.");
  expect(html).not.toContain("typed-current-passphrase");
  expect(html).not.toContain("typed-new-passphrase");
});

test("changing the password calls off an unfinished two-factor set-up", async ({ browser, baseURL }) => {
  const page = await (await browser.newContext({ baseURL: baseURL! })).newPage();
  await page.goto("/sign-up");
  await page.getByLabel("Name").fill("Ivo Marsh");
  await page.getByLabel("Email").fill("ivo@example.com");
  await page.getByLabel("Password").fill("the first passphrase");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/organizations/);
  await page.goto("/account");
  await scriptsReady(page);
  await page.getByLabel("Your password").fill("the first passphrase");
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(page.getByRole("button", { name: "Turn on" })).toBeVisible();
  await page.getByLabel("Current password").fill("the first passphrase");
  await page.getByLabel("New password").fill("the second passphrase");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(notice(page)).toContainText("Password changed.");
  await expect(page.getByRole("button", { name: "Turn on" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Set up" })).toBeVisible();
});

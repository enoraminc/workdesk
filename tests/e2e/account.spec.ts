import { expect, test } from "@playwright/test";
import { notice, signIn } from "./people";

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

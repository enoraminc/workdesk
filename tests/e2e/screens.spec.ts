import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { urlFor } from "./database";
import { createOrder, notice, signIn } from "./people";

test("cancelling asks first, from the keyboard, and is never the suggested step", async ({ page }) => {
  await signIn(page, "marcus");
  await createOrder(page, "Cancel me");
  await expect(page.locator("button.primary")).toHaveText("Assign");
  const question = page.getByText("cannot be opened again");
  await expect(question).toBeHidden();

  await page.locator("summary", { hasText: "Cancel work order" }).focus();
  await page.keyboard.press("Enter");
  await expect(question).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /^Yes, cancel/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(notice(page)).toHaveText("Status is now: cancelled.");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
});

test("a message never hides the question that comes after it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "marcus");
  await createOrder(page, "Covered");
  await page.getByLabel("Assign to").selectOption({ label: "Tessa Quinn" });
  await page.getByRole("button", { name: "Assign" }).click();
  await expect(notice(page)).toHaveText("Assigned to Tessa Quinn.");
  await page.locator("summary", { hasText: "Cancel work order" }).click();
  await expect(notice(page)).toBeEmpty();
});

test("without JavaScript, signing in and cancelling still work", async ({ browser, baseURL }) => {
  const page = await (await browser.newContext({ baseURL: baseURL!, javaScriptEnabled: false })).newPage();
  await signIn(page, "marcus");
  await createOrder(page, "Cancel me plainly");
  await page.locator("summary", { hasText: "Cancel work order" }).click();
  await page.getByRole("button", { name: /^Yes, cancel/ }).click();
  await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
});

test("removing a person asks first and says who was removed", async ({ page }) => {
  await signIn(page, "olivia");
  await page.getByRole("link", { name: "People" }).click();
  await page.getByLabel("Email").fill("priya@example.com");
  await page.getByRole("button", { name: "Add" }).click();
  await expect(notice(page)).toContainText("Added Priya Nair, whose account was created on");
  await page.locator("summary", { hasText: "Remove Priya Nair" }).click();
  await page.getByRole("button", { name: "Yes, remove Priya Nair" }).click();
  await expect(notice(page)).toHaveText("Removed Priya Nair.");
  await expect(page.getByText("priya@example.com")).toBeHidden();
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
});

test("a lost connection does not lose what was typed", async ({ page, context }) => {
  await signIn(page, "marcus");
  await createOrder(page, "Offline");
  const note = page.getByLabel("Add a note");
  await note.fill("Typed in a basement");
  await context.setOffline(true);
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Could not reach the server" })).toBeVisible();
  await expect(note).toHaveValue("Typed in a basement");
  await context.setOffline(false);
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(notice(page)).toHaveText("Note added.");
});

test("choices survive a refused form and then a lost connection", async ({ page, context }) => {
  await signIn(page, "marcus");
  await page.getByRole("link", { name: "New work order" }).click();
  const create = page.getByRole("button", { name: "Create work order" });
  await page.getByLabel("Title").fill(" ");
  await page.getByLabel("Priority").selectOption({ label: "Urgent" });
  await page.getByLabel("Assign to").selectOption({ label: "Tessa Quinn" });
  await create.click();
  await expect(page.getByText("Check the highlighted fields.")).toBeVisible();

  await page.getByLabel("Title").fill("Gas leak");
  await context.setOffline(true);
  await create.click();
  await expect(page.getByRole("alert").filter({ hasText: "What you typed is still here" })).toBeVisible();
  await expect(page.getByLabel("Title")).toHaveValue("Gas leak");
  await expect(page.getByLabel("Priority").locator("option:checked")).toHaveText("Urgent");
  await expect(page.getByLabel("Assign to").locator("option:checked")).toHaveText("Tessa Quinn");

  await context.setOffline(false);
  await create.click();
  await expect(page.getByRole("heading", { level: 1, name: "Gas leak" })).toBeVisible();
  await expect(page.getByText("Urgent", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Assign to").locator("option:checked")).toHaveText("Tessa Quinn");
});

test("on a phone, the longest texts fit and the list starts in the top half", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = (target: Page) =>
    target.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await signIn(page, "olivia");
  const top = (await page.getByRole("listitem").first().boundingBox())?.y;
  expect(top).toBeLessThan(844 / 2);
  const orders = page.url();
  await createOrder(page, "W".repeat(120), "M".repeat(160));
  expect(await overflow(page)).toBe(0);
  for (const path of ["orders", "orders/new", "members", "activity"]) {
    await page.goto(orders.replace(/orders$/, path));
    expect([path, await overflow(page)]).toEqual([path, 0]);
  }
});

test("Try again brings the page back once the fault is gone", async ({ page }) => {
  test.skip(!process.env.TEST_DATABASE_URL, "needs a server that can be made to fail");
  await signIn(page, "olivia");
  const admin = new pg.Client({ connectionString: urlFor() });
  await admin.connect();
  try {
    await admin.query("REVOKE SELECT ON workdesk.activity FROM workdesk_app");
    await page.getByRole("link", { name: "Activity" }).click();
    await expect(page.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
    await expect(page.getByText("logged under")).toBeVisible();
    await admin.query("GRANT SELECT ON workdesk.activity TO workdesk_app");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();
  } finally {
    await admin.query("GRANT SELECT ON workdesk.activity TO workdesk_app");
    await admin.end();
  }
});

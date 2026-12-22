import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { urlFor } from "./database";
import { createOrder, notice, scriptsReady, signIn } from "./people";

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

test.describe("what is in a form when a request fails stays there", () => {
  for (const failure of ["a lost connection", "a refusal"] as const) {
    for (const before of ["", "after an earlier refusal", "after a refusal from before the scripts loaded"] as const) {
      test(`${failure} ${before}`.trim(), async ({ page }) => {
        await signIn(page, "marcus");
        await page.goto(page.url().replace(/orders$/, "orders/new"));
        await scriptsReady(page);
        const title = page.getByLabel("Title");
        const where = page.getByLabel("Location");
        const details = page.getByLabel("Description");
        const priority = page.getByLabel("Priority");
        const due = page.getByLabel("Due date");
        const person = page.getByLabel("Assign to");
        const create = page.getByRole("button", { name: "Create work order" });
        const refused = page.getByText("Check the highlighted fields.");

        if (before) {
          await title.fill(" ");
          await priority.selectOption("low");
          await person.selectOption({ label: "Sam Rivera" });
          if (before === "after an earlier refusal") await create.click();
          // Skips the submit event, so the browser posts the form by itself.
          else await page.locator("form", { has: title }).evaluate((form: HTMLFormElement) => form.submit());
          await expect(refused).toBeVisible();
          await expect(priority).toHaveValue("low");
          await scriptsReady(page);
        }

        let answer = () => {};
        const held = new Promise<void>((resolve) => (answer = resolve));
        await page.route("**/orders/new", async (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          await held;
          await (failure === "a refusal" ? route.continue() : route.abort("internetdisconnected"));
        });
        await title.fill(" ");
        await priority.selectOption("urgent");
        await person.selectOption({ label: "Tessa Quinn" });
        await due.fill("2031-01-01");
        const sent = page.waitForRequest((request) => request.method() === "POST");
        await create.click();
        await sent;
        await expect(create).toHaveAttribute("aria-disabled", "true");

        // The person carries on while they wait. One choice stays as it was sent.
        await title.fill("Later");
        await where.fill("Boiler room");
        await details.fill("Second thoughts");
        await priority.selectOption("normal");
        await due.fill("2032-02-02");
        answer();
        await expect(failure === "a refusal" ? page.getByText("Title is required.") : page.getByText("Could not reach")).toBeVisible();
        await expect(create).not.toHaveAttribute("aria-disabled");

        await expect(title).toHaveValue("Later");
        await expect(where).toHaveValue("Boiler room");
        await expect(details).toHaveValue("Second thoughts");
        await expect(priority).toHaveValue("normal");
        await expect(due).toHaveValue("2032-02-02");
        await expect(person.locator("option:checked")).toHaveText("Tessa Quinn");

        await page.unroute("**/orders/new");
        await create.click();
        await expect(page.getByRole("heading", { level: 1, name: "Later" })).toBeVisible();
        await expect(page.getByText("Normal", { exact: true })).toBeVisible();
      });
    }
  }
});

test("without JavaScript, a refused form keeps what was typed, but not a password", async ({ browser, baseURL }) => {
  const page = await (await browser.newContext({ baseURL: baseURL!, javaScriptEnabled: false })).newPage();
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill("marcus@example.com");
  await page.getByLabel("Password").fill("typed-and-wrong");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Email or password is incorrect.")).toBeVisible();
  await expect(page.getByLabel("Email")).toHaveValue("marcus@example.com");
  expect(await page.content()).not.toContain("typed-and-wrong");

  await signIn(page, "marcus");
  await page.getByRole("link", { name: "New work order" }).click();
  await page.getByLabel("Title").fill(" ");
  await page.getByLabel("Description").fill("Kept");
  await page.getByLabel("Priority").selectOption("urgent");
  await page.getByRole("button", { name: "Create work order" }).click();
  await expect(page.getByText("Check the highlighted fields.")).toBeVisible();
  await expect(page.getByLabel("Description")).toHaveValue("Kept");
  await expect(page.getByLabel("Priority")).toHaveValue("urgent");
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

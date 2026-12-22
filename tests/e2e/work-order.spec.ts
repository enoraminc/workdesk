import { expect, test, type Page } from "@playwright/test";
import { DEMO_PASSWORD } from "../../src/server/db/seed";

async function signIn(page: Page, email: string) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/sign-in/);
}

test("a work order goes from a manager to a technician to the owner's log", async ({ browser, baseURL }) => {
  const open = async () => (await browser.newContext({ baseURL: baseURL! })).newPage();
  const problems: string[] = [];
  const watch = (page: Page) => page.on("console", (m) => m.type() === "error" && problems.push(m.text()));

  // The manager creates it and assigns a technician.
  const manager = await open();
  watch(manager);
  await signIn(manager, "marcus@example.com");
  await manager.getByRole("link", { name: "New work order" }).click();
  await manager.getByLabel("Title").fill("Gate does not close");
  await manager.getByLabel("Location").fill("North loading dock");
  await manager.getByRole("button", { name: "Create work order" }).click();
  await expect(manager.getByRole("heading", { name: "Gate does not close" })).toBeVisible();
  await expect(manager.getByRole("button", { name: "Start work" })).toBeHidden(); // nobody assigned
  await manager.getByLabel("Assign to").selectOption({ label: "Tessa Quinn" });
  await manager.getByRole("button", { name: "Save" }).click();
  await expect(manager.getByText("Assignment saved.")).toBeVisible();
  await expect(manager.getByRole("link", { name: "Activity" })).toBeHidden();
  expect(problems).toEqual([]); // the 404 below would be reported as one
  const orderUrl = manager.url();
  await manager.goto(orderUrl.replace(/orders.*/, "activity"));
  await expect(manager.getByRole("heading", { name: "Not found" })).toBeVisible();

  problems.length = 0;

  // The technician does the work.
  const technician = await open();
  watch(technician);
  await signIn(technician, "tessa@example.com");
  await expect(technician.getByRole("link", { name: "New work order" })).toBeHidden();
  await technician.getByRole("link", { name: "Gate does not close" }).click();
  await technician.getByRole("button", { name: "Start work" }).click();
  await technician.getByLabel("Add a note").fill("Hinge was bent. Straightened it.");
  await technician.getByRole("button", { name: "Add note" }).click();
  await expect(technician.getByText("Hinge was bent.")).toBeVisible();
  await expect(technician.getByLabel("Add a note")).toHaveValue("");
  await technician.getByRole("button", { name: "Mark done" }).click();
  await expect(technician.getByText("Done", { exact: true })).toBeVisible();

  // The owner sees who did what.
  const owner = await open();
  watch(owner);
  await signIn(owner, "olivia@example.com");
  await owner.getByRole("link", { name: "Activity" }).click();
  await expect(owner.getByRole("heading", { name: "Activity" })).toBeVisible();
  const log = owner.getByRole("listitem");
  await expect(log.nth(0)).toContainText("Tessa Quinn moved work order 6 from in progress to done");
  await expect(log.nth(1)).toContainText("Tessa Quinn added a note to work order 6");
  await expect(log.nth(2)).toContainText("Tessa Quinn moved work order 6 from open to in progress");
  await expect(log.nth(3)).toContainText("Marcus Bell assigned work order 6 to Tessa Quinn");
  await expect(log.nth(4)).toContainText("Marcus Bell created work order 6: Gate does not close");
  expect(problems).toEqual([]); // includes anything the content security policy blocked

  // The owner of another organization finds nothing at the same address.
  const outsider = await open();
  await signIn(outsider, "priya@example.com");
  await outsider.goto(orderUrl);
  await expect(outsider.getByRole("heading", { name: "Not found" })).toBeVisible();
  await expect(outsider.getByText("Gate does not close")).toBeHidden();

  // Signing out ends the session itself, not just the cookie.
  const cookies = await technician.context().cookies();
  await technician.goto("/account");
  await technician.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(technician).toHaveURL(/sign-in/);
  await technician.context().addCookies(cookies);
  await technician.goto(orderUrl);
  await expect(technician).toHaveURL(/sign-in/);
});

test("a form posted from another site is refused", async ({ request }) => {
  for (const headers of [{ Origin: "https://evil.example.com" }, {}]) {
    const response = await request.post("/sign-in", { headers, form: { email: "olivia@example.com" } });
    expect(response.status()).toBe(403);
  }
});

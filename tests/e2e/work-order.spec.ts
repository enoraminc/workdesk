import { expect, test, type Page } from "@playwright/test";
import { createOrder, signIn } from "./people";

test("a work order goes from a manager to a technician to the owner's log", async ({ browser, baseURL }) => {
  const open = async () => (await browser.newContext({ baseURL: baseURL! })).newPage();
  const problems: string[] = [];
  const watch = (page: Page) => page.on("console", (m) => m.type() === "error" && problems.push(m.text()));

  // The manager creates it and assigns a technician.
  const manager = await open();
  watch(manager);
  await signIn(manager, "marcus");
  await createOrder(manager, "Gate does not close", "North loading dock");
  await expect(manager).toHaveTitle(/^\d+ Gate does not close/);
  await expect(manager.getByRole("button", { name: "Start work" })).toBeHidden(); // nobody assigned
  await manager.getByLabel("Assign to").selectOption({ label: "Tessa Quinn" });
  await manager.getByRole("button", { name: "Assign" }).click();
  await expect(manager.getByRole("status")).toHaveText("Assigned to Tessa Quinn.");
  await expect(manager.getByRole("link", { name: "Activity" })).toBeHidden();
  expect(problems).toEqual([]); // the 404 below would be reported as one
  const orderUrl = manager.url();
  await manager.goto(orderUrl.replace(/orders.*/, "activity"));
  await expect(manager.getByRole("heading", { name: "Not found" })).toBeVisible();
  problems.length = 0;

  // The technician does the work.
  const technician = await open();
  watch(technician);
  await signIn(technician, "tessa");
  await expect(technician.getByRole("link", { name: "New work order" })).toBeHidden();
  await technician.getByRole("link", { name: "Gate does not close" }).click();
  await technician.getByRole("button", { name: "Start work" }).click();
  await expect(technician.getByRole("status")).toHaveText("Status is now: in progress.");
  // The button is gone, so focus moves to the heading instead of being lost.
  await expect(technician.getByRole("heading", { level: 1 })).toBeFocused();
  await technician.getByLabel("Add a note").fill("Hinge was bent. Straightened it.");
  await technician.getByRole("button", { name: "Add note" }).click();
  await expect(technician.getByRole("status")).toHaveText("Note added.");
  await expect(technician.getByText("Hinge was bent.")).toBeVisible();
  await expect(technician.getByLabel("Add a note")).toHaveValue("");
  await technician.getByRole("button", { name: "Mark done" }).click();
  await expect(technician.getByText("Done", { exact: true })).toBeVisible();

  // The owner sees who did what.
  const owner = await open();
  watch(owner);
  await signIn(owner, "olivia");
  await owner.getByRole("link", { name: "Activity" }).click();
  await expect(owner.getByRole("heading", { name: "Activity" })).toBeVisible();
  const log = owner.getByRole("listitem");
  await expect(log.nth(0)).toContainText(/Tessa Quinn moved work order \d+ from in progress to done/);
  await expect(log.nth(0)).toContainText(String(new Date().getUTCFullYear()));
  await expect(log.nth(1)).toContainText(/Tessa Quinn added a note to work order \d+/);
  await expect(log.nth(2)).toContainText(/Tessa Quinn moved work order \d+ from open to in progress/);
  await expect(log.nth(3)).toContainText(/Marcus Bell assigned work order \d+ to Tessa Quinn/);
  await expect(log.nth(4)).toContainText(/Marcus Bell created work order \d+: Gate does not close/);
  expect(problems).toEqual([]); // includes anything the content security policy blocked

  // The owner of another organization finds nothing at the same address.
  const outsider = await open();
  await signIn(outsider, "priya");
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

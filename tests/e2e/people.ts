import { expect, type Page } from "@playwright/test";
import { DEMO_PASSWORD } from "../../src/server/db/seed";

export async function signIn(page: Page, name: "olivia" | "marcus" | "tessa" | "priya") {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(`${name}@example.com`);
  await page.getByLabel("Password").fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Work orders" })).toBeVisible();
}

/** The page's own message. Next's development indicator has the role "status" too. */
export const notice = (page: Page) => page.locator("p[role=status]");

/** Creates a work order and stays on its page. */
export async function createOrder(page: Page, title: string, location = "") {
  await page.getByRole("link", { name: "New work order" }).click();
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Location").fill(location);
  await page.getByRole("button", { name: "Create work order" }).click();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
}

import { expect, test } from "@playwright/test";

const API_KEY_WARNING = "Never put a Rain API key in a client app";

test.beforeEach(async ({ page }) => {
  const uncaught: Error[] = [];
  page.on("pageerror", (error) => uncaught.push(error));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Rain SDK" })).toBeVisible();
  expect(uncaught).toEqual([]);
});

test("defaults to the sandbox with production disabled", async ({ page }) => {
  await expect(page.getByText("Sandbox · Rain API https://api-dev.rain.xyz")).toBeVisible();
  await expect(page.getByText(/Production is disabled/)).toBeVisible();
});

test("offers the four provider modes and starts on the Rain wallet", async ({ page }) => {
  for (const mode of ["Portal", "Turnkey", "Privy", "Rain Wallet"]) {
    await expect(page.getByRole("button", { name: mode, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Rain Wallet", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("the Rain wallet card offers email, phone and passkeys on localhost", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "Rain Wallet" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with passkey" })).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Create account with passkey" })).toBeEnabled();
  await page.getByRole("button", { name: "Phone", exact: true }).click();
  await expect(page.getByLabel(/Phone \(E\.164/)).toBeVisible();
});

test("switching modes shows each provider's login", async ({ page }) => {
  await page.getByRole("button", { name: "Turnkey", exact: true }).click();
  await expect(page.getByLabel("Organization id")).toBeVisible();
  await page.getByRole("button", { name: "Portal", exact: true }).click();
  await expect(page.getByLabel("Client Session Token")).toBeVisible();
  await page.getByRole("button", { name: "Privy", exact: true }).click();
  await expect(page.getByLabel("App id")).toBeVisible();
});

test("shows the Api-Key warning next to the key field and on the withdraw screen", async ({ page }) => {
  await expect(page.getByText(API_KEY_WARNING)).toBeVisible();
  await page.getByRole("link", { name: "Withdraw", exact: true }).click();
  await expect(page.getByText(API_KEY_WARNING)).toBeVisible();
});

test("feature screens ask for a login first", async ({ page }) => {
  for (const path of ["/wallet", "/balances", "/send", "/auth-pull", "/history"]) {
    await page.goto(path);
    await expect(page.getByText(/Log in on/)).toBeVisible();
  }
});

test("the Api-Key is never written to storage", async ({ page }) => {
  await page.getByLabel("Api-Key").fill("demo-secret-key");
  await page.getByLabel("User id").fill("user-1");
  await page.getByRole("button", { name: "Save in memory" }).click();
  await expect(page.getByText("Configured", { exact: true })).toBeVisible();
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(stored).not.toContain("demo-secret-key");
  await page.reload();
  await expect(page.getByText("Not configured")).toBeVisible();
});

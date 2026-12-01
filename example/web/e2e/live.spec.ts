import { expect, test } from "@playwright/test";

/*
 * Live tests create real accounts on Rain's sandbox wallet backend. They run only with
 * RAIN_E2E_LIVE=1 and RAIN_E2E_API_KEY, a sandbox Api-Key with embedded-wallets write permission.
 */
test.skip(
  process.env.RAIN_E2E_LIVE !== "1" || !process.env.RAIN_E2E_API_KEY,
  "set RAIN_E2E_LIVE=1 and RAIN_E2E_API_KEY to run live tests",
);

test("passkey signup provisions an EVM and a Solana account", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  await page.goto("/");
  await page.getByLabel("Api-Key").fill(process.env.RAIN_E2E_API_KEY!);
  await page.getByRole("button", { name: "Save in memory" }).click();
  await page.getByRole("button", { name: "Create account with passkey" }).click();
  await expect(page.getByText("Signed in.")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/Session/).first()).toBeVisible();

  await page.getByRole("link", { name: "Wallet", exact: true }).click();
  await expect(page.getByText(/^0x[0-9a-fA-F]{40}$/)).toBeVisible({ timeout: 30_000 });

  await page.getByRole("link", { name: "Home", exact: true }).click();
  await page.getByLabel("Chain").selectOption({ label: "Solana · Devnet" });
  await page.getByRole("link", { name: "Wallet", exact: true }).click();
  await expect(page.getByText(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)).toBeVisible({ timeout: 30_000 });
});

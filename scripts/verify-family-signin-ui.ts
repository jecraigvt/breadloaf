// Run against a local checkout only. Every auth/mail endpoint is mocked.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";

const base = new URL(process.env.FAMILY_SIGN_IN_TEST_URL || "http://127.0.0.1:3068");
if (base.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) ||
    base.username || base.password || base.pathname !== "/" || base.search || base.hash) {
  throw new Error("FAMILY_SIGN_IN_TEST_URL must be a loopback HTTP origin");
}
const origin = base.origin;
const options = { authenticated: false, emailEnabled: true, emailConfigured: true, pinAvailable: false };

async function mockAuth(context: BrowserContext, state: { statusFailures?: number; deliveryFailures?: number; rateLimitSeconds?: number; expired?: boolean; pinOnly?: boolean }) {
  const calls = { links: [] as unknown[], redemptions: [] as unknown[], requests: [] as unknown[], pins: [] as unknown[] };
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/auth") {
      if (request.method() === "GET") {
        if (state.statusFailures) {
          return route.fulfill({ status: 503, json: { error: "Synthetic outage" } });
        }
        return route.fulfill({ status: 401, json: state.pinOnly ? { ...options, emailEnabled: false, pinAvailable: true } : options });
      }
      calls.pins.push(request.postDataJSON());
      return route.fulfill({ json: { family: "Synthetic" } });
    }
    if (url.pathname === "/api/auth/link") {
      calls.links.push(request.postDataJSON());
      if (state.rateLimitSeconds) {
        const retryAfter = state.rateLimitSeconds;
        delete state.rateLimitSeconds;
        return route.fulfill({ status: 429, headers: { "Retry-After": String(retryAfter) },
          json: { error: "Please wait a few minutes before requesting another sign-in link for this email." } });
      }
      if (state.deliveryFailures) {
        state.deliveryFailures--;
        return route.fulfill({ status: 503, json: { error: "We could not send your sign-in email. Please try again shortly." } });
      }
      return route.fulfill({ json: { message: "If this email is approved, a sign-in link is on its way." } });
    }
    if (url.pathname === "/api/auth/link/redeem") {
      calls.redemptions.push(request.postDataJSON());
      return state.expired
        ? route.fulfill({ status: 400, json: { error: "This sign-in link has expired or has already been used. Please request a new one." } })
        : route.fulfill({ json: { displayName: "Synthetic Relative", destination: "/calendar?view=week" } });
    }
    if (url.pathname === "/api/auth/access-request") {
      calls.requests.push(request.postDataJSON());
      return route.fulfill({ json: { message: "Your request has been saved for the family caretaker." } });
    }
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: [] });
    if (url.pathname === "/calendar" && request.isNavigationRequest()) {
      return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Signed in</title><main>Sign-in completed on this device.</main>" });
    }
    return route.continue();
  });
  return calls;
}

async function assertFits(page: Page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2), false, "Sign-in fits the viewport");
  assert.equal(await page.getByRole("navigation", { name: "Main navigation" }).count(), 0, "Family navigation stays out of the sign-in steps");
}

async function blockStorage(context: BrowserContext) {
  await context.addInitScript(() => {
    Storage.prototype.setItem = () => { throw new DOMException("Synthetic storage block", "SecurityError"); };
  });
}

async function main() {
  const screenshots = await mkdtemp(path.join(os.tmpdir(), "breadloaf-signin-ui-"));
  const browser = await chromium.launch();
  try {
    const rateLimitContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const rateLimitCalls = await mockAuth(rateLimitContext, { rateLimitSeconds: 900 });
    const rateLimitPage = await rateLimitContext.newPage();
    await rateLimitPage.goto(`${origin}/login`, { waitUntil: "networkidle" });
    const limitedEmail = rateLimitPage.getByLabel("Your email address", { exact: true });
    const limitedSubmit = rateLimitPage.locator("form").first().getByRole("button");
    await limitedEmail.fill("first@example.invalid");
    await limitedSubmit.click();
    await rateLimitPage.getByRole("button", { name: /Try again in \d+s/ }).waitFor();
    assert.equal(await limitedSubmit.isDisabled(), true, "Retry-After applies to the submitted address");
    await limitedEmail.fill("  FIRST@EXAMPLE.INVALID  ");
    await limitedEmail.press("Enter");
    assert.equal(await limitedSubmit.isDisabled(), true, "Case and surrounding whitespace cannot clear the same-address cooldown");
    assert.ok(await rateLimitPage.getByRole("alert").filter({ hasText: "Please wait a few minutes" }).isVisible());
    assert.equal(rateLimitCalls.links.length, 1, "A same-address edit cannot trigger another request during cooldown");
    await limitedEmail.fill("first@example.invalid");
    assert.equal(await limitedSubmit.isDisabled(), true, "Restoring the normalized address keeps its cooldown");
    await limitedEmail.fill("corrected@example.invalid");
    assert.equal(await limitedSubmit.isEnabled(), true, "A corrected or different address must not inherit the previous address's 15-minute cooldown");
    assert.equal(await rateLimitPage.getByRole("alert").filter({ hasText: "Please wait a few minutes" }).count(), 0, "An old address-specific warning must clear with a different address");
    await limitedSubmit.click();
    await rateLimitPage.getByRole("heading", { name: "Now check your email" }).waitFor();
    assert.deepEqual(rateLimitCalls.links, [
      { email: "first@example.invalid", from: "/" },
      { email: "corrected@example.invalid", from: "/" },
    ]);
    await assertFits(rateLimitPage);
    await rateLimitContext.close();

    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const state = { statusFailures: 1, deliveryFailures: 1 };
    const calls = await mockAuth(context, state);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/login?from=${encodeURIComponent("/calendar?view=week")}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Try loading sign-in again" }).waitFor();
    state.statusFailures = 0;
    await page.getByRole("button", { name: "Try loading sign-in again" }).click();
    await page.getByLabel("Your email address", { exact: true }).waitFor();
    assert.equal(await page.getByRole("list", { name: "How to sign in" }).locator("li").count(), 3);
    assert.ok(await page.getByText("Used the old family PIN?", { exact: true }).isVisible());
    assert.ok(await page.getByRole("link", { name: "Request family access", exact: true }).last().isVisible());
    await assertFits(page);
    await page.screenshot({ path: path.join(screenshots, "mobile-signin.png"), fullPage: true });
    await page.getByLabel("Your email address", { exact: true }).fill("not-an-email");
    await page.getByRole("button", { name: "Send sign-in link", exact: true }).click();
    assert.equal(calls.links.length, 0, "Invalid email never reaches the API");
    await page.getByLabel("Your email address", { exact: true }).fill("relative@example.invalid");
    await page.getByRole("button", { name: "Send sign-in link", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "We could not send" }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "Now check your email" }).count(), 0, "Failed delivery is never shown as sent");
    await page.getByRole("button", { name: "Send sign-in link", exact: true }).click();
    await page.getByRole("heading", { name: "Now check your email" }).waitFor();
    assert.deepEqual(calls.links[1], { email: "relative@example.invalid", from: "/calendar?view=week" });
    assert.match(await page.getByRole("status").innerText(), /If your email is on the approved family list/);
    assert.ok(await page.getByText("Open the newest email from Breadloaf Hill.", { exact: true }).isVisible());
    assert.equal(await page.getByRole("button", { name: /Send another link in/ }).isDisabled(), true);
    await page.screenshot({ path: path.join(screenshots, "mobile-check-email.png"), fullPage: true });
    await page.getByRole("button", { name: "Change email address", exact: true }).click();
    await page.getByLabel("Your email address", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("Your email address", { exact: true }).inputValue(), "relative@example.invalid");
    assert.equal(await page.getByRole("button", { name: /Try again in \d+s/ }).isDisabled(), true, "Change email does not remove the cooldown while its address is unchanged");
    await page.getByLabel("Your email address", { exact: true }).fill("another-relative@example.invalid");
    assert.equal(await page.getByRole("button", { name: "Send sign-in link", exact: true }).isEnabled(), true);
    await page.getByRole("link", { name: "Request family access", exact: true }).last().click();
    await page.getByLabel("Your full name").fill("Synthetic Relative");
    await page.getByLabel("Email you want to use").fill("relative@example.invalid");
    await page.getByRole("button", { name: "Ask for sign-in help", exact: true }).click();
    await page.getByRole("heading", { name: "Your request is saved", exact: true }).waitFor();
    assert.deepEqual(calls.requests, [{ name: "Synthetic Relative", email: "relative@example.invalid" }]);
    assert.ok(await page.getByText("Approval may take a little time.", { exact: false }).isVisible());
    assert.equal(calls.redemptions.length, 0, "Requesting help never signs a person in");
    await assertFits(page);
    await blockStorage(context);
    await page.goto(`${origin}/login/confirm#token=synthetic-one-use-link`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Sign in on this device", exact: true }).waitFor();
    assert.equal(new URL(page.url()).hash, "", "The secret is removed from browser history");
    assert.equal(calls.redemptions.length, 0, "Opening a link never automatically consumes it");
    await page.screenshot({ path: path.join(screenshots, "mobile-confirm.png"), fullPage: true });
    await page.getByRole("button", { name: "Sign in on this device", exact: true }).click();
    await page.waitForURL(`${origin}/calendar?view=week`);
    assert.deepEqual(calls.redemptions, [{ token: "synthetic-one-use-link" }]);
    assert.ok(await page.getByText("Sign-in completed on this device.", { exact: true }).isVisible());
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${origin}/login`, { waitUntil: "networkidle" });
    await page.getByLabel("Your email address", { exact: true }).waitFor();
    await assertFits(page);
    await page.screenshot({ path: path.join(screenshots, "desktop-signin.png"), fullPage: true });
    assert.deepEqual(errors, [], "No browser runtime errors");
    await context.close();

    const expiredContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const expiredCalls = await mockAuth(expiredContext, { expired: true });
    const expiredPage = await expiredContext.newPage();
    await expiredPage.goto(`${origin}/login/confirm#token=synthetic-expired-link`, { waitUntil: "networkidle" });
    await expiredPage.getByRole("button", { name: "Sign in on this device", exact: true }).click();
    await expiredPage.getByRole("alert").filter({ hasText: "expired" }).waitFor();
    assert.equal(await expiredPage.getByRole("button", { name: "Sign in on this device", exact: true }).count(), 0);
    assert.ok(await expiredPage.getByRole("link", { name: "Send a new sign-in email", exact: true }).isVisible());
    assert.equal(expiredCalls.redemptions.length, 1);
    await assertFits(expiredPage);
    await expiredContext.close();

    const pinContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await blockStorage(pinContext);
    const pinCalls = await mockAuth(pinContext, { pinOnly: true });
    const pinPage = await pinContext.newPage();
    await pinPage.goto(`${origin}/login?from=/calendar`, { waitUntil: "networkidle" });
    await pinPage.getByLabel("Family PIN", { exact: true }).fill("synthetic-pin");
    await pinPage.getByRole("button", { name: "Open Breadloaf Hill", exact: true }).click();
    await pinPage.waitForURL(`${origin}/calendar`);
    assert.equal(pinCalls.pins.length, 1);
    await pinContext.close();
    console.log(JSON.stringify({ result: "PASS", checks: "address-scoped429 cooldown, normalization, validation, load retry, failed delivery, generic confirmation, change email, access request, explicit redemption, expired link, blocked-storage redirects, mobile/desktop layout", screenshots }));
  } finally {
    await browser.close();
  }
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });

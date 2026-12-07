import { test, expect } from '@playwright/test';
import { dialogError, metric, mockGraph, mockMicrosoftLogin, openConnect, row } from './helpers.ts';

const GOOD = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.' + 'a'.repeat(400) + '.' + 'b'.repeat(200);
const EXPIRED = 'eyJ0eXAiOiJKV1QiLCJleHAiOjB9.' + 'c'.repeat(400) + '.' + 'd'.repeat(200);
const NO_MAIL = 'EwB' + 'e'.repeat(600);

test('pasted tokens: specific errors, and a messy paste still connects', async ({ page, context }) => {
  const graph = await mockGraph(context, (t) =>
    t === GOOD || /^ms-access/.test(t) ? 'ok' : t === EXPIRED ? 'expired' : t === NO_MAIL ? 'no-mail' : 'invalid'
  );
  await page.goto('/');
  await openConnect(page, 'Outlook');
  await page.click('text=+ Advanced: paste an access token instead');
  const attempt = async (value: string) => {
    await page.fill('textarea[placeholder^="Paste the token"]', value);
    await page.click('button:has-text("Connect Microsoft Inbox")');
  };

  const before = graph.tokensSeen.length;
  await attempt('MyPassw0rd!2024');
  await expect(dialogError(page)).toContainText('not your Microsoft password');
  expect(graph.tokensSeen.length).toBe(before); // a password is never sent to Microsoft

  await attempt(EXPIRED);
  await expect(dialogError(page)).toContainText('expired');
  await attempt(NO_MAIL);
  await expect(dialogError(page)).toContainText('Mail.ReadWrite');

  await attempt('Authorization: Bearer ' + GOOD.slice(0, 300) + '\n' + GOOD.slice(300));
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  await expect(page.locator('header')).toContainText('me@outlook.com');
  await expect.poll(() => metric(page, 'Total Scanned')).toBe(12);
});

test('Sign in with Microsoft: pop-up, silent renewal, reload, disconnect, redirect', async ({ page, context }) => {
  const login = await mockMicrosoftLogin(context);
  const graph = await mockGraph(context, (t) => (/^ms-access-\d+$/.test(t) ? 'ok' : 'invalid'));
  await page.goto('/');
  await openConnect(page, 'Outlook');

  // Pop-up sign-in (through auth-redirect.html, MSAL's redirect bridge).
  const popup = page.waitForEvent('popup');
  await page.click('button:has-text("Sign in with Microsoft")');
  await (await popup).waitForEvent('close');
  await expect(page.locator('header')).toContainText('pat@outlook.com');
  await expect.poll(() => metric(page, 'Total Scanned')).toBe(12);
  expect(login.scopes).toContain('Mail.ReadWrite');

  // The next request renews the token silently with the refresh token.
  const grantsBefore = login.grants.length;
  await row(page, 'e.shop.com').locator('button[title^="Purge all"]').click();
  await page.locator('button', { hasText: /^Confirm Move to Trash/ }).click();
  await expect(row(page, 'e.shop.com')).toHaveCount(0);
  expect(login.grants.slice(grantsBefore)).toContain('refresh_token');
  expect(Number(graph.tokensSeen.at(-1)!.split('-').pop())).toBeGreaterThan(1);

  // Reload keeps the session (this tab only) and the Outlook tab.
  await page.reload();
  await expect(page.locator('header')).toContainText('pat@outlook.com');

  // Disconnect forgets it.
  await page.click('header button[title="Disconnect account"]');
  await page.reload();
  await expect(page.locator('header')).not.toContainText('pat@outlook.com');

  // Full-page redirect sign-in comes back connected, with the code removed from the URL.
  await openConnect(page, 'Outlook');
  await page.click('text=Pop-up blocked? Sign in with a full-page redirect instead');
  await expect(page.locator('header')).toContainText('pat@outlook.com', { timeout: 20_000 });
  expect(page.url()).not.toContain('code=');
});

test('Sign in with Microsoft: unregistered redirect address gives a setup instruction', async ({ page, context }) => {
  const login = await mockMicrosoftLogin(context);
  await mockGraph(context, () => 'ok');
  login.authorizeError = "AADSTS50011: The redirect URI specified in the request does not match the redirect URIs configured for the application.";
  await page.goto('/');
  await openConnect(page, 'Outlook');
  const popup = page.waitForEvent('popup');
  await page.click('button:has-text("Sign in with Microsoft")');
  await (await popup).waitForEvent('close');
  await expect(dialogError(page)).toContainText('/auth-redirect.html');
  await expect(dialogError(page)).toContainText('Single-page application');
});

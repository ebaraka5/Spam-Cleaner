import { test, expect } from '@playwright/test';
import { metric, mockGmail, openConnect, row, rowCount } from './helpers.ts';

test('connect with a token, scan, protect, trash and handle an expired session', async ({ page, context }) => {
  const gmail = await mockGmail(context);
  await page.goto('/');
  await openConnect(page, 'Gmail');
  await page.click('text=+ Or Enter Google Access Token Manually');
  await page.fill('textarea[placeholder^="ya29"]', 'ya29.test-token');
  await page.click('text=Connect with Token');

  await expect.poll(() => metric(page, 'Total Scanned')).toBe(40);
  await expect(page.locator('header')).toContainText('tester@gmail.com');
  // g1 is starred: counted as kept, never offered for deletion.
  expect(await rowCount(page, 'e.shop.com')).toBe(19);
  await expect(row(page, 'e.shop.com')).toContainText('+1 starred kept');
  await expect(row(page, 'alerts.chase.com').locator('button[title="Domain is protected"]')).toBeDisabled();

  // Permanent delete without full Gmail access: clear message, nothing removed.
  await row(page, 'e.shop.com').locator('button[title^="Purge all"]').click();
  await page.click('text=Permanent Purge');
  // Permanent deletion needs an explicit acknowledgement first.
  await expect(page.locator('button', { hasText: /^Confirm/ })).toBeDisabled();
  await page.locator('[role="dialog"] input[type="checkbox"]').check();
  await page.locator('button', { hasText: /^Confirm/ }).click();
  await expect(page.locator('[role="dialog"]')).toContainText('full Gmail access');
  await page.click('button:text-is("Cancel")');
  expect(await rowCount(page, 'e.shop.com')).toBe(19);

  // Starred after the scan: the check at delete time still keeps it.
  gmail.starred.add('g3');

  // Move to Trash works; 20 x 50 KB is pending until the Trash is emptied.
  await row(page, 'e.shop.com').locator('button[title^="Purge all"]').click();
  await page.locator('button', { hasText: /^Confirm Move to Trash/ }).click();
  await expect(page.locator('[role="status"]')).toContainText('1 starred/flagged email was kept');
  expect(gmail.trashed.size).toBe(18);
  expect(gmail.trashed.has('g1') || gmail.trashed.has('g3')).toBe(false);
  expect(await rowCount(page, 'e.shop.com')).toBe(0);
  await expect(row(page, 'e.shop.com')).toContainText('+2 starred kept');
  await expect(row(page, 'e.shop.com').locator('button[title^="Purge all"]')).toBeDisabled();
  await expect(page.locator('text=/MB more once your Trash is emptied/')).toBeVisible();

  // Expired token: asked to reconnect.
  gmail.mode = 'expired';
  await page.click('button[title="Reset analysis"]');
  await page.click('text=Scan First 500 Emails');
  await expect(page.locator('[role="status"], [role="alert"]')).toContainText('Session Expired');
  await expect(page.locator('[role="dialog"]')).toBeVisible();
});

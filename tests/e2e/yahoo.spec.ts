import { test, expect } from '@playwright/test';
import { metric, openConnect, row, rowCount } from './helpers.ts';

test('Yahoo (real IMAP code, fake server): wrong password, connect, auto-scan, trash', async ({ page }) => {
  await page.goto('/');
  await openConnect(page, 'Yahoo');
  await page.fill('input[placeholder="yourname@yahoo.com"]', 'tester@yahoo.com');
  await page.fill('input[placeholder="xxxx xxxx xxxx xxxx"]', 'wrong');
  await page.click('text=Connect Yahoo Mailbox');
  await expect(page.locator('[role="alert"]')).toContainText('Sign-in Failed');

  // App passwords are often copied with spaces; they're stripped.
  await page.fill('input[placeholder="yourname@yahoo.com"]', 'tester@yahoo.com');
  await page.fill('input[placeholder="xxxx xxxx xxxx xxxx"]', 'abcd efgh ijkl mnop');
  await page.click('text=Connect Yahoo Mailbox');
  await expect.poll(() => metric(page, 'Total Scanned'), { timeout: 20_000 }).toBe(500);

  await page.click('text=Auto-Scan All');
  await expect.poll(() => metric(page, 'Total Scanned'), { timeout: 30_000 }).toBe(1200);
  const promo = await rowCount(page, 'promo.shop.com');
  // Flagged messages from this sender are kept (not counted as deletable).
  await expect(row(page, 'promo.shop.com')).toContainText('starred kept');
  await row(page, 'promo.shop.com').locator('button[title^="Purge all"]').click();
  await page.locator('button', { hasText: /^Confirm Move to Trash/ }).click();
  await expect.poll(() => metric(page, 'Purged Emails'), { timeout: 20_000 }).toBe(promo);
  expect(await rowCount(page, 'promo.shop.com')).toBe(0);
});

test('on static hosting (no server) Yahoo explains itself instead of asking for a password', async ({ page }) => {
  await page.goto('http://localhost:4174/');
  await page.click('header button:has-text("Yahoo")');
  await expect(page.locator("text=Yahoo Mail isn't available on this version of the site")).toBeVisible();
  await expect(page.locator('main button:has-text("Connect")')).toHaveCount(0);
  await page.click('header button:has-text("Gmail")');
  await page.click('main button:has-text("Connect")');
  await page.click('[role="dialog"] button:has-text("Yahoo")');
  await expect(page.locator('input[placeholder="yourname@yahoo.com"]')).toHaveCount(0);
});

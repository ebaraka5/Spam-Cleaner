import { test, expect } from '@playwright/test';
import { metric, row, rowCount, selectedCount } from './helpers.ts';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('text=Total Scanned')).toBeVisible();
  await expect.poll(() => metric(page, 'Total Scanned')).toBe(500);
});

test('purging while auto-scan runs removes exactly what was confirmed', async ({ page }) => {
  await page.click('text=Auto-Scan All');
  const domain = await page.locator('div.group span.font-mono').first().innerText();
  const confirmed = await rowCount(page, domain);
  await row(page, domain).locator('button[title^="Purge all"]').click();
  // Auto-scan keeps adding emails for this domain behind the open dialog.
  await expect.poll(() => metric(page, 'Total Scanned'), { timeout: 20_000 }).toBe(2500);
  await page.locator('button', { hasText: /^Confirm/ }).click();
  await expect.poll(() => metric(page, 'Purged Emails')).toBe(confirmed);
  // Emails scanned after the dialog opened weren't deleted, so the domain stays listed.
  await expect(row(page, domain)).toHaveCount(1);
});

test('scan buttons disable at the end of the inbox (no double counting)', async ({ page }) => {
  await page.click('text=Auto-Scan All');
  await expect.poll(() => metric(page, 'Total Scanned'), { timeout: 20_000 }).toBe(2500);
  await expect(page.locator('button', { hasText: 'Auto-Scan All' })).toBeDisabled();
  await expect(page.locator('button', { hasText: /Scan Next/ })).toBeDisabled();
  await page.click('button[title="Reset analysis"]');
  await expect.poll(() => metric(page, 'Total Scanned')).toBe(0);
});

test('important senders are protected and excluded from quick select', async ({ page }) => {
  await expect(row(page, 'alerts.chase.com').locator('button[title="Domain is protected"]')).toBeDisabled();
  await page.click('text=Select Marketing & Social');
  const before = await selectedCount(page);
  expect(before).toBeGreaterThan(5);
  await expect(row(page, 'receipts.apple.com').locator('[role="checkbox"]')).toHaveAttribute('aria-checked', 'false');

  // "Select Visible" only adds/removes the rows on screen.
  await page.fill('input[placeholder^="Filter by sender"]', 'github');
  await page.click('text=/Select Visible/');
  expect(await selectedCount(page)).toBe(before + 1);
  await page.click('text=/Select Visible/');
  expect(await selectedCount(page)).toBe(before);
  await page.fill('input[placeholder^="Filter by sender"]', 'chase');
  await expect(page.locator('button', { hasText: /Select Visible \(0\)/ })).toBeDisabled();
});

test('storage: Trash counts as pending, permanent delete as freed', async ({ page }) => {
  await row(page, 'e.amazon.com').locator('button[title^="Purge all"]').click();
  await page.locator('button', { hasText: /^Confirm Move to Trash/ }).click();
  await expect(page.locator('text=/more once your Trash is emptied/')).toBeVisible();
  expect(await metric(page, 'Storage Freed')).toBe(0);

  await row(page, 'linkedin.com').locator('button[title^="Purge all"]').click();
  await page.click('text=Permanent Purge');
  await page.locator('[role="dialog"] input[type="checkbox"]').check();
  await page.locator('button', { hasText: /^Confirm Permanent Purge/ }).click();
  await expect.poll(() => metric(page, 'Storage Freed')).toBeGreaterThan(0);
});

test('the purge dialog always reopens on Move to Trash', async ({ page }) => {
  const trash = page.locator('div.group button[title^="Purge all"]').first();
  await trash.click();
  await page.click('text=Permanent Purge');
  await page.click('button:text-is("Cancel")');
  await trash.click();
  await expect(page.locator('button', { hasText: /^Confirm/ })).toHaveText(/Move to Trash/);
});

test('important senders found by a scan are protected automatically, until deliberately unprotected', async ({ page }) => {
  // no-reply.stripe.com is a payment sender: not in the default list, protected on sight.
  const stripe = row(page, 'no-reply.stripe.com');
  await expect(stripe.locator('button[title="Domain is protected"]')).toBeDisabled();
  await stripe.locator('button[title="Unprotect domain"]').click();
  await expect(stripe.locator('button[title^="Purge all"]')).toBeEnabled();
  // A deliberate unprotect survives the next scan.
  await page.locator('button', { hasText: /^Scan Next/ }).click();
  await expect.poll(() => metric(page, 'Total Scanned')).toBe(1000);
  await expect(stripe.locator('button[title^="Purge all"]')).toBeEnabled();
});

test('starred demo emails are shown as kept and never purged', async ({ page }) => {
  const starredRow = page.locator('div.group', { hasText: 'starred kept' }).first();
  await expect(starredRow).toBeVisible();
  const domain = await starredRow.locator('span.font-mono').first().innerText();
  await starredRow.locator('button[title^="Purge all"]').click();
  await page.locator('button', { hasText: /^Confirm Move to Trash/ }).click();
  await expect(row(page, domain)).toContainText('starred kept');
  expect(await rowCount(page, domain)).toBe(0);
});

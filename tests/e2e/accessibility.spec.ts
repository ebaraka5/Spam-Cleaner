import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { openConnect } from './helpers.ts';

const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

async function violations(page: Page) {
  await page.addScriptTag({ content: axeSource });
  return page.evaluate(async () => {
    // @ts-expect-error injected global
    const result = await window.axe.run(document, { resultTypes: ['violations'] });
    return result.violations.map((v: { id: string; nodes: Array<{ html: string }> }) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 80)).join(' | ')}`);
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} mode`, () => {
    test.use({ colorScheme });

    test('no accessibility violations on the page or in any dialog', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('div.group').first()).toBeVisible();
      expect(await violations(page), 'main page').toEqual([]);

      await page.locator('div.group button[title^="Purge all"]').first().click();
      expect(await violations(page), 'purge dialog').toEqual([]);
      await page.keyboard.press('Escape');

      await page.locator('div.group button[title="View sample emails"]').first().click();
      expect(await violations(page), 'details dialog').toEqual([]);
      await page.keyboard.press('Escape');

      await openConnect(page, 'Outlook');
      expect(await violations(page), 'connect dialog').toEqual([]);
    });
  });
}

test('dialogs work from the keyboard', async ({ page }) => {
  await page.goto('/');
  const trash = page.locator('div.group button[title^="Purge all"]').first();
  await trash.focus();
  await page.keyboard.press('Enter');
  const focusInDialog = () => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));
  expect(await focusInDialog()).toBe(true);
  for (let i = 0; i < 10; i++) await page.keyboard.press('Tab');
  expect(await focusInDialog()).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  await expect(trash).toBeFocused();

  const checkbox = page.locator('div.group [role="checkbox"]').first();
  await checkbox.focus();
  await page.keyboard.press('Space');
  await expect(checkbox).toHaveAttribute('aria-checked', 'true');
});

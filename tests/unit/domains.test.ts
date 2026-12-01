import { test } from 'node:test';
import assert from 'node:assert/strict';
import { categorizeDomain, extractDomain, UNKNOWN_SENDER_DOMAIN } from '../../src/utils/domainParser.ts';
import { isDomainProtected } from '../../src/utils/protection.ts';
import { DemoAdapter } from '../../src/services/adapters/DemoAdapter.ts';

test('important senders are never filed as marketing', () => {
  for (const d of ['apple.com', 'accounts.google.com', 'alerts.chase.com', 'receipts.apple.com', 'irs.gov']) {
    assert.equal(categorizeDomain(d).isSafeSender, true, d);
  }
  assert.notEqual(categorizeDomain('google.com').category, 'promotions');
  assert.equal(categorizeDomain('e.amazon.com').category, 'promotions');
  assert.equal(categorizeDomain('marketing.target.com').category, 'promotions');
});

test('sender parsing handles odd From headers', () => {
  assert.equal(extractDomain('"a@b.com via X" <noreply@linkedin.com>').domain, 'linkedin.com');
  assert.equal(extractDomain('Bob <BOB@Mail.Example.COM>').domain, 'mail.example.com');
  assert.equal(extractDomain('').domain, UNKNOWN_SENDER_DOMAIN);
  assert.equal(extractDomain('undisclosed-recipients:;').domain, UNKNOWN_SENDER_DOMAIN);
});

test('protection covers subdomains, and only subdomains', () => {
  assert.ok(isDomainProtected('alerts.chase.com', new Set(['chase.com'])));
  assert.ok(!isDomainProtected('notchase.com', new Set(['chase.com'])));
});

test('demo inbox has exactly 2,500 emails and paging survives deletions', async () => {
  const demo = new DemoAdapter();
  await demo.resetDemo();
  const first = await demo.scanBatch(undefined, 'in:inbox');
  const firstIds = Object.values(first.domains).flatMap((g) => g.messageIds);
  const starred = Object.values(first.domains).reduce((n, g) => n + (g.starredKept || 0), 0);
  assert.equal(first.totalScanned, 500);
  assert.equal(firstIds.length + starred, 500, 'starred emails are counted but never offered for deletion');
  assert.ok(starred > 0);
  assert.equal((await demo.deleteBatch(firstIds.slice(0, 300))).count, 300);
  const seen = new Set(firstIds);
  let total = 500;
  let cursor = first.nextCursor;
  while (cursor) {
    const batch = await demo.scanBatch(cursor, 'in:inbox');
    for (const id of Object.values(batch.domains).flatMap((g) => g.messageIds)) {
      assert.ok(!seen.has(id), 'no email scanned twice');
      seen.add(id);
    }
    total += batch.totalScanned;
    cursor = batch.nextCursor;
  }
  assert.equal(total, 2500);
});

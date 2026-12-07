import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gmailScan, gmailDelete } from '../../src/shared/gmailApi.ts';
import { gmailQuota, gmailRetry, isGmailRateLimited } from '../../src/shared/gmailQuota.ts';
import { describeMicrosoftSignInError } from '../../src/services/microsoftAuth.ts';
import { json, mockFetch } from './helpers.ts';

gmailRetry.delaysMs = [5, 5, 5, 5];

// The exact error Google returned in the field.
const QUOTA_403 = () =>
  json(
    {
      error: {
        code: 403,
        message: "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user' of service 'gmail.googleapis.com'.",
        errors: [{ reason: 'rateLimitExceeded' }],
        status: 'PERMISSION_DENIED',
      },
    },
    403
  );

test("recognises Gmail's rate-limit answers, but not real permission errors", async () => {
  assert.equal(await isGmailRateLimited(QUOTA_403()), true);
  assert.equal(await isGmailRateLimited(json({}, 429)), true);
  assert.equal(
    await isGmailRateLimited(json({ error: { message: 'Insufficient Permission', errors: [{ reason: 'insufficientPermissions' }] } }, 403)),
    false
  );
});

test('the quota limiter paces requests to stay under the per-minute limit', async () => {
  const bucket = gmailQuota('pacing-test-token');
  const start = Date.now();
  await bucket.take(2_500); // the whole burst allowance: immediate
  assert.ok(Date.now() - start < 100);
  await bucket.take(183); // ~1 second of allowance at 11,000 units/minute
  const waited = Date.now() - start;
  assert.ok(waited >= 900 && waited < 2_500, `waited ${waited} ms`);
});

test('a scan that hits the quota waits and retries instead of skipping mail', async () => {
  let refusals = 0;
  mockFetch((url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/messages')) return json({ messages: Array.from({ length: 30 }, (_, i) => ({ id: 'm' + i })) });
    if (refusals < 15) {
      refusals++;
      return QUOTA_403();
    }
    const id = u.pathname.split('/').pop();
    return json({ id, payload: { headers: [{ name: 'From', value: 'a@shop.example.com' }] } });
  });
  const r = await gmailScan('retry-test-token', undefined, 'in:inbox');
  assert.equal(r.totalScanned, 30);
  assert.equal(r.skipped, 0);
});

test('if the quota never frees up, the batch stops (resumable) rather than skipping mail', async () => {
  mockFetch((url) =>
    new URL(url).pathname.endsWith('/messages') ? json({ messages: [{ id: 'a' }, { id: 'b' }] }) : QUOTA_403()
  );
  await assert.rejects(gmailScan('stuck-token', undefined, 'in:inbox'), (e: { status?: number; message: string }) => {
    return e.status === 429 && /Scan Next/.test(e.message);
  });
});

test('a rate-limited permanent delete is not misreported as a permission problem', async () => {
  mockFetch(() => QUOTA_403());
  const r = await gmailDelete('delete-token', ['a'], true);
  assert.equal(r.success, false);
  assert.equal(r.count, 0);
  assert.match(r.error!, /per-minute limit/);
  assert.doesNotMatch(r.error!, /full Gmail access/);
});

test('Microsoft "client_secret" error explains the Web vs Single-page application mix-up', () => {
  const msg = describeMicrosoftSignInError({
    errorCode: 'invalid_client',
    message: "AADSTS70002: The provided request must include a 'client_secret' input parameter.",
  });
  assert.match(msg, /"Web" platform/);
  assert.match(msg, /Single-page application/);
  assert.match(msg, /auth-redirect\.html/);
});

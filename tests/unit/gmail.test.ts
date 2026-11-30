import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gmailScan, gmailDelete } from '../../src/shared/gmailApi.ts';
import { json, mockFetch } from './helpers.ts';

test('scan sums sizes across all messages, retries 429, and reports skipped messages', async () => {
  const calls: Record<string, number> = {};
  mockFetch((url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/messages')) return json({ messages: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'bad' }], nextPageToken: 'p2' });
    const id = u.pathname.split('/').pop()!;
    calls[id] = (calls[id] || 0) + 1;
    if (id === 'b' && calls[id] === 1) return json({}, 429, { 'retry-after': '0' });
    if (id === 'bad') return json({ error: { message: 'gone' } }, 404);
    return json({ id, sizeEstimate: 2048, payload: { headers: [{ name: 'From', value: 'X <n@shop.example.com>' }, { name: 'Subject', value: 'Hi' }] } });
  });
  const r = await gmailScan('t', undefined, 'in:inbox');
  assert.equal(r.totalScanned, 3);
  assert.equal(r.skipped, 1);
  assert.equal(r.nextCursor, 'p2');
  assert.equal(r.domains['shop.example.com'].count, 3);
  assert.equal(r.domains['shop.example.com'].estimatedSizeKb, 6);
  assert.equal(calls.b, 2);
});

test('scan raises a 401 so the app can ask the user to reconnect', async () => {
  mockFetch(() => json({ error: { message: 'Invalid Credentials' } }, 401));
  await assert.rejects(gmailScan('t', undefined, 'in:inbox'), (e: { status?: number }) => e.status === 401);
});

test('permanent delete without full-access scope explains how to fix it', async () => {
  mockFetch(() => json({ error: { message: 'Insufficient Permission' } }, 403));
  const r = await gmailDelete('t', ['a', 'b'], true);
  assert.equal(r.success, false);
  assert.equal(r.count, 0);
  assert.deepEqual(r.failedIds, ['a', 'b']);
  assert.match(r.error!, /full Gmail access/);
});

test('trash uses batchModify (TRASH label) in chunks of 1000', async () => {
  const sizes: number[] = [];
  mockFetch((url, init) => {
    assert.ok(url.endsWith('/batchModify'));
    const body = JSON.parse(String(init!.body));
    assert.deepEqual(body.addLabelIds, ['TRASH']);
    sizes.push(body.ids.length);
    return json({});
  });
  const r = await gmailDelete('t', Array.from({ length: 2500 }, (_, i) => 'id' + i), false);
  assert.deepEqual(sizes, [1000, 1000, 500]);
  assert.equal(r.count, 2500);
});

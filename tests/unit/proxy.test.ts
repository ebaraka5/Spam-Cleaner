import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteInChunks, postJson } from '../../src/services/adapters/proxy.ts';
import { json, mockFetch } from './helpers.ts';

const ids = (n: number) => Array.from({ length: n }, (_, i) => 'id' + i);

test('large deletes are sent in chunks and merged', async () => {
  const sizes: number[] = [];
  const r = await deleteInChunks(ids(2500), async (chunk) => {
    sizes.push(chunk.length);
    return { success: true, count: chunk.length };
  });
  assert.deepEqual(sizes, [1000, 1000, 500]);
  assert.equal(r.count, 2500);
  assert.equal(r.success, true);
});

test('a failure part-way keeps what already succeeded', async () => {
  let call = 0;
  const r = await deleteInChunks(ids(2500), async (chunk) => {
    if (call++ === 1) throw new Error('boom');
    return { success: true, count: chunk.length };
  });
  assert.equal(r.count, 1000);
  assert.equal(r.failedIds!.length, 1500);
  assert.equal(r.error, 'boom');
});

test('server calls retry 429, keep the 401 status, and explain a missing backend', async () => {
  let calls = 0;
  mockFetch(() => (++calls === 1 ? json({ error: 'slow down' }, 429, { 'retry-after': '1' }) : json({ fine: true })));
  assert.deepEqual(await postJson('/x', {}, { fallbackError: 'f' }), { fine: true });
  assert.equal(calls, 2);

  mockFetch(() => json({ error: 'Sign-in failed' }, 401));
  await assert.rejects(postJson('/x', {}, { fallbackError: 'f' }), (e: { status?: number }) => e.status === 401);

  mockFetch(() => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }));
  await assert.rejects(postJson('/x', {}, { fallbackError: 'f', notJsonError: 'needs the server' }), /needs the server/);
});

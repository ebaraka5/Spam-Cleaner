import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graphScan, graphDelete, graphVerifyToken, normalizeGraphToken, looksLikeGraphToken } from '../../src/shared/graphApi.ts';
import { json, mockFetch } from './helpers.ts';

const JWT = 'eyJ0eXAiOiJKV1QifQ.' + 'a'.repeat(200) + '.' + 'b'.repeat(80);

test('refuses pagination cursors that point anywhere but Microsoft Graph', async () => {
  let called = false;
  mockFetch(() => {
    called = true;
    return json({});
  });
  await assert.rejects(graphScan('t', 'https://evil.example.com/steal', 'in:inbox'), /Invalid/);
  assert.equal(called, false);
});

test('all-folders scan skips Deleted Items / Junk and reads message sizes', async () => {
  mockFetch((url) => {
    if (url.includes('/mailFolders/deleteditems')) return json({ id: 'DEL' });
    if (url.includes('/mailFolders/junkemail')) return json({ id: 'JUNK' });
    return json({
      value: [
        { id: '1', parentFolderId: 'INBOX', from: { emailAddress: { address: 'a@news.site.com' } }, singleValueExtendedProperties: [{ value: '10240' }] },
        { id: '2', parentFolderId: 'DEL', from: { emailAddress: { address: 'a@news.site.com' } } },
        { id: '3', parentFolderId: 'JUNK', from: { emailAddress: { address: 'a@news.site.com' } } },
      ],
    });
  });
  const r = await graphScan('t', undefined, '-in:chats -in:trash -in:spam');
  assert.equal(r.totalScanned, 1);
  assert.equal(r.domains['news.site.com'].estimatedSizeKb, 10);
});

test('delete checks every batch response, retries 429, counts 404 as done, honours permanent', async () => {
  let round = 0;
  const urls: string[] = [];
  mockFetch((url, init) => {
    if (url.includes('flagStatus')) return json({ value: [] });
    const body = JSON.parse(String(init!.body));
    round++;
    urls.push(...body.requests.map((r: { url: string }) => r.url));
    if (round === 1) {
      return json({
        responses: [
          { id: '0', status: 204 },
          { id: '1', status: 429, headers: { 'Retry-After': '0' } },
          { id: '2', status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'Access is denied' } } },
          { id: '3', status: 404 },
        ],
      });
    }
    return json({ responses: body.requests.map((r: { id: string }) => ({ id: r.id, status: 204 })) });
  });
  const r = await graphDelete('t', ['m0', 'm1', 'm2', 'm3'], true);
  assert.equal(r.count, 3);
  assert.deepEqual(r.failedIds, ['m2']);
  assert.ok(urls.every((u) => u.endsWith('/permanentDelete')));
  assert.equal(round, 2);
});

test('cleans up pasted tokens and spots non-tokens such as passwords', () => {
  assert.equal(normalizeGraphToken(`Authorization: Bearer "${JWT.slice(0, 50)}\n${JWT.slice(50)}"`), JWT);
  assert.equal(looksLikeGraphToken(JWT), true);
  assert.equal(looksLikeGraphToken('EwB' + 'x'.repeat(300)), true);
  assert.equal(looksLikeGraphToken('MyPassw0rd!'), false);
});

test('verify explains expired tokens and missing mail permission', async () => {
  mockFetch(() => json({ error: { code: 'InvalidAuthenticationToken', message: 'Lifetime validation failed, the token is expired.' } }, 401));
  await assert.rejects(graphVerifyToken(JWT), /expired/);
  mockFetch((url) => (url.includes('/me?') ? json({ mail: 'me@outlook.com' }) : json({ error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } }, 403)));
  await assert.rejects(graphVerifyToken(JWT), /Mail\.ReadWrite/);
  mockFetch((url) => (url.includes('/me?') ? json({ mail: 'me@outlook.com' }) : json({ id: 'INBOX' })));
  assert.deepEqual(await graphVerifyToken(JWT), { email: 'me@outlook.com' });
});

test('flagged messages are re-checked at delete time and never deleted', async () => {
  const moved: string[] = [];
  mockFetch((url, init) => {
    if (url.includes('flagStatus')) return json({ value: [{ id: 'm1' }] });
    const body = JSON.parse(String(init!.body));
    moved.push(...body.requests.map((r: { url: string }) => r.url.split('/')[3]));
    return json({ responses: body.requests.map((r: { id: string }) => ({ id: r.id, status: 201 })) });
  });
  const r = await graphDelete('t', ['m0', 'm1', 'm2'], false);
  assert.deepEqual(moved, ['m0', 'm2']);
  assert.deepEqual(r.keptIds, ['m1']);
  assert.equal(r.count, 2);
});

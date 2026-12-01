import { test, expect } from '@playwright/test';

// Uses the fake IMAP server started by playwright.config.ts (port 9143). The shared IMAP code
// must be loaded with the test settings in place, so it's imported after setting them.
process.env.NODE_ENV = 'test';
process.env.EMAIL_CLEANER_TEST_IMAP_SERVER = '127.0.0.1:9143';
const creds = { user: 'tester@yahoo.com', pass: 'abcdefghijklmnop', host: 'imap.mail.yahoo.com' };

test('a scan cut short by the time budget resumes without skipping or repeating mail', async () => {
  const { imapScan } = await import('../../server-lib/imap.ts');
  const seen = new Set<string>();
  let cursor: string | undefined;
  let requests = 0;
  let flaggedKept = 0;
  do {
    // A 1 ms budget forces every request to stop after its first chunk, as a slow
    // mailbox would on Netlify's ~10 s function limit.
    const { status, body } = await imapScan({ ...creds, cursor }, { batchSize: 500, timeBudgetMs: 1 });
    expect(status).toBe(200);
    const groups = Object.values(body.domains as Record<string, { messageIds: string[]; starredKept?: number }>);
    const ids = groups.flatMap((g) => g.messageIds);
    flaggedKept += groups.reduce((n, g) => n + (g.starredKept || 0), 0);
    expect(body.totalScanned as number).toBeLessThanOrEqual(100);
    for (const id of ids) {
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
    cursor = (body.nextCursor as string | null) ?? undefined;
    requests++;
  } while (cursor);
  // 12 of the 1,200 fake messages are flagged: scanned, but never offered for deletion.
  expect(flaggedKept).toBe(12);
  expect(seen.size + flaggedKept).toBe(1200);
  expect(requests).toBe(12);
});

test('IMAP refuses to act on IDs from a mailbox the server has since rebuilt (UIDVALIDITY)', async () => {
  const { imapScan, imapDelete } = await import('../../server-lib/imap.ts');
  const { body } = await imapScan({ ...creds }, { batchSize: 10 });
  const ids = Object.values(body.domains as Record<string, { messageIds: string[] }>).flatMap((g) => g.messageIds);
  expect(ids[0]).toMatch(/^\d+:\d+$/);
  const stale = ids.map((id) => `999${id}`); // same UIDs, different mailbox identity
  const result = await imapDelete({ ...creds, messageIds: stale });
  expect(result.status).toBe(409);
  expect(String(result.body.error)).toContain('Nothing was deleted');
  const resumed = await imapScan({ ...creds, cursor: `999${body.nextCursor}` });
  expect(resumed.status).toBe(409);
  const legacy = await imapDelete({ ...creds, messageIds: ['5'] });
  expect(legacy.status).toBe(400);
});

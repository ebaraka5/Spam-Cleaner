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
  do {
    // A 1 ms budget forces every request to stop after its first chunk, as a slow
    // mailbox would on Netlify's ~10 s function limit.
    const { status, body } = await imapScan({ ...creds, cursor }, { batchSize: 500, timeBudgetMs: 1 });
    expect(status).toBe(200);
    const ids = Object.values(body.domains as Record<string, { messageIds: string[] }>).flatMap((g) => g.messageIds);
    expect(ids.length).toBeLessThanOrEqual(100);
    for (const id of ids) {
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
    cursor = (body.nextCursor as string | null) ?? undefined;
    requests++;
  } while (cursor);
  expect(seen.size).toBe(1200);
  expect(requests).toBe(12);
});

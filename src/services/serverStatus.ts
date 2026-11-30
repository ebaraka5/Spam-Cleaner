/**
 * Whether the Email Cleaner Node server is behind this site. On static hosting
 * (Netlify, GitHub Pages) /api/health returns the HTML page instead of JSON, so
 * Yahoo/IMAP, which needs the server, is unavailable.
 */
let cached: Promise<boolean> | null = null;

export function checkImapAvailable(): Promise<boolean> {
  if (!cached) {
    cached = (async () => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const res = await fetch('/api/health', { cache: 'no-store', signal: controller.signal });
        clearTimeout(timer);
        if (!res.ok || !(res.headers.get('content-type') || '').includes('application/json')) return false;
        const body = await res.json();
        return body?.ok === true && body?.imap === true;
      } catch {
        return false;
      }
    })();
  }
  return cached;
}

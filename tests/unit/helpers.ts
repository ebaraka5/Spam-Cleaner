import { afterEach } from 'node:test';

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const realFetch = globalThis.fetch;
/** Replaces fetch for one test; restored automatically afterwards. */
export function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init)) as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = realFetch;
});

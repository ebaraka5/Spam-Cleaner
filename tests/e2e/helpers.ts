import { expect, type BrowserContext, type Page, type Locator } from '@playwright/test';
import { readFileSync } from 'node:fs';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

// ---------- page helpers ----------
export const metric = async (page: Page, label: string) => {
  const text = await page.innerText('body');
  const m = text.match(new RegExp(`${label}\\s+([\\d,.]+)`));
  return m ? Number(m[1].replace(/,/g, '')) : NaN;
};
export const row = (page: Page, domain: string): Locator =>
  page.locator('div.group', { has: page.locator(`span.font-mono:text-is("${domain}")`) });
export const rowCount = async (page: Page, domain: string) =>
  Number((await row(page, domain).locator('span.font-bold').first().innerText()).replace(/,/g, ''));
export const selectedCount = async (page: Page) =>
  Number((await page.innerText('body')).match(/(\d+) domains? selected/)?.[1] ?? 0);
export const dialogError = (page: Page) => page.locator('[role="dialog"] div.bg-rose-50 span.break-words').first();

export async function openConnect(page: Page, tab: 'Gmail' | 'Outlook' | 'Yahoo') {
  await page.click(`header button:has-text("${tab}")`);
  await page.click('main button:has-text("Connect")');
  await expect(page.locator('[role="dialog"]')).toBeVisible();
}

// ---------- Gmail API ----------
export interface GmailMock {
  mode: 'ok' | 'expired';
  /** Starred message IDs (Gmail's STARRED label). */
  starred: Set<string>;
  messages: Array<{ id: string; from: string }>;
  trashed: Set<string>;
}
export async function mockGmail(context: BrowserContext, count = 40): Promise<GmailMock> {
  const state: GmailMock = { mode: 'ok', messages: [], trashed: new Set(), starred: new Set(['g1']) };
  for (let i = 0; i < count; i++) {
    state.messages.push({ id: 'g' + i, from: i % 2 ? 'Deals <offers@e.shop.com>' : 'Bank <alerts@alerts.chase.com>' });
  }
  await context.route('https://gmail.googleapis.com/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const reply = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (state.mode === 'expired') return reply({ error: { message: 'Invalid Credentials' } }, 401);
    if (url.pathname.endsWith('/profile')) return reply({ emailAddress: 'tester@gmail.com' });
    if (url.pathname.endsWith('/messages')) {
      if ((url.searchParams.get('q') || '').includes('is:starred')) return reply({ messages: [...state.starred].map((id) => ({ id })) });
      return reply({ messages: state.messages.filter((m) => !state.trashed.has(m.id)).map((m) => ({ id: m.id })) });
    }
    if (url.pathname.endsWith('/batchDelete')) return reply({ error: { message: 'Insufficient Permission' } }, 403);
    if (url.pathname.endsWith('/batchModify')) {
      JSON.parse(req.postData()!).ids.forEach((id: string) => {
        if (state.starred.has(id)) throw new Error(`starred message ${id} was sent for deletion`);
        state.trashed.add(id);
      });
      return reply({});
    }
    const id = url.pathname.split('/').pop()!;
    const m = state.messages.find((x) => x.id === id)!;
    return reply({
      id,
      sizeEstimate: 50 * 1024,
      snippet: 'hello',
      labelIds: state.starred.has(id) ? ['INBOX', 'STARRED'] : ['INBOX'],
      payload: { headers: [{ name: 'From', value: m.from }, { name: 'Subject', value: 'Subject ' + id }, { name: 'Date', value: 'Mon, 1 Jan 2024 10:00:00 +0000' }] },
    });
  });
  return state;
}

// ---------- Microsoft Graph ----------
export interface GraphMock {
  tokensSeen: string[];
  /** Tokens the fake Graph accepts. */
  accept: (token: string) => 'ok' | 'expired' | 'no-mail' | 'invalid';
}
export async function mockGraph(context: BrowserContext, accept: GraphMock['accept']): Promise<GraphMock> {
  const state: GraphMock = { tokensSeen: [], accept };
  await context.route('https://graph.microsoft.com/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const token = (req.headers()['authorization'] || '').replace(/^Bearer /, '');
    state.tokensSeen.push(token);
    const reply = (status: number, body: unknown) =>
      route.fulfill({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(body) });
    const verdict = state.accept(token);
    if (verdict === 'expired') return reply(401, { error: { code: 'InvalidAuthenticationToken', message: 'Lifetime validation failed, the token is expired.' } });
    if (verdict === 'invalid') return reply(401, { error: { code: 'InvalidAuthenticationToken', message: 'IDX14100: JWT is not well formed, there are no dots (.).' } });
    const url = req.url();
    if (verdict === 'no-mail' && url.includes('mailFolders')) return reply(403, { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } });
    if (url.includes('flagStatus')) return reply(200, { value: [] });
    if (url.includes('/$batch')) {
      const requests = JSON.parse(req.postData()!).requests;
      return reply(200, { responses: requests.map((r: { id: string }) => ({ id: r.id, status: 201 })) });
    }
    if (url.includes('/me?')) return reply(200, { mail: 'me@outlook.com' });
    if (url.includes('mailFolders/inbox?')) return reply(200, { id: 'INBOX' });
    if (url.includes('/messages')) {
      return reply(200, {
        value: Array.from({ length: 12 }, (_, i) => ({
          id: 'm' + i,
          from: { emailAddress: { address: i % 2 ? 'deals@e.shop.com' : 'news@news.site.com' } },
          subject: 'S' + i,
          receivedDateTime: '2024-05-01T00:00:00Z',
        })),
      });
    }
    return reply(200, {});
  });
  return state;
}

// ---------- Microsoft sign-in (login.microsoftonline.com) ----------
export const MS_CLIENT_ID: string = JSON.parse(readFileSync(new URL('../../microsoft-auth-config.json', import.meta.url), 'utf8')).clientId;
const TID = '9188040d-6c67-4c5b-b112-36a304b66dad';
const OID = '00000000-0000-0000-aaaa-bbbbbbbbbbbb';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

export interface MicrosoftLoginMock {
  grants: string[];
  scopes: string | null;
  /** Set to make the authorize step fail with this AADSTS message. */
  authorizeError: string | null;
}
export async function mockMicrosoftLogin(context: BrowserContext): Promise<MicrosoftLoginMock> {
  const state: MicrosoftLoginMock = { grants: [], scopes: null, authorizeError: null };
  let nonce: string | null = null;
  let issued = 0;
  await context.route(/https:\/\/login\.microsoftonline\.com\/.*/, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const json = (o: unknown) => route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify(o) });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (url.pathname.includes('openid-configuration')) {
      return json({
        authorization_endpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
        token_endpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
        end_session_endpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/logout',
        issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
        jwks_uri: 'https://login.microsoftonline.com/common/discovery/v2.0/keys',
      });
    }
    if (url.pathname.includes('discovery/instance')) {
      return json({
        tenant_discovery_endpoint: 'https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration',
        metadata: [{ preferred_network: 'login.microsoftonline.com', preferred_cache: 'login.windows.net', aliases: ['login.microsoftonline.com', 'login.windows.net', 'login.microsoft.com', 'sts.windows.net'] }],
      });
    }
    if (url.pathname.endsWith('/authorize')) {
      const p = url.searchParams;
      nonce = p.get('nonce');
      state.scopes = p.get('scope');
      expect(p.get('client_id')).toBe(MS_CLIENT_ID);
      const params = new URLSearchParams(
        state.authorizeError
          ? { error: 'invalid_request', error_description: state.authorizeError, state: p.get('state')! }
          : { code: 'auth-code', state: p.get('state')!, client_info: b64({ uid: OID, utid: TID }) }
      );
      const sep = (p.get('response_mode') || 'fragment') === 'query' ? '?' : '#';
      return route.fulfill({ status: 302, headers: { location: p.get('redirect_uri') + sep + params } });
    }
    if (url.pathname.endsWith('/token')) {
      state.grants.push(new URLSearchParams(req.postData()!).get('grant_type')!);
      const now = Math.floor(Date.now() / 1000);
      issued++;
      const idToken =
        b64({ alg: 'none', typ: 'JWT' }) + '.' +
        b64({ aud: MS_CLIENT_ID, iss: `https://login.microsoftonline.com/${TID}/v2.0`, iat: now, nbf: now, exp: now + 3600, nonce, oid: OID, tid: TID, sub: 's', name: 'Pat Tester', preferred_username: 'pat@outlook.com', ver: '2.0' }) + '.';
      // expires_in 200s is inside MSAL's 5-minute renewal window, so later requests renew silently.
      return json({
        token_type: 'Bearer', scope: 'User.Read Mail.ReadWrite openid profile offline_access', expires_in: 200, ext_expires_in: 200,
        access_token: 'ms-access-' + issued, refresh_token: 'refresh-' + issued, id_token: idToken, client_info: b64({ uid: OID, utid: TID }),
      });
    }
    return route.fulfill({ status: 404, headers: CORS, body: '{}' });
  });
  return state;
}

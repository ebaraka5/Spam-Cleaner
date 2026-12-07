/**
 * IMAP servers the backend is allowed to connect to. Restricting this stops the
 * server from being used to reach arbitrary hosts/ports (SSRF) on a visitor's behalf.
 * All connections use implicit TLS on port 993.
 */
export const ALLOWED_IMAP_HOSTS: Array<{ host: string; label: string }> = [
  { host: 'imap.mail.yahoo.com', label: 'Yahoo Mail' },
  { host: 'imap.aol.com', label: 'AOL Mail' },
  { host: 'imap.gmail.com', label: 'Gmail (IMAP)' },
  { host: 'outlook.office365.com', label: 'Outlook / Hotmail (IMAP)' },
  { host: 'imap.mail.me.com', label: 'iCloud Mail' },
  { host: 'imap.zoho.com', label: 'Zoho Mail' },
  { host: 'imap.fastmail.com', label: 'Fastmail' },
  { host: 'imap.gmx.com', label: 'GMX' },
];

export const IMAP_PORT = 993;
export const DEFAULT_IMAP_HOST = 'imap.mail.yahoo.com';

export const isAllowedImapHost = (host: unknown): host is string =>
  typeof host === 'string' && ALLOWED_IMAP_HOSTS.some((h) => h.host === host.trim().toLowerCase());

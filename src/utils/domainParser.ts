import addressparser from 'addressparser';

/** Group name for messages whose sender address can't be parsed (not a real domain). */
export const UNKNOWN_SENDER_DOMAIN = '(unknown sender)';

/**
 * Extracts a normalized domain from an RFC 2822 sender string.
 * e.g. "Substack Newsletters <daily@updates.substack.com>" -> "substack.com" or "updates.substack.com"
 */
export function extractDomain(senderString: string): { domain: string; email: string; name: string } {
  if (!senderString || typeof senderString !== 'string') {
    return { domain: UNKNOWN_SENDER_DOMAIN, email: '', name: 'Unknown' };
  }

  try {
    const parsed = addressparser(senderString);
    if (parsed && parsed.length > 0 && parsed[0].address) {
      const email = parsed[0].address.toLowerCase().trim();
      const name = parsed[0].name || email.split('@')[0];
      const parts = email.split('@');
      const domain = parts.length > 1 && parts[parts.length - 1].trim() ? parts[parts.length - 1].trim() : UNKNOWN_SENDER_DOMAIN;
      return { domain: domain.toLowerCase(), email, name };
    }
  } catch {
    // fallback regex parser
  }

  // Fallback regex if addressparser fails
  const emailMatch = senderString.match(/<([^>]+)>/) || senderString.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  if (emailMatch && emailMatch[1]) {
    const email = emailMatch[1].toLowerCase().trim();
    const parts = email.split('@');
    const domain = parts.length > 1 && parts[parts.length - 1].trim() ? parts[parts.length - 1].trim() : UNKNOWN_SENDER_DOMAIN;
    return { domain: domain.toLowerCase(), email, name: senderString.split('<')[0].trim() || domain };
  }

  return { domain: UNKNOWN_SENDER_DOMAIN, email: '', name: senderString };
}

type Category = 'newsletters' | 'promotions' | 'social' | 'notifications' | 'receipts' | 'finance' | 'other';

/** True when `domain` is `root` or a subdomain of it (e.g. alerts.chase.com under chase.com). */
export function isDomainOrSubdomain(domain: string, root: string): boolean {
  return domain === root || domain.endsWith('.' + root);
}

/**
 * True when `label` appears as a subdomain label, e.g. "e" in "e.amazon.com".
 * The registrable part (last two labels) is ignored, so "apple.com" never
 * matches the "e" label just because it contains the letters "e.".
 */
function hasSubdomainLabel(domain: string, labels: string[]): boolean {
  const parts = domain.split('.').slice(0, -2);
  return parts.some((p) => labels.includes(p));
}

const RULES: Array<{ category: Category; isSafeSender: boolean; roots: string[]; labels?: string[] }> = [
  // Checked in order: the safety-critical categories come first so they win any tie.
  {
    category: 'finance',
    isSafeSender: true,
    roots: [
      'chase.com', 'bankofamerica.com', 'wellsfargo.com', 'citi.com', 'paypal.com', 'venmo.com',
      'stripe.com', 'irs.gov', 'gov', 'fidelity.com', 'vanguard.com', 'schwab.com',
      'capitalone.com', 'americanexpress.com', 'discover.com', 'coinbase.com', 'usbank.com',
    ],
  },
  {
    category: 'receipts',
    isSafeSender: true,
    roots: [
      // Account security senders: password resets, sign-in alerts, 2FA codes.
      'accounts.google.com', 'id.apple.com', 'account.microsoft.com', 'accountprotection.microsoft.com',
      // Receipts and billing.
      'apple.com', 'uber.com', 'lyft.com', 'steampowered.com', 'anthropic.com', 'openai.com',
    ],
    labels: ['receipts', 'receipt', 'billing', 'invoices', 'invoice'],
  },
  {
    category: 'newsletters',
    isSafeSender: false,
    roots: [
      'substack.com', 'medium.com', 'mailchimp.com', 'beehiiv.com', 'convertkit.com',
      'morningbrew.com', 'nytimes.com', 'wsj.com', 'theverge.com', 'techcrunch.com',
      'axios.com', 'theatlantic.com', 'wired.com', 'ghost.io',
    ],
    labels: ['newsletter', 'newsletters'],
  },
  {
    category: 'social',
    isSafeSender: false,
    roots: [
      'linkedin.com', 'twitter.com', 'x.com', 'facebookmail.com', 'instagram.com',
      'reddit.com', 'redditmail.com', 'pinterest.com', 'tiktok.com', 'quora.com',
    ],
  },
  {
    category: 'promotions',
    isSafeSender: false,
    roots: [
      'amazon.com', 'target.com', 'walmart.com', 'bestbuy.com', 'ebay.com', 'shein.com', 'temu.com',
      'aliexpress.com', 'doordash.com', 'ubereats.com', 'instacart.com', 'groupon.com', 'wayfair.com',
    ],
    labels: ['promotions', 'promo', 'marketing', 'e', 'mailer', 'deals', 'offers'],
  },
  {
    category: 'notifications',
    isSafeSender: false,
    roots: [
      'github.com', 'gitlab.com', 'jira.com', 'atlassian.com', 'slack.com', 'slackmail.com',
      'zoom.us', 'notion.so', 'figma.com', 'linear.app',
    ],
    labels: ['notifications', 'notification', 'alerts', 'noreply', 'no-reply'],
  },
];

/**
 * Categorize a domain based on well-known senders and subdomain conventions.
 */
export function categorizeDomain(domain: string): { category: Category; isSafeSender: boolean } {
  const d = domain.toLowerCase();

  // Promotional subdomains of a safe sender (e.g. "marketing.chase.com") stay safe:
  // being cautious costs a click, misfiling a bank costs an email you needed.
  for (const rule of RULES) {
    if (rule.roots.some((root) => isDomainOrSubdomain(d, root))) {
      return { category: rule.category, isSafeSender: rule.isSafeSender };
    }
  }
  for (const rule of RULES) {
    if (rule.labels && hasSubdomainLabel(d, rule.labels)) {
      return { category: rule.category, isSafeSender: rule.isSafeSender };
    }
  }
  return { category: 'other', isSafeSender: false };
}

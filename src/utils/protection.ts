import type { ProviderType } from '../types/provider.ts';
import { isDomainOrSubdomain } from './domainParser.ts';

/** Protected by default for every provider. Protecting a domain also covers its subdomains. */
export const DEFAULT_PROTECTED_DOMAINS = ['chase.com', 'paypal.com', 'receipts.apple.com', 'accounts.google.com'];

/** Returns the protection rule covering `domain` (itself or a parent domain), if any. */
export function findProtectingRule(domain: string, rules: Set<string>): string | undefined {
  const d = domain.toLowerCase();
  for (const rule of rules) {
    if (isDomainOrSubdomain(d, rule)) return rule;
  }
  return undefined;
}

export const isDomainProtected = (domain: string, rules: Set<string>) => findProtectingRule(domain, rules) !== undefined;

const storageKey = (provider: ProviderType) => `ec_protected_domains_${provider}`;
const allowedKey = (provider: ProviderType) => `ec_unprotected_domains_${provider}`;

/**
 * Important senders (banks, payments, receipts, account security) are protected
 * automatically when a scan finds them. A domain the user explicitly unprotected is
 * remembered here so it isn't re-protected behind their back.
 */
export function loadUnprotectedDomains(provider: ProviderType): Set<string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(allowedKey(provider)) || '[]');
    if (Array.isArray(parsed)) return new Set(parsed.filter((d): d is string => typeof d === 'string'));
  } catch {
    // ignore
  }
  return new Set();
}

export function saveUnprotectedDomains(provider: ProviderType, domains: Set<string>) {
  try {
    localStorage.setItem(allowedKey(provider), JSON.stringify([...domains]));
  } catch {
    // Not fatal.
  }
}

export function loadProtectedDomains(provider: ProviderType): Set<string> {
  try {
    const raw = localStorage.getItem(storageKey(provider));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return new Set(parsed.filter((d): d is string => typeof d === 'string'));
    }
  } catch {
    // Storage unavailable or corrupt: fall back to defaults.
  }
  return new Set(DEFAULT_PROTECTED_DOMAINS);
}

export function saveProtectedDomains(provider: ProviderType, rules: Set<string>) {
  try {
    localStorage.setItem(storageKey(provider), JSON.stringify([...rules]));
  } catch {
    // Not fatal: protection still applies for this session.
  }
}

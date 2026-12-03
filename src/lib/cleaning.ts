export const PUBLIC_MAILBOX_PROVIDERS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "ymail.com",
  "hotmail.com",
  "outlook.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "protonmail.com",
  "proton.me",
]);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isBlankEmail(email: string | null | undefined): boolean {
  return !email || email.trim().length === 0;
}

export function isValidEmail(email: string): boolean {
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  if ((trimmed.match(/@/g) || []).length !== 1) return false;
  return EMAIL_REGEX.test(trimmed);
}

export function extractEmailDomain(email: string): string {
  const parts = email.trim().toLowerCase().split("@");
  return parts.length === 2 ? parts[1] : "";
}

export function normalizeDomain(raw: string | null | undefined): string {
  if (!raw) return "";
  let d = raw.trim().toLowerCase();
  d = d.replace(/^https?:\/\//, "");
  d = d.replace(/^www\./, "");
  d = d.split("/")[0].split("?")[0].split("#")[0];
  d = d.replace(/:\d+$/, "");
  return d.trim();
}

const MULTI_PART_TLDS = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "com.au",
  "net.au",
  "co.in",
  "com.br",
  "co.jp",
  "co.nz",
  "com.sg",
  "co.za",
  "com.mx",
]);

function getDomainRoot(domain: string): { sld: string; registrable: string } {
  const parts = domain.split(".").filter(Boolean);
  if (parts.length < 2) return { sld: domain, registrable: domain };
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return {
      sld: parts[parts.length - 3],
      registrable: `${parts[parts.length - 3]}.${lastTwo}`,
    };
  }
  return {
    sld: parts[parts.length - 2],
    registrable: lastTwo,
  };
}

export function isPersonalEmail(email: string, companyDomain: string): boolean {
  const emailDomain = extractEmailDomain(email);
  if (!emailDomain) return false;
  if (!PUBLIC_MAILBOX_PROVIDERS.has(emailDomain)) return false;

  const normCompany = normalizeDomain(companyDomain);
  // Exception: when company domain is the same as the email provider
  if (normCompany && normCompany === emailDomain) {
    return false;
  }
  return true;
}

export function isDomainMatch(email: string, companyDomain: string): boolean {
  const emailDomain = extractEmailDomain(email);
  const normCompany = normalizeDomain(companyDomain);

  // If no company domain is provided in the CSV, we cannot prove a mismatch
  if (!normCompany) return true;
  if (!emailDomain) return false;

  if (emailDomain === normCompany) return true;

  const emailRoot = getDomainRoot(emailDomain);
  const companyRoot = getDomainRoot(normCompany);

  // Exact registrable domain match (handles subdomains like mail.acme.com vs acme.com)
  if (emailRoot.registrable === companyRoot.registrable) return true;

  // Same company name across different TLDs (e.g., pat@acme.io vs acme.com)
  if (emailRoot.sld.length >= 2 && emailRoot.sld === companyRoot.sld) {
    return true;
  }

  return false;
}

const PREFIX_REGEX = /^(?:dr|prof|professor|mr|mrs|ms|miss|sir)\.?(?=\s|$)/i;
// Strip emojis & non-name symbols while keeping Unicode letters, spaces, hyphens, apostrophes
const SYMBOLS_REGEX = /[^\p{L}\s'-]/gu;

export function cleanPersonName(rawName: string | null | undefined): string {
  if (!rawName) return "";
  let current = rawName.trim();
  if (!current) return "";

  let removedSomething = false;

  // Remove leading prefixes (repeat in case of "Prof. Dr. ...")
  while (true) {
    const match = current.match(PREFIX_REGEX);
    if (!match) break;
    current = current.slice(match[0].length).trim();
    removedSomething = true;
  }

  // Remove emojis and other symbols
  const withoutSymbols = current.replace(SYMBOLS_REGEX, "").replace(/\s+/g, " ").trim();
  if (withoutSymbols !== current) {
    removedSomething = true;
  }
  current = withoutSymbols;

  if (!current) return "";

  const words = current.split(/\s+/).filter(Boolean);
  // Per spec: if a prefix or symbol came off and more than one word is left, keep only the first word
  if (removedSomething && words.length > 1) {
    return words[0];
  }

  return words.join(" ");
}

const COMPANY_SUFFIX_REGEX =
  /(?:,?\s+(?:pte\.?\s*ltd\.?|co\.?,?\s*ltd\.?|pvt\.?\s*ltd\.?|ltd\.?|inc\.?|incorporated|llp|llc|corp\.?|corporation|limited|gmbh|plc|lp|s\.a\.|b\.v\.|co\.?))+\s*$/i;

export function cleanCompanyName(rawName: string | null | undefined): string {
  if (!rawName) return "";
  let name = rawName.trim();
  if (!name) return "";

  // Handle patterns like "TFWW, Inc (TForce Worldwide)" -> "TForce Worldwide"
  const parenMatch = name.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
  if (parenMatch) {
    const beforeParen = parenMatch[1].trim();
    const insideParen = parenMatch[2].trim();
    const beforeStripped = beforeParen.replace(COMPANY_SUFFIX_REGEX, "").trim();
    // If the part before parentheses had a corporate suffix or is a short acronym, prefer the parenthetical full name
    if (
      beforeStripped !== beforeParen ||
      (beforeStripped.length <= 6 && insideParen.length > beforeStripped.length)
    ) {
      name = insideParen;
    } else {
      name = beforeParen;
    }
  }

  // Remove extra headlines like "Forceget Supply Chain Logistics - Powered by AI"
  name = name.replace(/\s+(?:-+|—|\||:)\s+.*$/, "").trim();

  // Remove corporate suffixes (may appear multiple times, e.g. "Co., Ltd.")
  let prev: string;
  do {
    prev = name;
    name = name.replace(COMPANY_SUFFIX_REGEX, "").trim();
  } while (name !== prev);

  // Clean trailing punctuation
  name = name.replace(/[,.\s]+$/, "").trim();

  return name;
}

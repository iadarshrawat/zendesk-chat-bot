import { resolveSupportBrand } from '../../../config/brands/index.js';
import { PRODUCT_PORTFOLIO } from '../../../config/productPortfolio/index.js';

const BASE_DOMAINS = ['mrbrands.com', 'comfortzoneproducts.com', 'mrbrands.zendesk.com'];
const DOMAIN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function normalizeOfficialDomains(value) {
  const domains = [...new Set((Array.isArray(value) ? value : String(value || '').split(','))
    .map(domain => String(domain).trim().toLowerCase()).filter(Boolean))];
  if (domains.some(domain => !DOMAIN_PATTERN.test(domain))) throw new TypeError('Official link domains must be hostnames without schemes or paths');
  return domains;
}

export function officialDomains(brand) {
  const supportBrand = resolveSupportBrand(brand);
  const configured = supportBrand?.officialDomains;
  if (configured?.length) return configured;
  if (process.env.BOT_OFFICIAL_LINK_DOMAINS) return normalizeOfficialDomains(process.env.BOT_OFFICIAL_LINK_DOMAINS);
  const portfolioDomains = supportBrand?.key === 'mr-brand' ? PRODUCT_PORTFOLIO.flatMap(item => item.officialDomains || []) : [];
  return normalizeOfficialDomains([...BASE_DOMAINS, ...portfolioDomains]);
}

/** Exact domain boundaries prevent lookalike hosts and userinfo URL tricks. */
export function isOfficialCustomerUrl(value, brand) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
    if (/\/sc\/attachments\/|\/attachments\/token\//i.test(url.pathname)) return false;
    return officialDomains(brand).some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
  } catch { return false; }
}

/** Preserve source URLs internally; use buttonOnly at delivery to keep the
 * visible explanation and link labels free of clickable inline links. */
export function customerLinkMessage(text, brand, { buttonOnly = false } = {}) {
  const links = new Map();
  const add = (label, url) => {
    if (!isOfficialCustomerUrl(url, brand)) return false;
    if (!links.has(url)) links.set(url, { text: label.replace(/[*_`<>]/g, '').trim().slice(0, 40) || 'Official website', uri: url });
    return true;
  };
  let cleaned = String(text || '').replace(/!?\[([^\]\n]+)\]\(([^\s<>]+)\)/gi,
    (match, label, url) => add(label, url) && !buttonOnly ? match : label);
  // HTML links and images never bypass the same URL policy.
  cleaned = cleaned.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_match, url, label) => add(label, url) && !buttonOnly ? `[${label}](${url})` : label);
  cleaned = cleaned.replace(/<(https?:\/\/[^<>]+)>/gi, '$1').replace(/<[^>]*>/g, '');
  cleaned = cleaned.replace(/https?:\/\/[^\s<>"']+/gi, match => {
    const url = match.replace(/[).,;!?]+$/, '');
    return isOfficialCustomerUrl(url, brand) ? (add('Official website', url), buttonOnly ? `Official website${match.slice(url.length)}` : match) : '';
  }).replace(/\bwww\.[a-z0-9.-]+\.[a-z]{2,63}(?:\/[^\s<>]*)?/gi, match => {
    const address=match.replace(/[).,;!?]+$/, '');
    const url=`https://${address}`;
    return isOfficialCustomerUrl(url, brand) ? (add('Official website', url), buttonOnly ? `Official website${match.slice(address.length)}` : match) : '';
  }).replace(/[ \t]+\n/g, '\n').trim();
  cleaned ||= 'I could not verify an official website link for that resource. You can continue asking for help here.';
  return { text: cleaned, links: [...links.values()].slice(0, 3), brand };
}

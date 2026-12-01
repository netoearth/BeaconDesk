const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'ref',
  'ref_src',
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
  'spm',
]);

export function canonicalizeUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return '';
    }
    url.hostname = url.hostname.toLowerCase();
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(key.toLowerCase()) || key.toLowerCase().startsWith('utm_')) {
        url.searchParams.delete(key);
      }
    }
    url.hash = '';
    if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
      url.pathname = url.pathname.slice(0, -1);
    }
    return url.toString();
  } catch {
    return '';
  }
}

export function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Checks whether an IPv4/IPv6 literal or hostname targets loopback, private RFC1918,
 * link-local metadata, or internal hostnames (SSRF prevention per PRD §14.2).
 */
export function isBlockedIpOrHost(hostOrIp: string): boolean {
  const host = hostOrIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;

  if (
    host === 'localhost' ||
    host === 'localhost.localdomain' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::'
  ) {
    return true;
  }

  // IPv6 private / link-local / mapped IPv4
  if (host.includes(':')) {
    const normalized = host.toLowerCase();
    if (
      normalized.startsWith('fe80:') ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('::ffff:127.') ||
      normalized.startsWith('::ffff:10.') ||
      normalized.startsWith('::ffff:192.168.') ||
      normalized.startsWith('::ffff:169.254.')
    ) {
      return true;
    }
    if (normalized.startsWith('::ffff:172.')) {
      const rest = normalized.replace('::ffff:', '');
      return isBlockedIpOrHost(rest);
    }
    return false;
  }

  // IPv4 dotted quad check
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((n) => Number(n));
    if (octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) {
      return true;
    }
    const [a, b] = octets;
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 10) return true; // 10.0.0.0/8 private
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  }

  return false;
}

export function validateExternalFetchUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: '无效的 URL 格式' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: '仅允许 http 或 https 协议' };
  }

  if (isBlockedIpOrHost(parsed.hostname)) {
    return { ok: false, reason: '出于安全策略，禁止访问内网、本地回环或元数据地址' };
  }

  return { ok: true, url: parsed };
}

export function stripHtmlToCleanText(html: string): string {
  if (!html) return '';
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<\/(p|div|h1|h2|h3|h4|h5|h6|li|tr|blockquote|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function detectLanguage(text: string): 'zh' | 'en' | 'mixed' {
  if (!text) return 'en';
  const cjkMatches = text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  const latinMatches = text.match(/[a-zA-Z]/g)?.length ?? 0;
  if (cjkMatches > 20 && cjkMatches >= latinMatches * 0.25) return 'zh';
  if (cjkMatches > 5 && latinMatches > 40) return 'mixed';
  return cjkMatches > latinMatches ? 'zh' : 'en';
}

export function estimateReadingTimeMinutes(text: string): number {
  if (!text) return 1;
  const cjkChars = text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  const nonCjkWords = text
    .replace(/[\u4e00-\u9fff]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  const minutes = Math.ceil(cjkChars / 420 + nonCjkWords / 220);
  return Math.max(1, Math.min(60, minutes));
}

export type ParsedProxyProtocol = 'http' | 'https' | 'socks5' | 'socks4';

export interface ParsedProxyUrl {
  protocol: ParsedProxyProtocol;
  host: string;
  port: number;
  username: string;
  password: string;
}

export function parseProxyUrl(raw: string): { ok: true; value: ParsedProxyUrl } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: '代理地址不能为空' };
  }
  const normalizedInput = /^[a-z0-9]+:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(normalizedInput);
  } catch {
    return { ok: false, error: '代理 URL 格式无效，例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:10808' };
  }

  const rawProto = parsed.protocol.replace(/:$/, '').toLowerCase();
  let protocol: ParsedProxyProtocol;
  if (rawProto === 'http') protocol = 'http';
  else if (rawProto === 'https') protocol = 'https';
  else if (rawProto === 'socks5' || rawProto === 'socks5h' || rawProto === 'socks') protocol = 'socks5';
  else if (rawProto === 'socks4' || rawProto === 'socks4a') protocol = 'socks4';
  else {
    return { ok: false, error: '代理仅支持 HTTP / HTTPS / SOCKS5 / SOCKS4 协议' };
  }

  const host = parsed.hostname.trim().replace(/^\[|\]$/g, '');
  if (!host) {
    return { ok: false, error: '代理主机地址不能为空' };
  }

  const defaultPort = protocol === 'https' ? 443 : protocol === 'http' ? 80 : 1080;
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: '代理端口必须为 1–65535 之间的整数' };
  }

  const safeDecode = (v: string) => {
    try {
      return decodeURIComponent(v);
    } catch {
      return v;
    }
  };

  return {
    ok: true,
    value: {
      protocol,
      host,
      port,
      username: parsed.username ? safeDecode(parsed.username) : '',
      password: parsed.password ? safeDecode(parsed.password) : '',
    },
  };
}

export function formatProxyDisplayUrl(
  protocol: ParsedProxyProtocol,
  host: string,
  port: number
): string {
  if (!host) return '';
  const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${protocol}://${formattedHost}:${port}`;
}

export function shouldBypassProxy(targetHostname: string, bypassHosts: string): boolean {
  const host = targetHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || !bypassHosts.trim()) return false;
  const rules = bypassHosts
    .split(/[\s,;]+/)
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  for (const rule of rules) {
    if (rule === '*') return true;
    if (rule === host) return true;
    if (rule.startsWith('*.')) {
      const suffix = rule.slice(1); // ".example.com"
      if (host.endsWith(suffix) || host === suffix.slice(1)) return true;
    } else if (rule.startsWith('.')) {
      if (host.endsWith(rule) || host === rule.slice(1)) return true;
    } else if (host.endsWith(`.${rule}`)) {
      return true;
    }
  }
  return false;
}


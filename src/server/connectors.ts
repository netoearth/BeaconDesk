import dns from 'node:dns/promises';
import tls from 'node:tls';
import { XMLParser } from 'fast-xml-parser';
import type { CommunityComment, ContentType, IntelSource } from '../core/types';
import {
  isBlockedIpOrHost,
  stripHtmlToCleanText,
  validateExternalFetchUrl,
} from '../core/urlAndSanitize';
import { getConnectorSecrets, getDb } from './db';
import { fetchWithOptionalDispatcher } from './proxy';

export interface RawFetchedEntry {
  externalId: string;
  url: string;
  title: string;
  author: string;
  publishedAt: string;
  rawContent: string;
  cleanContent: string;
  contentType: ContentType;
  communityComments?: CommunityComment[];
}

export interface ConnectorFetchResult {
  entries: RawFetchedEntry[];
  nextCursor: string | null;
  notModified?: boolean;
  note?: string;
}

async function assertSafeHostname(hostname: string): Promise<void> {
  if (isBlockedIpOrHost(hostname)) {
    throw new Error(`目标地址 (${hostname}) 属于受限内网或本地地址，已拦截请求`);
  }
  try {
    const records = await dns.lookup(hostname, { all: true });
    for (const rec of records) {
      if (isBlockedIpOrHost(rec.address)) {
        throw new Error(`DNS 解析结果包含受限内网地址 (${rec.address})，已拦截请求`);
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('已拦截')) throw err;
  }
}

export async function safeExternalFetch(
  rawUrl: string,
  options?: {
    etag?: string | null;
    headers?: Record<string, string>;
    timeoutMs?: number;
    signal?: AbortSignal;
  }
): Promise<Response> {
  if (options?.signal?.aborted) {
    throw new DOMException('同步已被中断', 'AbortError');
  }

  const checked = validateExternalFetchUrl(rawUrl);
  if (!checked.ok) {
    throw new Error(checked.reason);
  }

  await assertSafeHostname(checked.url.hostname);

  if (options?.signal?.aborted) {
    throw new DOMException('同步已被中断', 'AbortError');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? 12_000);
  const combinedSignal = options?.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;

  try {
    const headers: Record<string, string> = {
      'User-Agent': 'BeaconDesk/1.0 (+https://localhost)',
      Accept:
        'application/rss+xml, application/atom+xml, application/xml, text/xml, application/json, text/html',
      ...(options?.headers ?? {}),
    };
    if (options?.etag) headers['If-None-Match'] = options.etag;

    let currentUrl = checked.url.toString();
    for (let hop = 0; hop < 4; hop++) {
      const res = await fetchWithOptionalDispatcher(
        currentUrl,
        {
          headers,
          signal: combinedSignal,
          redirect: 'manual',
        },
        'sources'
      );

      if (res.status >= 300 && res.status < 400 && res.status !== 304) {
        const location = res.headers.get('location');
        if (!location) throw new Error(`上游返回重定向 (${res.status}) 但缺少 Location`);
        const nextUrl = new URL(location, currentUrl).toString();
        const nextCheck = validateExternalFetchUrl(nextUrl);
        if (!nextCheck.ok) {
          throw new Error(`重定向目标被安全策略拦截：${nextCheck.reason}`);
        }
        await assertSafeHostname(nextCheck.url.hostname);
        currentUrl = nextCheck.url.toString();
        continue;
      }

      return res;
    }

    throw new Error('重定向次数过多，已中止请求');
  } finally {
    clearTimeout(timer);
  }
}

function safeIsoDate(raw: unknown): string {
  if (!raw) return new Date().toISOString();
  const ts = Date.parse(String(raw));
  return Number.isNaN(ts) ? new Date().toISOString() : new Date(ts).toISOString();
}

function parseRssOrAtomXml(
  xmlText: string,
  baseUrl: string,
  contentType: ContentType = 'article'
): RawFetchedEntry[] {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    trimValues: true,
  });
  const doc = parser.parse(xmlText) as Record<string, unknown>;
  const entries: RawFetchedEntry[] = [];

  const resolveLink = (rawLink: unknown): string => {
    const s = String(rawLink || '').trim();
    if (!s) return '';
    try {
      return new URL(s, baseUrl).toString();
    } catch {
      return '';
    }
  };

  // RSS 2.0
  const rss = doc.rss as Record<string, unknown> | undefined;
  const channel = rss?.channel as Record<string, unknown> | undefined;
  if (channel?.item) {
    const items = Array.isArray(channel.item) ? channel.item : [channel.item];
    for (const raw of items.slice(0, 20)) {
      const item = raw as Record<string, unknown>;
      const link = resolveLink(item.link);
      const title = stripHtmlToCleanText(String(item.title || '未命名条目'));
      const guidRaw = item.guid;
      const guid =
        typeof guidRaw === 'object' && guidRaw !== null && '#text' in guidRaw
          ? String((guidRaw as Record<string, unknown>)['#text'])
          : String(guidRaw || link || title);
      const desc = String(item['content:encoded'] || item.description || '');
      const clean = stripHtmlToCleanText(desc);
      if (!link) continue;
      entries.push({
        externalId: guid,
        url: link,
        title,
        author: String(item['dc:creator'] || item.author || ''),
        publishedAt: safeIsoDate(item.pubDate || item['dc:date']),
        rawContent: desc.slice(0, 8000),
        cleanContent: clean.slice(0, 6000) || title,
        contentType,
      });
    }
    return entries.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  }

  // RSS 1.0 / RDF
  const rdf = doc['rdf:RDF'] as Record<string, unknown> | undefined;
  if (rdf?.item) {
    const items = Array.isArray(rdf.item) ? rdf.item : [rdf.item];
    for (const raw of items.slice(0, 20)) {
      const item = raw as Record<string, unknown>;
      const link = resolveLink(item.link || item['@_rdf:about']);
      const title = stripHtmlToCleanText(String(item.title || '未命名条目'));
      const desc = String(item['content:encoded'] || item.description || '');
      const clean = stripHtmlToCleanText(desc);
      if (!link) continue;
      entries.push({
        externalId: String(item['@_rdf:about'] || link || title),
        url: link,
        title,
        author: String(item['dc:creator'] || ''),
        publishedAt: safeIsoDate(item['dc:date']),
        rawContent: desc.slice(0, 8000),
        cleanContent: clean.slice(0, 6000) || title,
        contentType,
      });
    }
    return entries.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  }

  // Atom / YouTube Feed
  const feed = doc.feed as Record<string, unknown> | undefined;
  if (feed?.entry) {
    const items = Array.isArray(feed.entry) ? feed.entry : [feed.entry];
    for (const raw of items.slice(0, 20)) {
      const entry = raw as Record<string, unknown>;
      let rawHref = '';
      if (Array.isArray(entry.link)) {
        const alt =
          entry.link.find((l) => (l as Record<string, unknown>)['@_rel'] === 'alternate') ||
          entry.link[0];
        rawHref = String((alt as Record<string, unknown>)?.['@_href'] || '');
      } else if (typeof entry.link === 'object' && entry.link !== null) {
        rawHref = String((entry.link as Record<string, unknown>)['@_href'] || '');
      } else if (typeof entry.link === 'string') {
        rawHref = entry.link;
      }
      const link = resolveLink(rawHref);
      const title = stripHtmlToCleanText(
        typeof entry.title === 'object' && entry.title !== null && '#text' in entry.title
          ? String((entry.title as Record<string, unknown>)['#text'])
          : String(entry.title || '未命名条目')
      );
      const id = String(entry['yt:videoId'] || entry.id || link || title);
      const mediaGroup = entry['media:group'] as Record<string, unknown> | undefined;
      const contentObj = entry.content as Record<string, unknown> | string | undefined;
      const summaryObj = entry.summary as Record<string, unknown> | string | undefined;
      const rawContent = String(
        mediaGroup?.['media:description'] ||
          (typeof contentObj === 'object' && contentObj !== null ? contentObj['#text'] : contentObj) ||
          (typeof summaryObj === 'object' && summaryObj !== null ? summaryObj['#text'] : summaryObj) ||
          ''
      );
      const clean = stripHtmlToCleanText(rawContent);
      const authorObj = entry.author as Record<string, unknown> | undefined;
      const author = String(authorObj?.name || '');
      if (!link) continue;
      entries.push({
        externalId: id,
        url: link,
        title,
        author,
        publishedAt: safeIsoDate(entry.published || entry.updated),
        rawContent: rawContent.slice(0, 8000),
        cleanContent: clean.slice(0, 6000) || title,
        contentType,
      });
    }
    return entries.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  }

  return entries.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

function discoverRssLinkFromHtml(html: string, baseUrl: string): string | null {
  const linkTags = html.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of linkTags) {
    if (!/rel=["']?alternate["']?/i.test(tag)) continue;
    if (!/type=["']?application\/(rss\+xml|atom\+xml|feed\+json|json)["']?/i.test(tag)) continue;
    const hrefMatch = /href=["']([^"']+)["']/i.exec(tag);
    if (hrefMatch?.[1]) {
      try {
        const discovered = new URL(hrefMatch[1], baseUrl).toString();
        if (validateExternalFetchUrl(discovered).ok) return discovered;
      } catch {
        // ignore invalid link
      }
    }
  }
  return null;
}

function extractEntriesFromHtmlFallback(html: string, baseUrl: string): RawFetchedEntry[] {
  const entries: RawFetchedEntry[] = [];
  const seen = new Set<string>();
  const anchorRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null && entries.length < 15) {
    const href = match[1].trim();
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) continue;
    let absUrl = '';
    try {
      const u = new URL(href, baseUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      if (u.pathname === '/' || u.pathname.length < 4) continue;
      absUrl = u.toString();
    } catch {
      continue;
    }
    const text = stripHtmlToCleanText(match[2]).trim();
    if (text.length < 12 || text.length > 180 || seen.has(absUrl)) continue;
    seen.add(absUrl);
    entries.push({
      externalId: absUrl,
      url: absUrl,
      title: text,
      author: new URL(absUrl).hostname,
      publishedAt: new Date().toISOString(),
      rawContent: text,
      cleanContent: text,
      contentType: 'article',
    });
  }
  return entries;
}

/**
 * Extracts readable article body text from raw HTML while stripping scripts, navs,
 * headers, footers, forms, and sidebars. Prioritizes <article> or <main> regions.
 */
export function extractArticleTextFromHtml(html: string): string {
  if (!html) return '';
  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|nav|header|footer|aside|form|button)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  const articleMatch = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(cleaned);
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(cleaned);
  const region = articleMatch?.[1] || mainMatch?.[1] || cleaned;

  const paragraphs: string[] = [];
  const blockRegex = /<(p|h1|h2|h3|h4|li|blockquote|pre)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRegex.exec(region)) !== null) {
    const text = stripHtmlToCleanText(m[2]).trim();
    if (text.length >= 24) {
      paragraphs.push(text);
    }
  }

  if (paragraphs.length >= 2) {
    return paragraphs.join('\n\n').slice(0, 14_000);
  }
  return stripHtmlToCleanText(region).slice(0, 14_000);
}

export async function fetchArticleFullText(
  rawUrl: string,
  signal?: AbortSignal
): Promise<{ text: string; length: number }> {
  const res = await safeExternalFetch(rawUrl, {
    timeoutMs: 12_000,
    signal,
    headers: {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  });
  if (!res.ok) {
    throw new Error(`抓取原文失败：上游返回 HTTP ${res.status}`);
  }
  const contentType = res.headers.get('content-type') || '';
  if (contentType && !/html|text|xml|json/i.test(contentType)) {
    throw new Error(`目标地址不是可读文本内容 (${contentType})`);
  }
  const body = await res.text();
  if (body.length > 4_000_000) {
    throw new Error('页面体积超过 4MB 上限，已中止提取');
  }
  const extracted = extractArticleTextFromHtml(body);
  if (extracted.length < 80) {
    throw new Error('未能从目标网页提取到有效正文段落（可能依赖前端动态渲染或需要登录）');
  }
  return { text: extracted, length: extracted.length };
}

export function extractHnItemIdFromText(url: string, rawContent: string): string | null {
  const combined = `${url || ''} ${rawContent || ''}`;
  const match = /news\.ycombinator\.com\/item\?id=(\d{5,12})/i.exec(combined);
  return match ? match[1] : null;
}

export async function fetchHnTopComments(
  hnItemId: string,
  signal?: AbortSignal,
  limit = 3
): Promise<CommunityComment[]> {
  if (!/^\d{5,12}$/.test(hnItemId)) return [];
  try {
    const res = await safeExternalFetch(`https://hn.algolia.com/api/v1/items/${hnItemId}`, {
      timeoutMs: 6_000,
      signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      children?: Array<{
        author?: string | null;
        text?: string | null;
        points?: number | null;
        created_at?: string | null;
      }>;
    };
    const comments: CommunityComment[] = [];
    for (const child of data.children ?? []) {
      if (!child?.text || !child?.author) continue;
      const clean = stripHtmlToCleanText(child.text).trim();
      if (clean.length < 24) continue;
      comments.push({
        author: child.author,
        text: clean.slice(0, 420),
        score: typeof child.points === 'number' ? child.points : undefined,
        createdAt: child.created_at || undefined,
        platform: 'hn',
      });
      if (comments.length >= limit) break;
    }
    return comments;
  } catch {
    return [];
  }
}

async function fetchRedditTopComments(
  permalink: string,
  signal?: AbortSignal,
  limit = 3
): Promise<CommunityComment[]> {
  if (!permalink.startsWith('/r/')) return [];
  try {
    const cleanPath = permalink.replace(/\/$/, '');
    const res = await safeExternalFetch(`https://www.reddit.com${cleanPath}.json?limit=8&sort=top`, {
      timeoutMs: 6_500,
      signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'BeaconDesk/1.2 (Personal Intelligence Reader)',
      },
    });
    if (!res.ok) return [];
    const payload = (await res.json()) as Array<{
      data?: {
        children?: Array<{
          kind?: string;
          data?: { author?: string; body?: string; score?: number; created_utc?: number };
        }>;
      };
    }>;
    const commentChildren = payload?.[1]?.data?.children ?? [];
    const comments: CommunityComment[] = [];
    for (const c of commentChildren) {
      if (c.kind !== 't1' || !c.data?.body) continue;
      const author = c.data.author || 'redditor';
      if (author === 'AutoModerator' || author === '[deleted]') continue;
      const text = stripHtmlToCleanText(c.data.body).trim();
      if (text.length < 20) continue;
      comments.push({
        author: `u/${author}`,
        text: text.slice(0, 420),
        score: typeof c.data.score === 'number' ? c.data.score : undefined,
        createdAt: c.data.created_utc ? new Date(c.data.created_utc * 1000).toISOString() : undefined,
        platform: 'reddit',
      });
      if (comments.length >= limit) break;
    }
    return comments;
  } catch {
    return [];
  }
}

function parseGithubTrendingHtml(html: string, since: string): RawFetchedEntry[] {
  const entries: RawFetchedEntry[] = [];
  const blocks = html.split(/<article\s+class="Box-row"/i).slice(1, 21);
  for (const blk of blocks) {
    const repoMatch = /<h2[^>]*>[\s\S]*?<a[^>]*href="\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)"/i.exec(blk);
    if (!repoMatch) continue;
    const repo = repoMatch[1].trim();
    const descMatch = /<p\s+class="col-9[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(blk);
    const desc = descMatch ? stripHtmlToCleanText(descMatch[1]).trim() : '';
    const langMatch = /itemprop="programmingLanguage"[^>]*>([\s\S]*?)<\/span>/i.exec(blk);
    const lang = langMatch ? stripHtmlToCleanText(langMatch[1]).trim() : '';
    const starsTodayMatch = /([0-9,]+)\s+stars\s+(today|this week|this month)/i.exec(blk);
    const starsInfo = starsTodayMatch ? `${starsTodayMatch[1]} stars ${starsTodayMatch[2]}` : `Trending (${since})`;
    const url = `https://github.com/${repo}`;
    const body = [
      desc || `GitHub Trending 热门开源仓库 ${repo}`,
      lang ? `主要语言：${lang}` : '',
      `热度指标：${starsInfo}`,
    ]
      .filter(Boolean)
      .join(' · ');

    entries.push({
      externalId: `gh-trending-${repo}-${new Date().toISOString().slice(0, 10)}`,
      url,
      title: `[GitHub Trending] ${repo}${lang ? ` (${lang})` : ''}`,
      author: repo.split('/')[0] || 'GitHub',
      publishedAt: new Date().toISOString(),
      rawContent: body,
      cleanContent: body,
      contentType: 'release',
    });
  }
  return entries;
}

function parseJsonFeed(text: string, baseUrl: string): RawFetchedEntry[] {
  const json = JSON.parse(text) as { items?: Array<Record<string, unknown>> };
  return (json.items ?? []).slice(0, 20).map((it) => {
    const html = String(it.content_html || it.content_text || it.summary || '');
    const rawUrl = String(it.url || '');
    let url = rawUrl;
    try {
      url = new URL(rawUrl, baseUrl).toString();
    } catch {
      // keep raw
    }
    return {
      externalId: String(it.id || url),
      url,
      title: String(it.title || '未命名条目'),
      author: String((it.author as Record<string, unknown>)?.name || ''),
      publishedAt: safeIsoDate(it.date_published),
      rawContent: html.slice(0, 8000),
      cleanContent: stripHtmlToCleanText(html).slice(0, 6000) || String(it.title || ''),
      contentType: 'article' as const,
    };
  });
}

async function resolveYoutubeChannelId(input: string, signal?: AbortSignal): Promise<string> {
  const trimmed = input.trim();
  if (/^UC[a-zA-Z0-9_-]{20,30}$/.test(trimmed)) return trimmed;

  // Support pasting full YouTube channel URL or @handle
  let targetUrl = trimmed;
  if (trimmed.startsWith('@')) {
    targetUrl = `https://www.youtube.com/${trimmed}`;
  }
  if (/^https?:\/\//i.test(targetUrl)) {
    const ucMatch = /youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{20,30})/.exec(targetUrl);
    if (ucMatch) return ucMatch[1];
    const res = await safeExternalFetch(targetUrl, { signal });
    if (res.ok) {
      const html = await res.text();
      const metaMatch =
        /itemprop="identifier"\s+content="(UC[a-zA-Z0-9_-]{20,30})"/.exec(html) ||
        /"channelId":"(UC[a-zA-Z0-9_-]{20,30})"/.exec(html);
      if (metaMatch) return metaMatch[1];
    }
  }
  return trimmed;
}

async function fetchImapOverTls(params: {
  host: string;
  port: number;
  user: string;
  password: string;
  folder: string;
}): Promise<RawFetchedEntry[]> {
  await assertSafeHostname(params.host);

  return new Promise((resolve, reject) => {
    const socket = tls.connect(
      {
        host: params.host,
        port: params.port || 993,
        servername: params.host,
        timeout: 12_000,
      },
      () => {}
    );

    let buffer = '';
    let stage: 'greeting' | 'login' | 'select' | 'search' | 'fetch' | 'logout' = 'greeting';
    let targetIds: string[] = [];

    const cleanup = () => {
      try {
        socket.end();
      } catch {
        // ignore
      }
    };

    const fail = (msg: string) => {
      cleanup();
      reject(new Error(msg));
    };

    socket.on('timeout', () => fail('IMAP 连接超时（12s）'));
    socket.on('error', (err) => fail(`IMAP TLS 错误: ${err.message}`));

    const sendCmd = (tag: string, cmd: string) => {
      socket.write(`${tag} ${cmd}\r\n`);
    };

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');

      if (stage === 'greeting' && buffer.includes('\r\n')) {
        buffer = '';
        stage = 'login';
        const safeUser = params.user.replace(/"/g, '\\"');
        const safePass = params.password.replace(/"/g, '\\"');
        sendCmd('A1', `LOGIN "${safeUser}" "${safePass}"`);
        return;
      }

      if (stage === 'login' && /\bA1 (OK|NO|BAD)\b/i.test(buffer)) {
        if (!/\bA1 OK\b/i.test(buffer)) {
          fail('IMAP 登录失败，请检查邮箱账号与授权码（App Password）');
          return;
        }
        buffer = '';
        stage = 'select';
        const folder = (params.folder || 'INBOX').replace(/"/g, '\\"');
        sendCmd('A2', `SELECT "${folder}"`);
        return;
      }

      if (stage === 'select' && /\bA2 (OK|NO|BAD)\b/i.test(buffer)) {
        if (!/\bA2 OK\b/i.test(buffer)) {
          fail(`无法打开邮箱文件夹「${params.folder}」，请确认文件夹名（如 INBOX）`);
          return;
        }
        buffer = '';
        stage = 'search';
        sendCmd('A3', 'SEARCH ALL');
        return;
      }

      if (stage === 'search' && /\bA3 (OK|NO|BAD)\b/i.test(buffer)) {
        const searchLine = buffer.split('\r\n').find((l) => l.startsWith('* SEARCH')) || '';
        const ids = searchLine
          .replace('* SEARCH', '')
          .trim()
          .split(/\s+/)
          .filter((x) => /^\d+$/.test(x));
        targetIds = ids.slice(-10);
        buffer = '';
        if (targetIds.length === 0) {
          stage = 'logout';
          sendCmd('A5', 'LOGOUT');
          resolve([]);
          cleanup();
          return;
        }
        stage = 'fetch';
        sendCmd(
          'A4',
          `FETCH ${targetIds.join(',')} (UID BODY.PEEK[HEADER.FIELDS (SUBJECT FROM DATE MESSAGE-ID)] BODY.PEEK[TEXT]<0.1800>)`
        );
        return;
      }

      if (stage === 'fetch' && /\bA4 (OK|NO|BAD)\b/i.test(buffer)) {
        const entries: RawFetchedEntry[] = [];
        const blocks = buffer.split(/\* \d+ FETCH /);
        for (const blk of blocks.slice(1)) {
          const subject = /Subject:\s*([^\r\n]+)/i.exec(blk)?.[1]?.trim() || '未命名邮件';
          const from = /From:\s*([^\r\n]+)/i.exec(blk)?.[1]?.trim() || 'Newsletter';
          const dateRaw = /Date:\s*([^\r\n]+)/i.exec(blk)?.[1]?.trim();
          const msgId = /Message-ID:\s*([^\r\n]+)/i.exec(blk)?.[1]?.trim() || `${params.user}-${subject}`;
          const bodyIdx = blk.indexOf('BODY[TEXT]');
          const bodySnippet = bodyIdx >= 0 ? stripHtmlToCleanText(blk.slice(bodyIdx + 10, bodyIdx + 1600)) : '';

          entries.push({
            externalId: msgId,
            url: `https://${params.host}`,
            title: subject,
            author: from,
            publishedAt: safeIsoDate(dateRaw),
            rawContent: bodySnippet,
            cleanContent: bodySnippet || subject,
            contentType: 'email',
          });
        }
        stage = 'logout';
        sendCmd('A5', 'LOGOUT');
        cleanup();
        resolve(entries);
      }
    });
  });
}

export function validateSourceConfig(
  type: IntelSource['type'],
  config: Record<string, unknown>
): { ok: true } | { ok: false; error: string } {
  if (type === 'rss' || type === 'news_site') {
    const url = String(config.url || '');
    const check = validateExternalFetchUrl(url);
    if (!check.ok) return { ok: false, error: check.reason };
    return { ok: true };
  }
  if (type === 'youtube') {
    const channelId = String(config.channel_id || '').trim();
    if (!channelId || channelId.length < 3) {
      return { ok: false, error: '请填写 YouTube Channel ID（如 UC...）或频道链接 / @handle' };
    }
    return { ok: true };
  }
  if (type === 'email') {
    const host = String(config.host || '').trim();
    if (!host || isBlockedIpOrHost(host)) {
      return { ok: false, error: '请填写有效的公开 IMAP 服务器地址（例如 imap.gmail.com / imap.qq.com）' };
    }
    return { ok: true };
  }
  if (type === 'telegram') {
    if (!String(config.channel || '').trim() && config.mode !== 'bot_api') {
      return { ok: false, error: '请填写 Telegram 公开频道名，或选择 Bot API 模式' };
    }
    return { ok: true };
  }
  if (type === 'x') {
    if (!String(config.username || '').trim()) {
      return { ok: false, error: '请填写 X / Twitter 用户名（不含 @）' };
    }
    return { ok: true };
  }
  if (type === 'github') {
    const mode = String(config.mode || 'releases');
    if (mode === 'releases') {
      const repo = String(config.repo || '').trim();
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
        return { ok: false, error: '请填写合法的 GitHub 仓库路径（格式：owner/repo，例如 openai/openai-node）' };
      }
    } else if (mode === 'user_events') {
      const username = String(config.username || '').trim();
      if (!/^[A-Za-z0-9-]{1,39}$/.test(username)) {
        return { ok: false, error: '请填写合法的 GitHub 用户名（例如 torvalds）' };
      }
    } else if (mode !== 'trending') {
      return { ok: false, error: 'GitHub 模式仅支持 releases、trending 或 user_events' };
    }
    return { ok: true };
  }
  if (type === 'reddit') {
    const sub = String(config.subreddit || '').replace(/^\/?r\//i, '').trim();
    if (!/^[A-Za-z0-9_]{2,40}$/.test(sub)) {
      return { ok: false, error: '请填写合法的 Reddit Subreddit 名称（例如 LocalLLaMA 或 MachineLearning）' };
    }
    return { ok: true };
  }
  return { ok: true };
}

export async function fetchFromConnector(
  source: IntelSource,
  options?: { signal?: AbortSignal }
): Promise<ConnectorFetchResult> {
  const signal = options?.signal;
  if (signal?.aborted) {
    throw new DOMException('同步已被中断', 'AbortError');
  }
  const db = getDb();
  const secrets = getConnectorSecrets(db);

  if (source.type === 'rss' || source.type === 'news_site') {
    const url = String(source.config.url || '');
    const res = await safeExternalFetch(url, { etag: source.cursor, signal });
    if (res.status === 304) {
      return { entries: [], nextCursor: source.cursor, notModified: true };
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    const text = await res.text();
    if (text.length > 5_000_000) {
      throw new Error('响应体超过 5MB 上限，已中止解析');
    }

    const trimmed = text.trim();
    if (trimmed.startsWith('{')) {
      const entries = parseJsonFeed(trimmed, url).sort(
        (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)
      );
      return { entries, nextCursor: res.headers.get('etag') || source.cursor };
    }

    // Check if HTML page instead of XML feed -> attempt <link rel="alternate"> RSS discovery, else extract links
    if (/^<!doctype\s+html|^<html/i.test(trimmed)) {
      const discovered = discoverRssLinkFromHtml(trimmed, url);
      if (discovered) {
        const feedRes = await safeExternalFetch(discovered, { etag: source.cursor, signal });
        if (feedRes.status === 304) {
          return { entries: [], nextCursor: source.cursor, notModified: true };
        }
        if (feedRes.ok) {
          const feedBody = await feedRes.text();
          if (feedBody.trim().startsWith('{')) {
            return {
              entries: parseJsonFeed(feedBody.trim(), discovered),
              nextCursor: feedRes.headers.get('etag') || source.cursor,
              note: `已自动发现并解析站内 Feed：${discovered}`,
            };
          }
          const entries = parseRssOrAtomXml(feedBody, discovered, 'article');
          if (entries.length > 0) {
            return {
              entries,
              nextCursor: feedRes.headers.get('etag') || source.cursor,
              note: `已自动发现并解析站内 RSS：${discovered}`,
            };
          }
        }
      }

      const fallbackEntries = extractEntriesFromHtmlFallback(trimmed, url);
      if (fallbackEntries.length > 0) {
        return {
          entries: fallbackEntries,
          nextCursor: null,
          note: '目标站点未提供 RSS，已自动切换为 HTML 正文链接抽取模式',
        };
      }
      throw new Error('未检测到 RSS/Atom Feed，且页面未抽取到有效文章链接');
    }

    const entries = parseRssOrAtomXml(trimmed, url, 'article');
    // Optional Hacker News top-comment enrichment when feed references HN discussion threads
    const isHnFeed = /hnrss\.org|news\.ycombinator\.com|hacker-news/i.test(url) || Boolean(source.config.includeComments);
    if (isHnFeed && entries.length > 0) {
      let enrichedComments = 0;
      for (const entry of entries) {
        if (enrichedComments >= 3 || signal?.aborted) break;
        const hnId = extractHnItemIdFromText(entry.url, entry.rawContent);
        if (hnId) {
          const comments = await fetchHnTopComments(hnId, signal, 3);
          if (comments.length > 0) {
            entry.communityComments = comments;
            enrichedComments++;
          }
        }
      }
    }
    return {
      entries,
      nextCursor: res.headers.get('etag') || source.cursor,
    };
  }

  if (source.type === 'youtube') {
    const rawId = String(source.config.channel_id || '').trim();
    const channelId = await resolveYoutubeChannelId(rawId, signal);
    const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
    const res = await safeExternalFetch(feedUrl, { etag: source.cursor, signal });
    if (res.status === 304) {
      return { entries: [], nextCursor: source.cursor, notModified: true };
    }
    if (!res.ok) {
      throw new Error(`YouTube 频道 RSS 返回 HTTP ${res.status}（请检查 Channel ID 是否为 UC 开头的 24 位 ID）`);
    }
    const xml = await res.text();
    const entries = parseRssOrAtomXml(xml, feedUrl, 'video');
    return { entries, nextCursor: res.headers.get('etag') || source.cursor };
  }

  if (source.type === 'telegram') {
    const mode = String(source.config.mode || 'public_preview');
    if (mode === 'bot_api') {
      if (!secrets.telegramBotToken) {
        throw new Error('未配置 Telegram Bot Token，请点击「平台凭据配置」填写后同步');
      }
      const offsetParam = source.cursor && /^\d+$/.test(source.cursor) ? `?offset=${Number(source.cursor) + 1}` : '';
      const apiUrl = `https://api.telegram.org/bot${secrets.telegramBotToken}/getUpdates${offsetParam}`;
      const res = await safeExternalFetch(apiUrl, { signal });
      if (!res.ok) throw new Error(`Telegram Bot API 返回 HTTP ${res.status}`);
      const json = (await res.json()) as {
        ok: boolean;
        result?: Array<{
          update_id: number;
          channel_post?: { message_id: number; date: number; text?: string; chat?: { title?: string; username?: string } };
        }>;
      };
      const updates = json.result ?? [];
      const entries: RawFetchedEntry[] = [];
      let maxUpdateId = source.cursor ? Number(source.cursor) : 0;
      for (const up of updates) {
        if (up.update_id > maxUpdateId) maxUpdateId = up.update_id;
        const post = up.channel_post;
        if (!post?.text) continue;
        const uname = post.chat?.username || 'channel';
        entries.push({
          externalId: `tg-bot-${post.message_id}`,
          url: post.chat?.username ? `https://t.me/${post.chat.username}/${post.message_id}` : 'https://t.me',
          title: post.text.slice(0, 80),
          author: post.chat?.title || `@${uname}`,
          publishedAt: new Date(post.date * 1000).toISOString(),
          rawContent: post.text,
          cleanContent: post.text,
          contentType: 'message',
        });
      }
      return { entries, nextCursor: maxUpdateId ? String(maxUpdateId) : source.cursor };
    }

    const channel = String(source.config.channel || '').replace(/^@/, '').trim();
    if (!channel) throw new Error('缺少 Telegram 频道名称');
    const previewUrl = `https://t.me/s/${encodeURIComponent(channel)}`;
    const res = await safeExternalFetch(previewUrl, { signal });
    if (!res.ok) {
      throw new Error(`Telegram 公开预览返回 HTTP ${res.status}`);
    }
    const html = await res.text();
    const msgMatches = [
      ...html.matchAll(
        /data-post="([^"]+)"[\s\S]*?<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/g
      ),
    ];
    const entries: RawFetchedEntry[] = msgMatches.slice(-15).map((m) => {
      const postId = m[1];
      const clean = stripHtmlToCleanText(m[2]);
      return {
        externalId: postId,
        url: `https://t.me/${postId}`,
        title: clean.slice(0, 80) || `Telegram 频道 ${channel} 消息`,
        author: `@${channel}`,
        publishedAt: new Date().toISOString(),
        rawContent: m[2].slice(0, 4000),
        cleanContent: clean.slice(0, 4000),
        contentType: 'message',
      };
    });
    return { entries, nextCursor: entries.at(-1)?.externalId ?? source.cursor };
  }

  if (source.type === 'x') {
    if (!secrets.xBearerToken) {
      throw new Error('未配置 X API v2 Bearer Token：请在「平台凭据配置」中填写，或改用 RSSHub 订阅');
    }
    const username = String(source.config.username || '').replace(/^@/, '').trim();
    if (!username) throw new Error('缺少 X 用户名');
    const headers = { Authorization: `Bearer ${secrets.xBearerToken}` };
    const userRes = await safeExternalFetch(
      `https://api.twitter.com/2/users/by/username/${encodeURIComponent(username)}`,
      { headers, signal }
    );
    if (!userRes.ok) {
      throw new Error(`X API 用户查询返回 HTTP ${userRes.status}`);
    }
    const userJson = (await userRes.json()) as { data?: { id?: string; name?: string } };
    const userId = userJson.data?.id;
    if (!userId) throw new Error(`未找到 X 用户 @${username}`);

    const tweetsRes = await safeExternalFetch(
      `https://api.twitter.com/2/users/${encodeURIComponent(userId)}/tweets?max_results=10&tweet.fields=created_at`,
      { headers, signal }
    );
    if (!tweetsRes.ok) {
      throw new Error(`X API 推文拉取返回 HTTP ${tweetsRes.status}（免费层通常不支持读取，需 Basic 套餐）`);
    }
    const tweetsJson = (await tweetsRes.json()) as {
      data?: Array<{ id: string; text: string; created_at?: string }>;
    };
    const entries: RawFetchedEntry[] = (tweetsJson.data ?? []).map((t) => ({
      externalId: `x-${t.id}`,
      url: `https://x.com/${username}/status/${t.id}`,
      title: t.text.slice(0, 90),
      author: `@${username}`,
      publishedAt: safeIsoDate(t.created_at),
      rawContent: t.text,
      cleanContent: t.text,
      contentType: 'tweet',
    }));
    return { entries, nextCursor: tweetsJson.data?.[0]?.id ?? source.cursor };
  }

  if (source.type === 'feedly') {
    if (!secrets.feedlyToken) {
      throw new Error('未配置 Feedly Access Token：请在「平台凭据配置」中填写，或使用「导入 OPML」直接导入订阅源');
    }
    const streamId = String(source.config.streamId || 'user/global.all');
    const cont = source.cursor ? `&continuation=${encodeURIComponent(source.cursor)}` : '';
    const url = `https://cloud.feedly.com/v3/streams/contents?streamId=${encodeURIComponent(streamId)}&unreadOnly=true&count=20${cont}`;
    const res = await safeExternalFetch(url, {
      headers: { Authorization: `Bearer ${secrets.feedlyToken}` },
      signal,
    });
    if (!res.ok) throw new Error(`Feedly API 返回 HTTP ${res.status}`);
    const data = (await res.json()) as {
      continuation?: string;
      items?: Array<{
        id: string;
        title?: string;
        author?: string;
        published?: number;
        alternate?: Array<{ href: string }>;
        summary?: { content?: string };
        content?: { content?: string };
      }>;
    };
    const entries: RawFetchedEntry[] = (data.items ?? []).map((it) => {
      const link = it.alternate?.[0]?.href || 'https://feedly.com';
      const html = it.content?.content || it.summary?.content || '';
      const clean = stripHtmlToCleanText(html);
      return {
        externalId: it.id,
        url: link,
        title: it.title || 'Feedly 条目',
        author: it.author || 'Feedly',
        publishedAt: it.published ? new Date(it.published).toISOString() : new Date().toISOString(),
        rawContent: html.slice(0, 8000),
        cleanContent: clean.slice(0, 6000) || it.title || '',
        contentType: 'article',
      };
    });
    return { entries, nextCursor: data.continuation ?? source.cursor };
  }

  if (source.type === 'email') {
    const host = String(source.config.host || '').trim();
    const port = Number(source.config.port || 993);
    const folders = Array.isArray(source.config.folders)
      ? (source.config.folders as string[])
      : ['INBOX'];
    if (!secrets.emailUser || !secrets.emailPassword) {
      throw new Error('未配置邮箱 IMAP 账号或授权码：请点击「平台凭据配置」填写后同步');
    }
    const entries = await fetchImapOverTls({
      host,
      port,
      user: secrets.emailUser,
      password: secrets.emailPassword,
      folder: folders[0] || 'INBOX',
    });
    return { entries, nextCursor: new Date().toISOString() };
  }

  if (source.type === 'github') {
    const mode = String(source.config.mode || 'releases');
    const authHeaders: Record<string, string> = {
      Accept: 'application/vnd.github+json',
    };
    if (secrets.githubToken) {
      authHeaders.Authorization = `Bearer ${secrets.githubToken}`;
    }

    if (mode === 'releases') {
      const repo = String(source.config.repo || '').trim();
      if (secrets.githubToken) {
        const apiRes = await safeExternalFetch(`https://api.github.com/repos/${repo}/releases?per_page=15`, {
          etag: source.cursor,
          headers: authHeaders,
          signal,
        });
        if (apiRes.status === 304) return { entries: [], nextCursor: source.cursor, notModified: true };
        if (apiRes.ok) {
          const rels = (await apiRes.json()) as Array<{
            id: number;
            tag_name?: string;
            name?: string;
            html_url?: string;
            body?: string;
            published_at?: string;
            author?: { login?: string };
          }>;
          const entries: RawFetchedEntry[] = rels.map((r) => {
            const body = stripHtmlToCleanText(r.body || '').slice(0, 6000);
            const title = `${repo} ${r.tag_name || ''}${r.name && r.name !== r.tag_name ? ` — ${r.name}` : ''}`.trim();
            return {
              externalId: `gh-rel-${repo}-${r.id}`,
              url: r.html_url || `https://github.com/${repo}/releases`,
              title,
              author: r.author?.login || repo.split('/')[0] || 'GitHub',
              publishedAt: safeIsoDate(r.published_at),
              rawContent: (r.body || '').slice(0, 8000),
              cleanContent: body || title,
              contentType: 'release',
            };
          });
          return { entries, nextCursor: apiRes.headers.get('etag') || source.cursor };
        }
      }

      // Public Atom fallback (no API token required, zero rate-limit friction)
      const atomUrl = `https://github.com/${repo}/releases.atom`;
      const res = await safeExternalFetch(atomUrl, { etag: source.cursor, signal });
      if (res.status === 304) return { entries: [], nextCursor: source.cursor, notModified: true };
      if (!res.ok) throw new Error(`GitHub Releases Atom 返回 HTTP ${res.status}（请确认仓库 ${repo} 公开可见）`);
      const xml = await res.text();
      const entries = parseRssOrAtomXml(xml, atomUrl, 'release').map((e) => ({
        ...e,
        title: e.title.startsWith(repo) ? e.title : `${repo} ${e.title}`,
      }));
      return { entries, nextCursor: res.headers.get('etag') || source.cursor };
    }

    if (mode === 'trending') {
      const lang = String(source.config.language || '').trim().toLowerCase();
      const sinceRaw = String(source.config.since || 'daily');
      const since = sinceRaw === 'weekly' || sinceRaw === 'monthly' ? sinceRaw : 'daily';
      const langPath = lang ? `/${encodeURIComponent(lang)}` : '';
      const trendingUrl = `https://github.com/trending${langPath}?since=${since}`;
      const res = await safeExternalFetch(trendingUrl, {
        signal,
        headers: { Accept: 'text/html' },
      });
      if (!res.ok) throw new Error(`GitHub Trending 返回 HTTP ${res.status}`);
      const html = await res.text();
      const entries = parseGithubTrendingHtml(html, since);
      return {
        entries,
        nextCursor: new Date().toISOString(),
        note: `已抓取 GitHub Trending (${lang || 'All'} / ${since}) 共 ${entries.length} 个热门项目`,
      };
    }

    if (mode === 'user_events') {
      const username = String(source.config.username || '').trim();
      const res = await safeExternalFetch(
        `https://api.github.com/users/${encodeURIComponent(username)}/events/public?per_page=20`,
        { etag: source.cursor, headers: authHeaders, signal }
      );
      if (res.status === 304) return { entries: [], nextCursor: source.cursor, notModified: true };
      if (!res.ok) throw new Error(`GitHub Events API 返回 HTTP ${res.status}`);
      const events = (await res.json()) as Array<{
        id: string;
        type: string;
        repo?: { name?: string };
        created_at?: string;
        payload?: {
          release?: { tag_name?: string; name?: string; html_url?: string; body?: string };
          action?: string;
          ref_type?: string;
          ref?: string;
          description?: string;
        };
      }>;
      const interesting = events.filter((ev) =>
        ['ReleaseEvent', 'WatchEvent', 'CreateEvent', 'ForkEvent', 'PublicEvent'].includes(ev.type)
      );
      const entries: RawFetchedEntry[] = interesting.slice(0, 15).map((ev) => {
        const repoName = ev.repo?.name || 'repository';
        const url = ev.payload?.release?.html_url || `https://github.com/${repoName}`;
        const label =
          ev.type === 'ReleaseEvent'
            ? `发布版本 ${ev.payload?.release?.tag_name || ''}`
            : ev.type === 'WatchEvent'
              ? `Star 关注了 ${repoName}`
              : ev.type === 'ForkEvent'
                ? `Fork 了 ${repoName}`
                : `更新/创建了 ${repoName}`;
        const body = stripHtmlToCleanText(
          ev.payload?.release?.body || ev.payload?.description || `@${username} ${label}`
        ).slice(0, 4000);
        return {
          externalId: `gh-ev-${ev.id}`,
          url,
          title: `[GitHub @${username}] ${label}`,
          author: `@${username}`,
          publishedAt: safeIsoDate(ev.created_at),
          rawContent: body,
          cleanContent: body || `${username} ${label}`,
          contentType: 'release',
        };
      });
      return { entries, nextCursor: res.headers.get('etag') || source.cursor };
    }
  }

  if (source.type === 'reddit') {
    const sub = String(source.config.subreddit || '').replace(/^\/?r\//i, '').trim();
    const sortRaw = String(source.config.sort || 'hot').toLowerCase();
    const sort = sortRaw === 'top' || sortRaw === 'new' || sortRaw === 'rising' ? sortRaw : 'hot';
    const includeComments = source.config.includeComments !== false;
    const jsonUrl = `https://www.reddit.com/r/${encodeURIComponent(sub)}/${sort}.json?limit=15&t=day`;

    const res = await safeExternalFetch(jsonUrl, {
      etag: source.cursor,
      signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'BeaconDesk/1.2 (Personal Intelligence Reader)',
      },
    });
    if (res.status === 304) return { entries: [], nextCursor: source.cursor, notModified: true };

    if (res.ok) {
      const data = (await res.json()) as {
        data?: {
          children?: Array<{
            data?: {
              id?: string;
              title?: string;
              author?: string;
              selftext?: string;
              url?: string;
              permalink?: string;
              score?: number;
              num_comments?: number;
              created_utc?: number;
              stickied?: boolean;
            };
          }>;
        };
      };
      const posts = (data.data?.children ?? []).map((c) => c.data).filter((p): p is NonNullable<typeof p> => Boolean(p && !p.stickied));
      const entries: RawFetchedEntry[] = [];
      let fetchedCommentPosts = 0;

      for (const p of posts.slice(0, 15)) {
        const permalink = p.permalink || '';
        const targetUrl =
          p.url && /^https?:\/\//i.test(p.url)
            ? p.url
            : permalink
              ? `https://www.reddit.com${permalink}`
              : `https://www.reddit.com/r/${sub}`;
        const metaLine = `r/${sub} · ${p.score ?? 0} upvotes · ${p.num_comments ?? 0} comments`;
        const cleanBody = [metaLine, stripHtmlToCleanText(p.selftext || '')].filter(Boolean).join('\n\n').slice(0, 6000);
        let communityComments: CommunityComment[] | undefined;
        if (includeComments && permalink && (p.num_comments ?? 0) > 0 && fetchedCommentPosts < 5 && !signal?.aborted) {
          const comments = await fetchRedditTopComments(permalink, signal, 3);
          if (comments.length > 0) {
            communityComments = comments;
            fetchedCommentPosts++;
          }
        }
        entries.push({
          externalId: `reddit-${p.id || targetUrl}`,
          url: targetUrl,
          title: stripHtmlToCleanText(p.title || `r/${sub} 讨论帖`),
          author: p.author ? `u/${p.author}` : `r/${sub}`,
          publishedAt: p.created_utc ? new Date(p.created_utc * 1000).toISOString() : new Date().toISOString(),
          rawContent: (p.selftext || metaLine).slice(0, 8000),
          cleanContent: cleanBody || p.title || '',
          contentType: 'discussion',
          communityComments,
        });
      }
      return {
        entries,
        nextCursor: res.headers.get('etag') || source.cursor,
        note: fetchedCommentPosts > 0 ? `已同步 r/${sub} 并附带 ${fetchedCommentPosts} 篇高赞社区讨论` : undefined,
      };
    }

    // Atom RSS fallback if Reddit blocks JSON endpoint
    const rssUrl = `https://www.reddit.com/r/${encodeURIComponent(sub)}/${sort}/.rss`;
    const rssRes = await safeExternalFetch(rssUrl, { etag: source.cursor, signal });
    if (rssRes.status === 304) return { entries: [], nextCursor: source.cursor, notModified: true };
    if (!rssRes.ok) throw new Error(`Reddit r/${sub} 返回 HTTP ${res.status} / RSS ${rssRes.status}`);
    const xml = await rssRes.text();
    const entries = parseRssOrAtomXml(xml, rssUrl, 'discussion');
    return { entries, nextCursor: rssRes.headers.get('etag') || source.cursor };
  }

  throw new Error(`不支持的连接器类型：${source.type}`);
}

export async function previewConnectorFetch(
  type: IntelSource['type'],
  config: Record<string, unknown>
): Promise<{ ok: boolean; entriesCount: number; sampleTitles: string[]; note?: string; error?: string }> {
  const validation = validateSourceConfig(type, config);
  if (!validation.ok) {
    return { ok: false, entriesCount: 0, sampleTitles: [], error: validation.error };
  }
  const fakeSource: IntelSource = {
    id: 'preview',
    type,
    name: 'Preview',
    category: 'IT/编程',
    config,
    enabled: true,
    schedule: '*/15 * * * *',
    priority: 3,
    qualityRating: 0.8,
    cursor: null,
    lastSyncAt: null,
    lastError: null,
    consecutiveFailures: 0,
    createdAt: new Date().toISOString(),
  };
  try {
    const res = await fetchFromConnector(fakeSource);
    return {
      ok: true,
      entriesCount: res.entries.length,
      sampleTitles: res.entries.slice(0, 3).map((e) => e.title),
      note: res.note,
    };
  } catch (err) {
    return {
      ok: false,
      entriesCount: 0,
      sampleTitles: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

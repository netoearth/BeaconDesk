import dns from 'node:dns/promises';
import tls from 'node:tls';
import { XMLParser } from 'fast-xml-parser';
import type { ContentType, IntelSource } from '../core/types';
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

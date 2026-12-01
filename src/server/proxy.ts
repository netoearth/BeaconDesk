import { socksDispatcher } from 'fetch-socks';
import {
  fetch as undiciFetch,
  ProxyAgent,
  type Dispatcher,
  type RequestInit as UndiciRequestInit,
} from 'undici';
import type { ProxyProtocol } from '../core/types';
import {
  parseProxyUrl,
  shouldBypassProxy,
  validateExternalFetchUrl,
} from '../core/urlAndSanitize';
import { getDb, getDecryptedProxyCredentials } from './db';

export type ProxyPurpose = 'sources' | 'llm';

export interface ResolvedProxyParams {
  enabled: boolean;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username: string;
  password: string;
  applyToSources: boolean;
  applyToLlm: boolean;
  bypassHosts: string;
}

const dispatcherCache = new Map<string, Dispatcher>();

export function closeProxyDispatchers(): void {
  for (const dispatcher of dispatcherCache.values()) {
    try {
      void dispatcher.close();
    } catch {
      // ignore close error
    }
  }
  dispatcherCache.clear();
}

function buildProxyCacheKey(cfg: ResolvedProxyParams): string {
  return `${cfg.protocol}|${cfg.host}|${cfg.port}|${cfg.username}|${cfg.password}`;
}

export function createProxyDispatcher(cfg: ResolvedProxyParams): Dispatcher {
  if (cfg.protocol === 'socks5' || cfg.protocol === 'socks4') {
    return socksDispatcher(
      {
        host: cfg.host,
        port: cfg.port,
        type: cfg.protocol === 'socks5' ? 5 : 4,
        ...(cfg.username ? { userId: cfg.username } : {}),
        ...(cfg.password ? { password: cfg.password } : {}),
      },
      {
        connect: {
          timeout: 10_000,
        },
      }
    );
  }

  const formattedHost = cfg.host.includes(':') && !cfg.host.startsWith('[') ? `[${cfg.host}]` : cfg.host;
  const auth = cfg.username
    ? `${encodeURIComponent(cfg.username)}:${encodeURIComponent(cfg.password)}@`
    : '';
  const proxyUri = `${cfg.protocol}://${auth}${formattedHost}:${cfg.port}`;

  return new ProxyAgent({
    uri: proxyUri,
    connect: {
      timeout: 10_000,
    },
  });
}

export function isProxyActiveFor(purpose: ProxyPurpose): boolean {
  const db = getDb();
  const { config } = getDecryptedProxyCredentials(db);
  if (!config.enabled || !config.host) return false;
  return purpose === 'sources' ? config.applyToSources : config.applyToLlm;
}

export function getDispatcherForTarget(
  targetUrl: string,
  purpose: ProxyPurpose
): Dispatcher | undefined {
  const db = getDb();
  const { config, password } = getDecryptedProxyCredentials(db);
  if (!config.enabled || !config.host) return undefined;
  if (purpose === 'sources' && !config.applyToSources) return undefined;
  if (purpose === 'llm' && !config.applyToLlm) return undefined;

  try {
    const parsedTarget = new URL(targetUrl);
    if (shouldBypassProxy(parsedTarget.hostname, config.bypassHosts)) {
      return undefined;
    }
  } catch {
    return undefined;
  }

  const resolved: ResolvedProxyParams = {
    enabled: true,
    protocol: config.protocol,
    host: config.host,
    port: config.port,
    username: config.username,
    password,
    applyToSources: config.applyToSources,
    applyToLlm: config.applyToLlm,
    bypassHosts: config.bypassHosts,
  };

  const key = buildProxyCacheKey(resolved);
  let cached = dispatcherCache.get(key);
  if (!cached) {
    // Keep cache small
    if (dispatcherCache.size >= 4) {
      closeProxyDispatchers();
    }
    cached = createProxyDispatcher(resolved);
    dispatcherCache.set(key, cached);
  }
  return cached;
}

export function fetchWithOptionalDispatcher(
  url: string,
  init: RequestInit & { dispatcher?: Dispatcher },
  purpose: ProxyPurpose
): Promise<Response> {
  const dispatcher = init.dispatcher ?? getDispatcherForTarget(url, purpose);
  if (!dispatcher) {
    return fetch(url, init);
  }
  return undiciFetch(url, {
    ...(init as unknown as UndiciRequestInit),
    dispatcher,
  }) as unknown as Promise<Response>;
}

export function formatNetworkError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const parts: string[] = [];
  let cursor: unknown = err;
  let depth = 0;
  while (cursor && depth < 4) {
    if (cursor instanceof Error) {
      const code = (cursor as { code?: unknown }).code;
      const piece =
        typeof code === 'string' && !cursor.message.includes(code)
          ? `${cursor.message} [${code}]`
          : cursor.message;
      if (piece && !parts.includes(piece)) parts.push(piece);
      cursor = (cursor as { cause?: unknown }).cause;
    } else {
      const s = String(cursor);
      if (s && !parts.includes(s)) parts.push(s);
      break;
    }
    depth++;
  }
  const filtered =
    parts.length > 1 ? parts.filter((p) => p.toLowerCase() !== 'fetch failed') : parts;
  return filtered.join(' — ') || err.message;
}

export async function testProxyConnection(override?: {
  url?: string;
  protocol?: ProxyProtocol;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  testUrl?: string;
}): Promise<{
  ok: boolean;
  latencyMs: number;
  proxyDisplayUrl: string;
  targetUrl: string;
  statusCode?: number;
  error?: string;
}> {
  const db = getDb();
  const { config: stored, password: storedPassword } = getDecryptedProxyCredentials(db);

  let protocol = override?.protocol ?? stored.protocol;
  let host = override?.host !== undefined ? override.host.trim() : stored.host;
  let port = override?.port !== undefined ? Number(override.port) : stored.port;
  let username = override?.username !== undefined ? override.username.trim() : stored.username;
  let password = override?.password !== undefined && override.password.trim()
    ? override.password.trim()
    : storedPassword;

  if (override?.url?.trim()) {
    const parsed = parseProxyUrl(override.url);
    if (!parsed.ok) {
      return {
        ok: false,
        latencyMs: 0,
        proxyDisplayUrl: override.url.trim(),
        targetUrl: '',
        error: parsed.error,
      };
    }
    protocol = parsed.value.protocol;
    host = parsed.value.host;
    port = parsed.value.port;
    if (parsed.value.username && !override.username) username = parsed.value.username;
    if (parsed.value.password && !override.password) password = parsed.value.password;
  }

  const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const proxyDisplayUrl = `${protocol}://${formattedHost}:${port}`;

  if (!host) {
    return {
      ok: false,
      latencyMs: 0,
      proxyDisplayUrl,
      targetUrl: '',
      error: '请填写代理服务器主机地址（例如 127.0.0.1）',
    };
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      latencyMs: 0,
      proxyDisplayUrl,
      targetUrl: '',
      error: '代理端口必须为 1–65535 之间的整数',
    };
  }

  const rawTestUrl = override?.testUrl?.trim() || 'https://example.com';
  const urlCheck = validateExternalFetchUrl(rawTestUrl);
  if (!urlCheck.ok) {
    return {
      ok: false,
      latencyMs: 0,
      proxyDisplayUrl,
      targetUrl: rawTestUrl,
      error: `测试目标地址无效：${urlCheck.reason}`,
    };
  }

  const dispatcher = createProxyDispatcher({
    enabled: true,
    protocol,
    host,
    port,
    username,
    password,
    applyToSources: true,
    applyToLlm: true,
    bypassHosts: '',
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  const startedAt = Date.now();

  try {
    const res = await undiciFetch(urlCheck.url.toString(), {
      method: 'GET',
      signal: controller.signal,
      redirect: 'manual',
      dispatcher,
      headers: {
        'User-Agent': 'BeaconDesk-ProxyTest/1.0',
      },
    });

    const latencyMs = Date.now() - startedAt;
    return {
      ok: res.status < 500,
      latencyMs,
      proxyDisplayUrl,
      targetUrl: urlCheck.url.toString(),
      statusCode: res.status,
      error: res.status >= 500 ? `代理返回 HTTP ${res.status}` : undefined,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const msg = formatNetworkError(err);
    const friendly =
      msg.includes('ECONNREFUSED')
        ? `无法连接代理服务器 ${proxyDisplayUrl}（连接被拒绝，请确认本地或远程代理服务已启动）`
        : msg.includes('AbortError') || msg.includes('aborted') || msg.includes('ETIMEDOUT')
          ? `连接代理服务器 ${proxyDisplayUrl} 超时（10s）`
          : msg.includes('ENOTFOUND')
            ? `无法解析代理或目标域名：${msg}`
            : `代理连通性测试失败：${msg}`;
    return {
      ok: false,
      latencyMs,
      proxyDisplayUrl,
      targetUrl: urlCheck.url.toString(),
      error: friendly,
    };
  } finally {
    clearTimeout(timer);
    try {
      await dispatcher.close();
    } catch {
      // ignore
    }
  }
}

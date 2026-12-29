import type { DatabaseSync } from 'node:sqlite';
import { formatDigestToMarkdown } from '../core/profiles';
import { searchIntelItems } from '../core/search';
import {
  getEditorialProfiles,
  getItemById,
  listAllItems,
  listDigests,
  listSources,
  loadEmbeddingsMap,
  queryItemsPaginated,
} from './db';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const MCP_PROTOCOL_VERSION = '2024-11-05';

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'get_must_read',
    description:
      'Retrieve top high-signal unread intelligence briefings from BeaconDesk (optionally filtered by category or editorial profile).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Number of items to return (1-20, default 5)' },
        category: { type: 'string', description: 'Optional category name filter' },
        profileId: { type: 'string', description: 'Optional editorial profile ID filter' },
      },
    },
  },
  {
    name: 'search_intelligence',
    description: 'Run hybrid keyword + semantic search over the local BeaconDesk intelligence library.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query string' },
        mode: { type: 'string', enum: ['hybrid', 'keyword', 'semantic'], description: 'Search mode (default hybrid)' },
        limit: { type: 'number', description: 'Maximum results to return (1-20, default 8)' },
        days: { type: 'number', description: 'Optional lookback window in days' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_latest_digest',
    description: 'Fetch the most recent Daily Intelligence Digest in Markdown (Chinese or bilingual).',
    inputSchema: {
      type: 'object',
      properties: {
        lang: { type: 'string', enum: ['zh', 'bilingual'], description: 'Output language format (default zh)' },
      },
    },
  },
  {
    name: 'get_item_detail',
    description:
      'Get complete details for a single intelligence item including clean article text, summary, key points, history context, and community comments.',
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'string', description: 'BeaconDesk item ID' },
      },
      required: ['itemId'],
    },
  },
  {
    name: 'list_profiles_and_sources',
    description: 'List configured Editorial Profiles and active intelligence sources with health status.',
    inputSchema: {
      type: 'object',
      properties: {
        includeDisabled: { type: 'boolean', description: 'Include disabled sources (default false)' },
      },
    },
  },
  {
    name: 'trigger_sync',
    description: 'Trigger a concurrent background synchronization across all enabled BeaconDesk sources.',
    inputSchema: {
      type: 'object',
      properties: {
        concurrency: { type: 'number', description: 'Optional worker concurrency (1-12)' },
      },
    },
  },
];

export const MCP_RESOURCES = [
  {
    uri: 'beacondesk://digest/latest',
    name: 'Latest Daily Intelligence Digest',
    description: 'Most recent BeaconDesk daily briefing rendered as clean Markdown.',
    mimeType: 'text/markdown',
  },
  {
    uri: 'beacondesk://inbox/must-read',
    name: 'Today Must-Read Briefings',
    description: 'Top 8 highest-ranked unread intelligence items in JSON format.',
    mimeType: 'application/json',
  },
];

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface McpRuntimeHelpers {
  triggerBackgroundSync: (concurrency?: number) => {
    started: boolean;
    alreadyRunning: boolean;
    totalSources: number;
  };
}

function rpcOk(id: string | number | null, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id: string | number | null, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export async function handleMcpJsonRpc(
  db: DatabaseSync,
  payload: unknown,
  helpers: McpRuntimeHelpers
): Promise<{ status: number; body: unknown }> {
  if (!payload || typeof payload !== 'object') {
    return { status: 400, body: rpcError(null, -32600, 'Invalid JSON-RPC request object') };
  }

  const req = payload as JsonRpcRequest;
  const id = req.id === undefined ? null : req.id;
  const method = String(req.method || '');
  const params = (req.params && typeof req.params === 'object' ? req.params : {}) as Record<string, unknown>;

  if (req.jsonrpc && req.jsonrpc !== '2.0') {
    return { status: 400, body: rpcError(id, -32600, 'Only JSON-RPC 2.0 is supported') };
  }

  if (method === 'notifications/initialized') {
    return { status: 202, body: { ok: true } };
  }

  if (method === 'ping') {
    return { status: 200, body: rpcOk(id, {}) };
  }

  if (method === 'initialize') {
    return {
      status: 200,
      body: rpcOk(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
        },
        serverInfo: {
          name: 'beacondesk-mcp',
          version: '1.3.0',
        },
      }),
    };
  }

  if (method === 'tools/list') {
    return { status: 200, body: rpcOk(id, { tools: MCP_TOOLS }) };
  }

  if (method === 'resources/list') {
    return { status: 200, body: rpcOk(id, { resources: MCP_RESOURCES }) };
  }

  if (method === 'resources/read') {
    const uri = String(params.uri || '');
    if (uri === 'beacondesk://digest/latest') {
      const latest = listDigests(db, 1)[0];
      const text = latest
        ? formatDigestToMarkdown(latest, { lang: latest.languageMode === 'bilingual' ? 'bilingual' : 'zh' })
        : '# BeaconDesk Digest\n\nNo digest generated yet.';
      return {
        status: 200,
        body: rpcOk(id, {
          contents: [{ uri, mimeType: 'text/markdown', text }],
        }),
      };
    }

    if (uri === 'beacondesk://inbox/must-read') {
      const paged = queryItemsPaginated(db, { view: 'inbox', limit: 8, hideFiltered: true });
      const text = JSON.stringify(
        paged.items.map((it) => ({
          id: it.id,
          title: it.title,
          sourceName: it.sourceName,
          category: it.primaryCategory,
          profileId: it.profileId,
          score: it.computedScore,
          stage1Score: it.stage1Score,
          publishedAt: it.publishedAt,
          url: it.url,
          summary: it.summary,
          keyPoints: it.keyPoints,
        })),
        null,
        2
      );
      return {
        status: 200,
        body: rpcOk(id, {
          contents: [{ uri, mimeType: 'application/json', text }],
        }),
      };
    }

    return { status: 200, body: rpcError(id, -32602, `Unknown resource URI: ${uri}`) };
  }

  if (method === 'tools/call') {
    const name = String(params.name || '');
    const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<
      string,
      unknown
    >;

    if (name === 'get_must_read') {
      const limit = Math.max(1, Math.min(20, Number(args.limit) || 5));
      const category = typeof args.category === 'string' ? args.category.trim() : '';
      const profileId = typeof args.profileId === 'string' ? args.profileId.trim() : '';
      const paged = queryItemsPaginated(db, {
        view: 'inbox',
        category: category || undefined,
        profileId: profileId || undefined,
        hideFiltered: true,
        limit,
      });
      const payloadData = {
        totalUnread: paged.total,
        returned: paged.items.length,
        items: paged.items.map((it) => ({
          id: it.id,
          title: it.title,
          sourceName: it.sourceName,
          category: it.primaryCategory,
          profileId: it.profileId,
          score: it.computedScore,
          stage1Score: it.stage1Score,
          publishedAt: it.publishedAt,
          url: it.url,
          summary: it.summary,
          keyPoints: it.keyPoints,
          whyRecommended: it.whyRecommended,
        })),
      };
      return {
        status: 200,
        body: rpcOk(id, {
          content: [{ type: 'text', text: JSON.stringify(payloadData, null, 2) }],
        }),
      };
    }

    if (name === 'search_intelligence') {
      const query = String(args.query || '').trim();
      if (!query) {
        return {
          status: 200,
          body: rpcOk(id, {
            isError: true,
            content: [{ type: 'text', text: 'Missing required argument: query' }],
          }),
        };
      }
      const mode =
        args.mode === 'keyword' || args.mode === 'semantic' ? (args.mode as 'keyword' | 'semantic') : 'hybrid';
      const limit = Math.max(1, Math.min(20, Number(args.limit) || 8));
      const days = Number(args.days || 0);
      let items = listAllItems(db).filter((i) => !i.hidden);
      if (days > 0) {
        const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
        items = items.filter((i) => Date.parse(i.publishedAt) >= cutoff);
      }
      const embMap = loadEmbeddingsMap(db);
      const hits = searchIntelItems(items, query, { mode, embeddingsMap: embMap }).slice(0, limit);
      return {
        status: 200,
        body: rpcOk(id, {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  query,
                  totalHits: hits.length,
                  results: hits.map((h) => ({
                    id: h.item.id,
                    title: h.item.title,
                    sourceName: h.item.sourceName,
                    category: h.item.primaryCategory,
                    publishedAt: h.item.publishedAt,
                    url: h.item.url,
                    matchScore: h.combinedScore,
                    summary: h.item.summary,
                  })),
                },
                null,
                2
              ),
            },
          ],
        }),
      };
    }

    if (name === 'get_latest_digest') {
      const lang = args.lang === 'bilingual' ? 'bilingual' : 'zh';
      const latest = listDigests(db, 1)[0];
      const md = latest
        ? formatDigestToMarkdown(latest, { lang })
        : 'No daily digest has been generated yet.';
      return {
        status: 200,
        body: rpcOk(id, {
          content: [{ type: 'text', text: md }],
        }),
      };
    }

    if (name === 'get_item_detail') {
      const itemId = String(args.itemId || '').trim();
      const item = itemId ? getItemById(db, itemId) : null;
      if (!item) {
        return {
          status: 200,
          body: rpcOk(id, {
            isError: true,
            content: [{ type: 'text', text: `Item not found: ${itemId}` }],
          }),
        };
      }
      return {
        status: 200,
        body: rpcOk(id, {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  id: item.id,
                  title: item.title,
                  sourceName: item.sourceName,
                  sourceType: item.sourceType,
                  url: item.url,
                  publishedAt: item.publishedAt,
                  category: item.primaryCategory,
                  profileId: item.profileId,
                  score: item.computedScore,
                  stage1Score: item.stage1Score,
                  stage1Reason: item.stage1Reason,
                  summary: item.summary,
                  keyPoints: item.keyPoints,
                  topics: item.topics,
                  whyRecommended: item.whyRecommended,
                  historyContext: item.historyContext,
                  communityComments: item.communityComments,
                  fulltextFetched: item.fulltextFetched,
                  cleanContent: item.cleanContent.slice(0, 8000),
                },
                null,
                2
              ),
            },
          ],
        }),
      };
    }

    if (name === 'list_profiles_and_sources') {
      const includeDisabled = Boolean(args.includeDisabled);
      const profiles = getEditorialProfiles(db);
      const sources = listSources(db).filter((s) => includeDisabled || s.enabled);
      return {
        status: 200,
        body: rpcOk(id, {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  profiles: profiles.map((p) => ({
                    id: p.id,
                    name: p.name,
                    enabled: p.enabled,
                    minScoreThreshold: p.minScoreThreshold,
                    digestQuota: p.digestQuota,
                    matchCategories: p.matchCategories,
                  })),
                  sources: sources.map((s) => ({
                    id: s.id,
                    name: s.name,
                    type: s.type,
                    category: s.category,
                    enabled: s.enabled,
                    lastSyncAt: s.lastSyncAt,
                    consecutiveFailures: s.consecutiveFailures,
                  })),
                },
                null,
                2
              ),
            },
          ],
        }),
      };
    }

    if (name === 'trigger_sync') {
      const concurrency = typeof args.concurrency === 'number' ? args.concurrency : undefined;
      const run = helpers.triggerBackgroundSync(concurrency);
      return {
        status: 200,
        body: rpcOk(id, {
          content: [{ type: 'text', text: JSON.stringify(run, null, 2) }],
        }),
      };
    }

    return { status: 200, body: rpcError(id, -32602, `Unknown MCP tool: ${name}`) };
  }

  return { status: 200, body: rpcError(id, -32601, `Method not found: ${method}`) };
}

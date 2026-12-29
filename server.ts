import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  normalizeFeedUrlForDedup,
  parseOpmlFeedsDetailed,
  validateLlmBaseUrl,
} from './src/core/llmConfig';
import {
  formatDigestToMarkdown,
  matchItemToProfile,
  sanitizeEditorialProfile,
} from './src/core/profiles';
import { applyFeedbackToProfile, type FeedbackSignal } from './src/core/ranking';
import { searchIntelItems } from './src/core/search';
import type {
  AppSettings,
  EditorialProfile,
  EmbeddingMode,
  IntelSource,
  InterestProfile,
  ItemHistoryContext,
  LlmProviderId,
  ProxyProtocol,
  RankingWeights,
} from './src/core/types';
import { validateExternalFetchUrl } from './src/core/urlAndSanitize';
import {
  answerKnowledgeQuery,
  autoOrganizeCategoriesAndTopics,
  enrichItemContent,
  generateEmbedding,
  testLlmConnection,
} from './src/server/ai';
import { previewConnectorFetch, validateSourceConfig } from './src/server/connectors';
import {
  addCategory,
  bulkDeleteSources,
  closeDb,
  deleteCategory,
  getAppSettings,
  getCategories,
  getCategoryStatsSql,
  getConnectorCredentialsStatus,
  getDb,
  getEditorialProfiles,
  getInterestProfile,
  getItemById,
  getPublicLlmConfig,
  getPublicMcpConfig,
  getPublicNotificationConfig,
  getPublicProxyConfig,
  getRankingWeights,
  getRelatedItemsSql,
  getSetting,
  getStoredMcpToken,
  getWorkspaceStatsSql,
  insertSource,
  listAllItems,
  listDigests,
  listJobs,
  listSources,
  loadEmbeddingsMap,
  queryItemsPaginated,
  renameCategory,
  resetEditorialProfiles,
  resetToSeedData,
  saveConnectorSecrets,
  saveEditorialProfiles,
  saveEmbedding,
  saveLlmConfig,
  saveMcpConfig,
  saveNotificationConfig,
  saveProxyConfig,
  setSetting,
  updateItemState,
} from './src/server/db';
import { handleMcpJsonRpc } from './src/server/mcp';
import {
  batchEnrichItems,
  enrichItemFullTextAndComments,
  findHistoricalContextForItem,
  generateDailyDigest,
  recomputeAllItemScores,
  runTwoStageFunnel,
  syncSingleSource,
  validateSourcesBatch,
} from './src/server/pipeline';
import { closeProxyDispatchers, testProxyConnection } from './src/server/proxy';
import {
  dispatchDigestNotification,
  getSchedulerStatus,
  startBackgroundScheduler,
  stopBackgroundScheduler,
} from './src/server/scheduler';
import {
  cancelTrackedConcurrentSync,
  getSyncProgress,
  startTrackedConcurrentSync,
} from './src/server/syncManager';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const activeSessions = new Set<string>();
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function hashPassword(password: string, salt?: string): string {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, s, 64).toString('hex');
  return `${s}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, originalHex] = stored.split(':');
  if (!salt || !originalHex) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (candidate.length !== original.length) return false;
  return crypto.timingSafeEqual(candidate, original);
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie || '';
  const map: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      map[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return map;
}

function createSessionToken(): string {
  const id = crypto.randomBytes(24).toString('hex');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(id).digest('hex');
  const token = `${id}.${sig}`;
  activeSessions.add(token);
  return token;
}

function isPasswordProtectionActive(): { enabled: boolean; envConfigured: boolean } {
  const envPass = process.env.APP_PASSWORD?.trim();
  if (envPass) return { enabled: true, envConfigured: true };
  const db = getDb();
  const storedHash = getSetting<string | null>(db, 'admin_password_hash', null);
  return { enabled: Boolean(storedHash), envConfigured: false };
}

function isAuthenticated(req: Request): boolean {
  const { enabled } = isPasswordProtectionActive();
  if (!enabled) return true;
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (activeSessions.has(token)) return true;
  }
  const cookies = parseCookies(req);
  if (cookies.beacon_session && activeSessions.has(cookies.beacon_session)) {
    return true;
  }
  return false;
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!isAuthenticated(req)) {
    res.status(401).json({ error: '需要登录验证后访问' });
    return;
  }
  next();
}

function timingSafeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isMcpAuthorized(req: Request, storedToken: string): boolean {
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (storedToken) {
    if (bearer && timingSafeMatch(bearer, storedToken)) return true;
    const cookies = parseCookies(req);
    if (cookies.beacon_session && activeSessions.has(cookies.beacon_session)) return true;
    return false;
  }
  return isAuthenticated(req);
}

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || now > rec.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (rec.count >= 12) return false;
  rec.count++;
  return true;
}

export interface StartServerOptions {
  port?: number;
  host?: string;
  staticDir?: string;
  isDesktop?: boolean;
}

export async function startServer(options: StartServerOptions = {}): Promise<{
  httpServer: http.Server;
  port: number;
  close: () => Promise<void>;
}> {
  const db = getDb();
  const app = express();
  const httpServer = http.createServer(app);
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '10mb' }));

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    const sources = listSources(db);
    res.json({
      ok: true,
      mode: 'lite-sqlite',
      sourcesCount: sources.length,
      timestamp: new Date().toISOString(),
    });
  });

  // Auth endpoints
  app.get('/api/auth/status', (req, res) => {
    const { enabled, envConfigured } = isPasswordProtectionActive();
    res.json({
      passwordEnabled: enabled,
      envConfigured,
      authenticated: isAuthenticated(req),
    });
  });

  app.post('/api/auth/setup', (req, res) => {
    const { enabled } = isPasswordProtectionActive();
    if (enabled) {
      res.status(409).json({ error: '访问密码已设置' });
      return;
    }
    const password = String(req.body?.password || '').trim();
    if (password.length < 4) {
      res.status(400).json({ error: '密码长度至少为 4 位' });
      return;
    }
    setSetting(db, 'admin_password_hash', hashPassword(password));
    const appSettings = getAppSettings(db);
    setSetting(db, 'app_settings', { ...appSettings, passwordEnabled: true });
    const token = createSessionToken();
    res.setHeader(
      'Set-Cookie',
      `beacon_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=604800`
    );
    res.json({ ok: true, token });
  });

  app.post('/api/auth/login', (req, res) => {
    const ip = req.ip || 'local';
    if (!checkRateLimit(ip)) {
      res.status(429).json({ error: '登录尝试过于频繁，请 1 分钟后重试' });
      return;
    }
    const password = String(req.body?.password || '');
    const envPass = process.env.APP_PASSWORD?.trim();
    const storedHash = getSetting<string | null>(db, 'admin_password_hash', null);

    let valid = false;
    if (envPass) {
      valid = password === envPass;
    } else if (storedHash) {
      valid = verifyPassword(password, storedHash);
    } else {
      valid = true;
    }

    if (!valid) {
      res.status(401).json({ error: '访问密码不正确' });
      return;
    }
    const token = createSessionToken();
    res.setHeader(
      'Set-Cookie',
      `beacon_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=604800`
    );
    res.json({ ok: true, token });
  });

  app.post('/api/auth/logout', (req, res) => {
    const cookies = parseCookies(req);
    if (cookies.beacon_session) activeSessions.delete(cookies.beacon_session);
    res.setHeader('Set-Cookie', 'beacon_session=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0');
    res.json({ ok: true });
  });

  app.post('/api/auth/disable', requireAuth, (_req, res) => {
    if (process.env.APP_PASSWORD?.trim()) {
      res.status(400).json({ error: '由环境变量 APP_PASSWORD 强制启用，请在 Secrets 中修改' });
      return;
    }
    setSetting(db, 'admin_password_hash', null);
    const appSettings = getAppSettings(db);
    setSetting(db, 'app_settings', { ...appSettings, passwordEnabled: false });
    res.json({ ok: true });
  });

  // Items API (SQL-paginated + date-bucketed + lightweight list projection)
  app.get('/api/items', requireAuth, (req, res) => {
    const view = String(req.query.view || 'inbox'); // inbox | must_read | saved | all
    const unreadOnly = req.query.unread === 'true';
    const category = req.query.category ? String(req.query.category) : '';
    const sourceId = req.query.sourceId ? String(req.query.sourceId) : '';
    const profileId = req.query.profileId ? String(req.query.profileId) : '';
    const hideFiltered = req.query.hideFiltered === 'true' || req.query.hideFiltered === '1';
    const topic = req.query.topic ? String(req.query.topic) : '';
    const sort = String(req.query.sort || 'score'); // score | latest
    const q = req.query.q ? String(req.query.q).trim() : '';
    const dateFilter = String(req.query.date || req.query.dateBucket || 'all').trim();
    const tzOffsetRaw = req.query.tzOffset !== undefined ? Number(req.query.tzOffset) : undefined;
    const limitRaw = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
    const offsetRaw = req.query.offset !== undefined ? Number(req.query.offset) : 0;

    const settings = getAppSettings(db);
    const result = queryItemsPaginated(db, {
      view,
      unreadOnly,
      category,
      sourceId,
      profileId,
      hideFiltered,
      topic,
      q,
      dateFilter,
      tzOffsetMinutes: Number.isFinite(tzOffsetRaw) ? tzOffsetRaw : undefined,
      sort,
      limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
      offset: Number.isFinite(offsetRaw) ? offsetRaw : 0,
      maxPerSourcePerDay: settings.maxPerSourcePerDay,
      maxPerCluster: settings.maxPerCluster,
    });

    res.json(result);
  });

  app.get('/api/items/:id', requireAuth, (req, res) => {
    const item = getItemById(db, String(req.params.id));
    if (!item) {
      res.status(404).json({ error: '条目不存在' });
      return;
    }
    const related = getRelatedItemsSql(db, item, 3);
    res.json({ item, related });
  });

  app.patch('/api/items/:id/state', requireAuth, (req, res) => {
    const body = req.body as Partial<{
      read: boolean;
      saved: boolean;
      hidden: boolean;
      rating: number | null;
      note: string;
    }>;
    const updated = updateItemState(db, String(req.params.id), body);
    if (!updated) {
      res.status(404).json({ error: '条目不存在' });
      return;
    }

    // Update interest profile when user explicitly saves or marks read
    if (body.saved === true || body.read === true) {
      const profile = getInterestProfile(db);
      const signal: FeedbackSignal = body.saved ? 'saved' : 'read';
      const nextProfile = applyFeedbackToProfile(profile, updated, signal);
      setSetting(db, 'interest_profile', nextProfile);
    }

    res.json({ item: updated });
  });

  app.post('/api/items/:id/fetch-fulltext', requireAuth, async (req, res) => {
    try {
      const updated = await enrichItemFullTextAndComments(String(req.params.id));
      res.json({ item: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '原文正文抓取失败' });
    }
  });

  app.post('/api/items/:id/enrich', requireAuth, async (req, res) => {
    const item = getItemById(db, String(req.params.id));
    if (!item) {
      res.status(404).json({ error: '条目不存在' });
      return;
    }
    try {
      const profile = getInterestProfile(db);
      const editorialProfiles = getEditorialProfiles(db);
      const matchedProfile = matchItemToProfile(item, editorialProfiles);
      const historicalItems = findHistoricalContextForItem(item, 3);
      const allowFallback = Boolean(req.body?.allowFallback);

      const enriched = await enrichItemContent(
        {
          title: item.title,
          cleanContent: item.cleanContent || item.rawContent || item.title,
          sourceName: item.sourceName,
          sourceCategory: item.primaryCategory,
          existingTopics: item.topics,
          profile: matchedProfile,
          historicalItems,
          communityComments: item.communityComments,
        },
        profile,
        { strict: !allowFallback }
      );

      const historyContextObj: ItemHistoryContext | null =
        enriched.historyContextSummary && historicalItems.length > 0
          ? {
              summary: enriched.historyContextSummary,
              relatedItems: historicalItems,
              updatedAt: new Date().toISOString(),
            }
          : item.historyContext ?? null;

      db.prepare(
        `UPDATE items SET summary = ?, key_points = ?, categories = ?, primary_category = ?,
         topics = ?, entities = ?, why_recommended = ?, reading_time_min = ?,
         ai_score = ?, ai_score_reason = ?, ai_enriched = ?, profile_id = ?, history_context = ? WHERE id = ?`
      ).run(
        enriched.summary,
        JSON.stringify(enriched.keyPoints),
        JSON.stringify(enriched.categories),
        enriched.primaryCategory,
        JSON.stringify(enriched.topics),
        JSON.stringify(enriched.entities),
        enriched.whyRecommended,
        enriched.readingTimeMin,
        enriched.aiScore,
        enriched.aiScoreReason,
        enriched.usedAi ? 1 : 0,
        matchedProfile.id,
        historyContextObj ? JSON.stringify(historyContextObj) : '',
        item.id
      );

      const emb = await generateEmbedding(
        `${item.title} ${enriched.summary} ${enriched.topics.join(' ')}`
      );
      saveEmbedding(db, item.id, emb.vector, emb.model);
      recomputeAllItemScores();

      const updated = getItemById(db, item.id);
      res.json({ item: updated, usedAi: enriched.usedAi });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'AI 分析失败' });
    }
  });

  // Sources API
  app.get('/api/sources', requireAuth, (_req, res) => {
    res.json({ sources: listSources(db) });
  });

  app.post('/api/sources', requireAuth, (req, res) => {
    const body = req.body as Partial<IntelSource>;
    const type = body.type || 'rss';
    const name = String(body.name || '').trim();
    const category = String(body.category || 'IT/编程').trim();
    const config = (body.config && typeof body.config === 'object' ? body.config : {}) as Record<
      string,
      unknown
    >;

    if (!name) {
      res.status(400).json({ error: '请填写信息源名称' });
      return;
    }

    const validation = validateSourceConfig(type, config);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const source: IntelSource = {
      id: `src-${crypto.randomUUID().slice(0, 8)}`,
      type,
      name,
      category,
      config,
      enabled: body.enabled ?? true,
      schedule: String(body.schedule || '*/15 * * * *'),
      priority: Number(body.priority || 4),
      qualityRating: Number(body.qualityRating || 0.85),
      cursor: null,
      lastSyncAt: null,
      lastError: null,
      consecutiveFailures: 0,
      createdAt: new Date().toISOString(),
    };

    if (category) {
      addCategory(db, category);
    }
    insertSource(db, source);
    res.status(201).json({ source });
  });

  app.patch('/api/sources/:id', requireAuth, (req, res) => {
    const id = String(req.params.id);
    const existing = listSources(db).find((s) => s.id === id);
    if (!existing) {
      res.status(404).json({ error: '信息源不存在' });
      return;
    }
    const body = req.body as Partial<IntelSource>;
    const nextConfig = body.config ?? existing.config;
    const validation = validateSourceConfig(existing.type, nextConfig);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }

    db.prepare(
      `UPDATE sources SET name = ?, category = ?, config = ?, enabled = ?, schedule = ?, priority = ?, quality_rating = ?, consecutive_failures = ? WHERE id = ?`
    ).run(
      body.name ?? existing.name,
      body.category ?? existing.category,
      JSON.stringify(nextConfig),
      (body.enabled ?? existing.enabled) ? 1 : 0,
      body.schedule ?? existing.schedule,
      body.priority ?? existing.priority,
      body.qualityRating ?? existing.qualityRating,
      body.enabled === true && !existing.enabled ? 0 : existing.consecutiveFailures,
      id
    );
    const updated = listSources(db).find((s) => s.id === id);
    res.json({ source: updated });
  });

  app.delete('/api/sources/:id', requireAuth, (req, res) => {
    const id = String(req.params.id);
    db.prepare('DELETE FROM sources WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  app.post('/api/sources/:id/sync', requireAuth, async (req, res) => {
    try {
      const report = await syncSingleSource(String(req.params.id));
      res.json({ report });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : '同步失败' });
    }
  });

  app.post('/api/sources/sync-all', requireAuth, async (req, res) => {
    const body = (req.body || {}) as { async?: boolean; concurrency?: number };
    const concurrency = typeof body.concurrency === 'number' ? body.concurrency : undefined;
    const run = startTrackedConcurrentSync({ concurrency });
    if (body.async) {
      res.status(run.alreadyRunning ? 200 : 202).json({
        started: run.started,
        alreadyRunning: run.alreadyRunning,
        progress: run.progress,
      });
      return;
    }
    const reports = await run.promise;
    res.json({ reports, progress: getSyncProgress() });
  });

  app.get('/api/sources/sync-all/status', requireAuth, (_req, res) => {
    res.json({ progress: getSyncProgress() });
  });

  app.post('/api/sources/sync-all/cancel', requireAuth, async (_req, res) => {
    const progress = await cancelTrackedConcurrentSync(false);
    res.json({ ok: true, progress });
  });

  app.post('/api/sources/preview', requireAuth, async (req, res) => {
    const type = (req.body?.type || 'rss') as IntelSource['type'];
    const config = (req.body?.config && typeof req.body.config === 'object'
      ? req.body.config
      : {}) as Record<string, unknown>;
    const preview = await previewConnectorFetch(type, config);
    res.json(preview);
  });

  app.post('/api/sources/import-opml', requireAuth, async (req, res) => {
    const opmlXml = String(req.body?.opmlXml || '').trim();
    const autoCategorize = Boolean(req.body?.autoCategorize);
    if (!opmlXml) {
      res.status(400).json({ error: '请提供有效的 OPML 文件内容' });
      return;
    }

    const parsed = parseOpmlFeedsDetailed(opmlXml);
    if (parsed.totalOutlinesWithUrl === 0 && parsed.feeds.length === 0) {
      res.status(400).json({ error: '未在 OPML 中解析到任何订阅地址（请确认 XML 包含 xmlUrl 或 url 属性）' });
      return;
    }
    if (parsed.feeds.length === 0) {
      res.status(400).json({
        error: `解析到 ${parsed.totalOutlinesWithUrl} 个条目，但均为无效或受限内网地址（已过滤 ${parsed.invalidCount} 个）`,
      });
      return;
    }

    const existing = listSources(db);
    const existingUrls = new Set<string>();
    for (const s of existing) {
      const rawUrl =
        s.type === 'youtube' && s.config.channel_id
          ? `https://www.youtube.com/feeds/videos.xml?channel_id=${String(s.config.channel_id)}`
          : String(s.config?.url || '');
      if (rawUrl) existingUrls.add(normalizeFeedUrlForDedup(rawUrl));
    }

    const existingCats = new Set(getCategories(db));
    const newCategoriesCreated: string[] = [];
    const addedIds: string[] = [];
    let added = 0;
    let existingDuplicates = 0;
    const nowIso = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE;');
    try {
      for (const f of parsed.feeds) {
        if (existingUrls.has(f.canonicalXmlUrl)) {
          existingDuplicates++;
          continue;
        }
        const category = f.category.trim() || 'IT/编程';
        if (!existingCats.has(category)) {
          const catRes = addCategory(db, category);
          if (catRes.created) newCategoriesCreated.push(catRes.name);
          existingCats.add(catRes.name);
        }
        const newId = `src-${crypto.randomUUID().slice(0, 8)}`;
        insertSource(db, {
          id: newId,
          type: 'rss',
          name: f.title.slice(0, 80),
          category,
          config: { url: f.xmlUrl, ...(f.htmlUrl ? { htmlUrl: f.htmlUrl } : {}) },
          enabled: true,
          schedule: '*/15 * * * *',
          priority: 3,
          qualityRating: 0.8,
          cursor: null,
          lastSyncAt: null,
          lastError: null,
          consecutiveFailures: 0,
          createdAt: nowIso,
        });
        existingUrls.add(f.canonicalXmlUrl);
        addedIds.push(newId);
        added++;
      }
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      res.status(500).json({ error: err instanceof Error ? err.message : 'OPML 写入数据库失败' });
      return;
    }

    let aiOrganizeResult = null;
    if (autoCategorize && addedIds.length > 0) {
      try {
        aiOrganizeResult = await autoOrganizeCategoriesAndTopics({
          sourceIds: addedIds,
          allowNewCategories: true,
          autoUpdateTopics: true,
        });
      } catch {
        // Ignore non-fatal auto-categorize errors
      }
    }

    const skipped = existingDuplicates + parsed.internalDuplicates;
    res.json({
      added,
      skipped,
      existingDuplicates,
      internalDuplicates: parsed.internalDuplicates,
      invalidCount: parsed.invalidCount,
      totalOutlinesWithUrl: parsed.totalOutlinesWithUrl,
      totalParsed: parsed.totalOutlinesWithUrl || parsed.feeds.length,
      uniqueValidCount: parsed.feeds.length,
      newCategoriesCreated,
      aiOrganizeResult,
    });
  });

  app.post('/api/sources/validate-batch', requireAuth, async (req, res) => {
    const body = (req.body || {}) as {
      sourceIds?: string[];
      probeNetwork?: boolean;
      limit?: number;
    };
    const result = await validateSourcesBatch({
      sourceIds: Array.isArray(body.sourceIds) ? body.sourceIds : undefined,
      probeNetwork: body.probeNetwork,
      limit: typeof body.limit === 'number' ? body.limit : 80,
    });
    res.json(result);
  });

  app.post('/api/sources/batch-delete', requireAuth, (req, res) => {
    const body = (req.body || {}) as {
      ids?: string[];
      mode?: 'selected' | 'failing' | 'invalid';
    };
    const allSources = listSources(db);
    let targetIds: string[] = [];

    if (body.mode === 'failing') {
      targetIds = allSources
        .filter((s) => s.consecutiveFailures > 0 || Boolean(s.lastError))
        .map((s) => s.id);
    } else if (body.mode === 'invalid') {
      targetIds = allSources
        .filter((s) => {
          if (s.consecutiveFailures > 0 || Boolean(s.lastError)) return true;
          if (s.type === 'rss' || s.type === 'news_site') {
            return !validateExternalFetchUrl(String(s.config?.url || '')).ok;
          }
          return false;
        })
        .map((s) => s.id);
    } else if (Array.isArray(body.ids)) {
      targetIds = body.ids.map((id) => String(id));
    }

    const deletedCount = bulkDeleteSources(db, targetIds);
    const remainingCount = listSources(db).length;
    res.json({ ok: true, deletedCount, remainingCount });
  });

  app.get('/api/sources/export-opml', requireAuth, (_req, res) => {
    const sources = listSources(db);
    const escapeXml = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const outlines = sources
      .map((s) => {
        const xmlUrl =
          s.type === 'youtube' && s.config.channel_id
            ? `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(String(s.config.channel_id))}`
            : String(s.config.url || '');
        if (!xmlUrl) return '';
        return `    <outline type="rss" text="${escapeXml(s.name)}" title="${escapeXml(s.name)}" category="${escapeXml(s.category)}" xmlUrl="${escapeXml(xmlUrl)}" />`;
      })
      .filter(Boolean)
      .join('\n');
    const opml = `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n  <head><title>BeaconDesk Subscriptions</title></head>\n  <body>\n${outlines}\n  </body>\n</opml>`;
    res.setHeader('Content-Type', 'text/xml; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="beacon-desk-sources.opml"');
    res.send(opml);
  });

  app.post('/api/items/batch-enrich', requireAuth, async (req, res) => {
    const limit = Number(req.body?.limit || 24);
    const concurrency = Number(req.body?.concurrency || 4);
    const includeRead = Boolean(req.body?.includeRead);
    const forceAll = Boolean(req.body?.forceAll);
    const allowFallback = Boolean(req.body?.allowFallback);
    const result = await batchEnrichItems(limit, {
      concurrency,
      includeRead,
      forceAll,
      allowFallback,
    });
    res.json(result);
  });

  app.post('/api/items/funnel-run', requireAuth, async (req, res) => {
    try {
      const screenLimit = Number(req.body?.screenLimit || 40);
      const enrichLimit = Number(req.body?.enrichLimit || 12);
      const concurrency = Number(req.body?.concurrency || 4);
      const allowFallback = req.body?.allowFallback !== false;
      const forceRescreen = Boolean(req.body?.forceRescreen);
      const result = await runTwoStageFunnel({
        screenLimit,
        enrichLimit,
        concurrency,
        allowFallback,
        forceRescreen,
      });
      res.json({ result, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '两阶段 AI 漏斗运行失败' });
    }
  });

  // Editorial Profiles CRUD
  app.get('/api/profiles', requireAuth, (_req, res) => {
    res.json({ profiles: getEditorialProfiles(db) });
  });

  app.post('/api/profiles', requireAuth, (req, res) => {
    try {
      const body = (req.body || {}) as {
        profile?: Partial<EditorialProfile>;
        profiles?: Array<Partial<EditorialProfile>>;
      } & Partial<EditorialProfile>;
      if (Array.isArray(body.profiles)) {
        const saved = saveEditorialProfiles(
          db,
          body.profiles.map((p, idx) => sanitizeEditorialProfile(p, idx))
        );
        res.json({ profiles: saved });
        return;
      }
      const rawProfile =
        body.profile && typeof body.profile === 'object'
          ? body.profile
          : typeof body.name === 'string' && body.name.trim()
            ? body
            : null;
      if (!rawProfile) {
        res.status(400).json({ error: '请提供有效的 Editorial Profile 配置' });
        return;
      }
      const current = getEditorialProfiles(db);
      const incoming = sanitizeEditorialProfile(rawProfile, current.length);
      const existingIdx = current.findIndex((p) => p.id === incoming.id);
      const next =
        existingIdx >= 0
          ? current.map((p, i) => (i === existingIdx ? { ...incoming, isBuiltIn: p.isBuiltIn } : p))
          : [...current, { ...incoming, isBuiltIn: false }];
      const saved = saveEditorialProfiles(db, next);
      res.status(existingIdx >= 0 ? 200 : 201).json({
        profile: saved.find((p) => p.id === incoming.id) ?? incoming,
        profiles: saved,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '保存处理模板失败' });
    }
  });

  app.delete('/api/profiles/:id', requireAuth, (req, res) => {
    const id = String(req.params.id || '').trim();
    const current = getEditorialProfiles(db);
    const target = current.find((p) => p.id === id);
    if (!target) {
      res.status(404).json({ error: '处理模板不存在' });
      return;
    }
    if (target.isBuiltIn) {
      res.status(400).json({ error: '内置场景模板不可删除，您可以禁用或修改其规则' });
      return;
    }
    const saved = saveEditorialProfiles(
      db,
      current.filter((p) => p.id !== id)
    );
    res.json({ profiles: saved });
  });

  app.post('/api/profiles/reset', requireAuth, (_req, res) => {
    const profiles = resetEditorialProfiles(db);
    res.json({ profiles });
  });

  // Credentials Vault API (encrypted at rest; never returns raw secrets)
  app.get('/api/credentials', requireAuth, (_req, res) => {
    res.json({ credentialsStatus: getConnectorCredentialsStatus(db) });
  });

  app.patch('/api/credentials', requireAuth, (req, res) => {
    const body = (req.body || {}) as Partial<{
      youtubeApiKey: string;
      xBearerToken: string;
      feedlyToken: string;
      telegramBotToken: string;
      emailUser: string;
      emailPassword: string;
      githubToken: string;
    }>;
    const credentialsStatus = saveConnectorSecrets(db, body);
    res.json({ credentialsStatus });
  });

  // Categories CRUD & AI Auto-Organization
  app.get('/api/categories', requireAuth, (_req, res) => {
    res.json(getCategoryStatsSql(db));
  });

  app.post('/api/categories', requireAuth, (req, res) => {
    try {
      const name = String(req.body?.name || '');
      const result = addCategory(db, name);
      res.status(result.created ? 201 : 200).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '新增类别失败' });
    }
  });

  app.patch('/api/categories', requireAuth, (req, res) => {
    try {
      const oldName = String(req.body?.oldName || '');
      const newName = String(req.body?.newName || '');
      const categories = renameCategory(db, oldName, newName);
      res.json({ categories });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '修改类别失败' });
    }
  });

  app.post('/api/categories/delete', requireAuth, (req, res) => {
    try {
      const name = String(req.body?.name || '');
      const fallbackCategory = String(req.body?.fallbackCategory || '其他');
      const categories = deleteCategory(db, name, fallbackCategory);
      res.json({ categories });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '删除类别失败' });
    }
  });

  app.post('/api/categories/auto-organize', requireAuth, async (req, res) => {
    try {
      const body = (req.body || {}) as {
        sourceIds?: string[];
        allowNewCategories?: boolean;
        autoUpdateTopics?: boolean;
      };
      const result = await autoOrganizeCategoriesAndTopics(body);
      if (result.itemsUpdated > 0 || result.newTopicsAdded.length > 0) {
        recomputeAllItemScores();
      }
      res.json({
        result,
        categories: getCategories(db),
        interestProfile: getInterestProfile(db),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'AI 自动整理失败' });
    }
  });

  // Digests
  app.get('/api/digests', requireAuth, (_req, res) => {
    res.json({ digests: listDigests(db, 14) });
  });

  app.get('/api/digests/latest', requireAuth, (_req, res) => {
    const digests = listDigests(db, 1);
    res.json({ digest: digests[0] ?? null });
  });

  app.get('/api/digests/:id/markdown', requireAuth, (req, res) => {
    const id = String(req.params.id || '');
    const lang = req.query.lang === 'bilingual' ? 'bilingual' : 'zh';
    const digests = listDigests(db, 30);
    const target = id === 'latest' ? digests[0] : digests.find((d) => d.id === id);
    if (!target) {
      res.status(404).json({ error: '未找到指定简报' });
      return;
    }
    const md = formatDigestToMarkdown(target, { lang });
    const dateSlug = target.generatedAt.slice(0, 10);
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="BeaconDesk-Digest-${dateSlug}.md"`);
    res.send(md);
  });

  app.post('/api/digests/generate', requireAuth, async (req, res) => {
    const settings = getAppSettings(db);
    const bilingual =
      typeof req.body?.bilingual === 'boolean' ? req.body.bilingual : Boolean(settings.digestBilingual);
    if (req.body?.enrichFirst) {
      try {
        if (settings.twoStageFunnelEnabled !== false) {
          await runTwoStageFunnel({ screenLimit: 40, enrichLimit: 12, concurrency: 4, allowFallback: true });
        } else {
          await batchEnrichItems(16, { concurrency: 4 });
        }
      } catch {
        // Proceed cleanly to digest synthesis
      }
    }
    const digest = await generateDailyDigest({ bilingual });
    res.json({ digest });
  });

  // Built-in MCP Server (JSON-RPC 2.0 over HTTP)
  app.get('/api/mcp/config', requireAuth, (_req, res) => {
    res.json({ mcpConfig: getPublicMcpConfig(db) });
  });

  app.patch('/api/mcp/config', requireAuth, (req, res) => {
    const body = (req.body || {}) as Partial<{
      enabled: boolean;
      rotateToken: boolean;
      clearToken: boolean;
      customToken: string;
    }>;
    const result = saveMcpConfig(db, body);
    res.json({ mcpConfig: result.config, plainToken: result.plainToken });
  });

  app.post('/api/mcp', async (req, res) => {
    const cfg = getPublicMcpConfig(db);
    if (!cfg.enabled) {
      res.status(503).json({
        jsonrpc: '2.0',
        id: req.body?.id ?? null,
        error: { code: -32000, message: 'BeaconDesk MCP Server is disabled in settings.' },
      });
      return;
    }
    const storedToken = getStoredMcpToken(db);
    if (!isMcpAuthorized(req, storedToken)) {
      res.status(401).json({
        jsonrpc: '2.0',
        id: req.body?.id ?? null,
        error: { code: -32001, message: 'Unauthorized: invalid or missing MCP Bearer token.' },
      });
      return;
    }

    const out = await handleMcpJsonRpc(db, req.body, {
      triggerBackgroundSync: (concurrency) => {
        const run = startTrackedConcurrentSync({ concurrency });
        return {
          started: run.started,
          alreadyRunning: run.alreadyRunning,
          totalSources: run.progress.total,
        };
      },
    });
    res.status(out.status).json(out.body);
  });

  // Search & RAG Q&A
  app.get('/api/search', requireAuth, async (req, res) => {
    const q = String(req.query.q || '').trim();
    const mode = String(req.query.mode || 'hybrid') as 'hybrid' | 'keyword' | 'semantic';
    const days = Number(req.query.days || 0);

    let items = listAllItems(db).filter((i) => !i.hidden);
    if (days > 0) {
      const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
      items = items.filter((i) => Date.parse(i.publishedAt) >= cutoff);
    }

    const embeddingsMap = loadEmbeddingsMap(db);
    let queryEmbedding: number[] | undefined;
    if (q && (mode === 'semantic' || mode === 'hybrid')) {
      const emb = await generateEmbedding(q);
      // Only use external embedding if dimensions match stored embeddings
      const firstStored = embeddingsMap.values().next().value as number[] | undefined;
      if (!firstStored || firstStored.length === emb.vector.length) {
        queryEmbedding = emb.vector;
      }
    }

    const hits = searchIntelItems(items, q, { mode, embeddingsMap, queryEmbedding });
    res.json({ hits, total: hits.length });
  });

  app.post('/api/qa', requireAuth, async (req, res) => {
    const question = String(req.body?.question || '').trim();
    if (!question) {
      res.status(400).json({ error: '请输入要查询的问题' });
      return;
    }
    const items = listAllItems(db).filter((i) => !i.hidden);
    const embeddingsMap = loadEmbeddingsMap(db);
    const hits = searchIntelItems(items, question, { mode: 'hybrid', embeddingsMap });
    const topItems = (hits.length > 0 ? hits.map((h) => h.item) : items).slice(0, 5);

    try {
      const result = await answerKnowledgeQuery(question, topItems);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '问答请求失败' });
    }
  });

  // Feedback learning
  app.post('/api/feedback', requireAuth, (req, res) => {
    const itemId = String(req.body?.itemId || '');
    const signal = String(req.body?.signal || '') as FeedbackSignal;
    const validSignals: FeedbackSignal[] = ['useful', 'not_useful', 'not_interested', 'saved', 'read'];
    if (!validSignals.includes(signal)) {
      res.status(400).json({ error: '无效的反馈信号' });
      return;
    }
    const item = getItemById(db, itemId);
    if (!item) {
      res.status(404).json({ error: '条目不存在' });
      return;
    }

    const ratingMap: Partial<Record<FeedbackSignal, number>> = {
      useful: 1,
      not_useful: -1,
      not_interested: -2,
    };
    const patch: Parameters<typeof updateItemState>[2] = {};
    if (ratingMap[signal] !== undefined) patch.rating = ratingMap[signal];
    if (signal === 'not_interested') patch.hidden = true;
    const updatedItem = updateItemState(db, itemId, patch);

    const profile = getInterestProfile(db);
    const nextProfile = applyFeedbackToProfile(profile, item, signal);
    setSetting(db, 'interest_profile', nextProfile);
    recomputeAllItemScores();

    res.json({ item: updatedItem, profile: nextProfile });
  });

  // Stats & Jobs (SQL aggregate)
  app.get('/api/stats', requireAuth, (_req, res) => {
    const settings = getAppSettings(db);
    const stats = getWorkspaceStatsSql(db, settings.monthlyBudgetUsd);
    res.json({ stats });
  });

  app.get('/api/jobs', requireAuth, (_req, res) => {
    res.json({ jobs: listJobs(db, 50) });
  });

  // Settings, LLM Provider, Notifications & Data Portability
  app.get('/api/scheduler', requireAuth, (_req, res) => {
    res.json({ scheduler: getSchedulerStatus() });
  });

  app.post('/api/llm/test', requireAuth, async (req, res) => {
    const body = (req.body || {}) as {
      provider?: LlmProviderId;
      baseUrl?: string;
      model?: string;
      apiKey?: string;
    };
    const result = await testLlmConnection(body);
    res.json(result);
  });

  app.post('/api/proxy/test', requireAuth, async (req, res) => {
    const body = (req.body || {}) as {
      url?: string;
      protocol?: ProxyProtocol;
      host?: string;
      port?: number;
      username?: string;
      password?: string;
      testUrl?: string;
    };
    const result = await testProxyConnection(body);
    res.json(result);
  });

  app.post('/api/notifications/test', requireAuth, async (_req, res) => {
    const digests = listDigests(db, 1);
    if (digests.length === 0) {
      res.status(400).json({ error: '请先生成一份简报再测试推送' });
      return;
    }
    const result = await dispatchDigestNotification(digests[0], true);
    res.json(result);
  });

  app.get('/api/settings', requireAuth, (_req, res) => {
    res.json({
      appSettings: getAppSettings(db),
      interestProfile: getInterestProfile(db),
      rankingWeights: getRankingWeights(db),
      llmConfig: getPublicLlmConfig(db),
      notificationConfig: getPublicNotificationConfig(db),
      proxyConfig: getPublicProxyConfig(db),
      credentialsStatus: getConnectorCredentialsStatus(db),
      profiles: getEditorialProfiles(db),
      mcpConfig: getPublicMcpConfig(db),
      scheduler: getSchedulerStatus(),
    });
  });

  app.patch('/api/settings', requireAuth, (req, res) => {
    const body = req.body as Partial<{
      appSettings: Partial<AppSettings>;
      interestProfile: Partial<InterestProfile>;
      rankingWeights: Partial<RankingWeights>;
      llmConfig: Partial<{
        provider: LlmProviderId;
        baseUrl: string;
        model: string;
        fastModel: string;
        temperature: number;
        embeddingMode: EmbeddingMode;
        embeddingModel: string;
        apiKey: string;
        clearApiKey: boolean;
      }>;
      notificationConfig: Partial<{
        enabled: boolean;
        webhookUrl: string;
        telegramChatId: string;
        telegramBotToken: string;
        quietHoursStart: string;
        quietHoursEnd: string;
        maxAlertsPerDay: number;
      }>;
      proxyConfig: Partial<{
        enabled: boolean;
        url: string;
        protocol: ProxyProtocol;
        host: string;
        port: number;
        username: string;
        password: string;
        clearPassword: boolean;
        applyToSources: boolean;
        applyToLlm: boolean;
        bypassHosts: string;
      }>;
    }>;

    if (body.llmConfig) {
      const targetProvider = body.llmConfig.provider ?? getPublicLlmConfig(db).provider;
      if (body.llmConfig.baseUrl !== undefined && targetProvider !== 'gemini') {
        const check = validateLlmBaseUrl(targetProvider, body.llmConfig.baseUrl);
        if (!check.ok) {
          res.status(400).json({ error: check.error });
          return;
        }
      }
      saveLlmConfig(db, body.llmConfig);
    }

    if (body.proxyConfig) {
      try {
        saveProxyConfig(db, body.proxyConfig);
        closeProxyDispatchers();
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : '代理配置无效' });
        return;
      }
    }

    if (body.notificationConfig) {
      if (body.notificationConfig.webhookUrl) {
        const wCheck = validateExternalFetchUrl(body.notificationConfig.webhookUrl);
        if (!wCheck.ok) {
          res.status(400).json({ error: `Webhook 地址安全校验未通过：${wCheck.reason}` });
          return;
        }
      }
      saveNotificationConfig(db, body.notificationConfig);
    }

    if (body.appSettings) {
      const curr = getAppSettings(db);
      setSetting(db, 'app_settings', { ...curr, ...body.appSettings });
    }
    if (body.interestProfile) {
      const curr = getInterestProfile(db);
      setSetting(db, 'interest_profile', { ...curr, ...body.interestProfile });
      recomputeAllItemScores();
    }
    if (body.rankingWeights) {
      const curr = getRankingWeights(db);
      setSetting(db, 'ranking_weights', { ...curr, ...body.rankingWeights });
      recomputeAllItemScores();
    }

    res.json({
      appSettings: getAppSettings(db),
      interestProfile: getInterestProfile(db),
      rankingWeights: getRankingWeights(db),
      llmConfig: getPublicLlmConfig(db),
      notificationConfig: getPublicNotificationConfig(db),
      proxyConfig: getPublicProxyConfig(db),
      credentialsStatus: getConnectorCredentialsStatus(db),
      profiles: getEditorialProfiles(db),
      mcpConfig: getPublicMcpConfig(db),
      scheduler: getSchedulerStatus(),
    });
  });

  app.post('/api/export', requireAuth, (_req, res) => {
    const payload = {
      exportedAt: new Date().toISOString(),
      sources: listSources(db),
      items: listAllItems(db),
      digests: listDigests(db, 30),
      interestProfile: getInterestProfile(db),
      rankingWeights: getRankingWeights(db),
      appSettings: getAppSettings(db),
    };
    res.json(payload);
  });

  app.post('/api/reset-demo', requireAuth, (_req, res) => {
    resetToSeedData();
    res.json({ ok: true });
  });

  // Mount Vite middleware in dev or serve dist in prod/desktop
  let viteServerClose: (() => Promise<void>) | null = null;
  if (process.env.NODE_ENV === 'production' || options.isDesktop) {
    const distDir = path.resolve(
      options.staticDir || process.env.BEACON_STATIC_DIR || path.join(process.cwd(), 'dist')
    );
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: hmrDisabled ? false : { server: httpServer },
        hmr: hmrDisabled ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    viteServerClose = () => vite.close();
    if (hmrDisabled) {
      app.get('/@vite/client', async (_req, res, next) => {
        try {
          const transformed = await vite.transformRequest('/@vite/client');
          if (!transformed) {
            next();
            return;
          }
          const code = transformed.code.replace(
            /let wsTransport = createWebSocketModuleRunnerTransport\(\{[\s\S]*?\}\);/,
            'let wsTransport = { async connect() {}, async disconnect() {}, send() {} };'
          );
          res
            .status(200)
            .set({ 'Content-Type': 'application/javascript; charset=utf-8' })
            .end(code);
        } catch (err) {
          next(err);
        }
      });
    }
    app.use(vite.middlewares);
    app.use('*', async (req, res, next) => {
      try {
        const url = req.originalUrl;
        if (url.startsWith('/api/')) {
          next();
          return;
        }
        const htmlPath = path.resolve(process.cwd(), 'index.html');
        const template = fs.readFileSync(htmlPath, 'utf-8');
        const transformed = await vite.transformIndexHtml(url, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(transformed);
      } catch (err) {
        next(err);
      }
    });
  }

  const listenHost = options.host ?? '0.0.0.0';
  const listenPort = options.port ?? PORT;

  return await new Promise((resolve) => {
    httpServer.listen(listenPort, listenHost, () => {
      const addr = httpServer.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
      startBackgroundScheduler();
      console.log(`BeaconDesk server listening on http://${listenHost}:${actualPort}`);
      resolve({
        httpServer,
        port: actualPort,
        close: async () => {
          await cancelTrackedConcurrentSync(true);
          await stopBackgroundScheduler();
          closeProxyDispatchers();
          if (viteServerClose) await viteServerClose();
          await new Promise<void>((resClose) => {
            httpServer.close(() => resClose());
            httpServer.closeAllConnections?.();
          });
          closeDb();
        },
      });
    });
  });
}

if (process.env.BEACON_EMBEDDED !== '1') {
  startServer();
}

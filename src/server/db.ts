import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { computeDateBoundaries, isExactDateFilter, toLocalDateKey } from '../core/dateBuckets';
import { DEFAULT_EDITORIAL_PROFILES, sanitizeEditorialProfile } from '../core/profiles';
import { computeDeterministicEmbedding } from '../core/search';
import { rerankWithDiversity } from '../core/ranking';
import type {
  AppSettings,
  CategoryStats,
  CommunityComment,
  ConnectorCredentialsStatus,
  DailyDigest,
  DateBucketFilter,
  DateBucketSummary,
  DateDayCount,
  DuplicateSourceRef,
  EditorialProfile,
  EmbeddingMode,
  IntelItem,
  IntelSource,
  InterestProfile,
  ItemHistoryContext,
  JobRecord,
  LlmConfigPublic,
  LlmProviderId,
  McpConfigPublic,
  NotificationConfig,
  ProxyConfigPublic,
  ProxyProtocol,
  RankingWeights,
  UsageStats,
} from '../core/types';
import { formatProxyDisplayUrl, parseProxyUrl } from '../core/urlAndSanitize';
import { DEFAULT_CATEGORIES, LLM_PROVIDER_PRESETS, maskSecret } from '../core/llmConfig';
import { decryptSecret, encryptSecret } from './cryptoVault';
import {
  createSeedDigest,
  createSeedItems,
  createSeedJobs,
  createSeedSources,
  DEFAULT_APP_SETTINGS,
  DEFAULT_INTEREST_PROFILE,
  DEFAULT_RANKING_WEIGHTS,
} from './seed';

export function getDataDir(): string {
  const configured = process.env.BEACON_DATA_DIR?.trim();
  return configured ? path.resolve(configured) : path.resolve(process.cwd(), 'data');
}

export function getDbPath(): string {
  return path.join(getDataDir(), 'intel.db');
}

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  const dataDir = getDataDir();
  const dbPath = getDbPath();
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA cache_size = -32000;');
  db.exec('PRAGMA temp_store = MEMORY;');
  db.exec('PRAGMA mmap_size = 134217728;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  seedIfEmpty(db);
  dbInstance = db;
  return db;
}

export function closeDb(): void {
  if (!dbInstance) return;
  const db = dbInstance;
  dbInstance = null;
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // Ignore checkpoint errors if database is already closing or read-only
  }
  try {
    db.close();
  } catch {
    // Ignore if already closed
  }
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      config TEXT NOT NULL DEFAULT '{}',
      enabled INTEGER NOT NULL DEFAULT 1,
      schedule TEXT NOT NULL DEFAULT '*/15 * * * *',
      priority INTEGER NOT NULL DEFAULT 3,
      quality_rating REAL NOT NULL DEFAULT 0.8,
      cursor TEXT,
      last_sync_at TEXT,
      last_error TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
      source_name TEXT NOT NULL,
      source_type TEXT NOT NULL,
      external_id TEXT NOT NULL,
      url TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      title TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      published_at TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'en',
      content_type TEXT NOT NULL DEFAULT 'article',
      raw_content TEXT NOT NULL DEFAULT '',
      clean_content TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      key_points TEXT NOT NULL DEFAULT '[]',
      categories TEXT NOT NULL DEFAULT '[]',
      primary_category TEXT NOT NULL DEFAULT '其他',
      topics TEXT NOT NULL DEFAULT '[]',
      entities TEXT NOT NULL DEFAULT '[]',
      why_recommended TEXT NOT NULL DEFAULT '',
      reading_time_min INTEGER NOT NULL DEFAULT 3,
      content_hash TEXT NOT NULL DEFAULT '',
      simhash TEXT NOT NULL DEFAULT '0000000000000000',
      cluster_id TEXT NOT NULL,
      quality_score REAL NOT NULL DEFAULT 0.75,
      computed_score REAL NOT NULL DEFAULT 0.75,
      ai_score REAL,
      ai_score_reason TEXT NOT NULL DEFAULT '',
      ai_enriched INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ready',
      duplicate_sources TEXT NOT NULL DEFAULT '[]',
      UNIQUE (source_id, external_id)
    );

    CREATE INDEX IF NOT EXISTS idx_items_published ON items (published_at DESC);
    CREATE INDEX IF NOT EXISTS idx_items_score ON items (computed_score DESC);
    CREATE INDEX IF NOT EXISTS idx_items_cluster ON items (cluster_id);
    CREATE INDEX IF NOT EXISTS idx_items_canonical ON items (canonical_url);
    CREATE INDEX IF NOT EXISTS idx_items_cat_pub ON items (primary_category, published_at DESC);
    CREATE INDEX IF NOT EXISTS idx_items_src_pub ON items (source_id, published_at DESC);
    CREATE INDEX IF NOT EXISTS idx_items_hash ON items (content_hash);

    CREATE TABLE IF NOT EXISTS user_item_state (
      item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
      read INTEGER NOT NULL DEFAULT 0,
      saved INTEGER NOT NULL DEFAULT 0,
      hidden INTEGER NOT NULL DEFAULT 0,
      rating INTEGER,
      note TEXT NOT NULL DEFAULT '',
      read_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS item_embeddings (
      item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
      embedding TEXT NOT NULL,
      model TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      source_id TEXT,
      source_name TEXT,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 1,
      items_fetched INTEGER NOT NULL DEFAULT 0,
      items_new INTEGER NOT NULL DEFAULT 0,
      items_deduped INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS digests (
      id TEXT PRIMARY KEY,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      generated_at TEXT NOT NULL,
      content TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS llm_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day TEXT NOT NULL,
      month TEXT NOT NULL,
      model TEXT NOT NULL,
      tokens INTEGER NOT NULL,
      cost_usd REAL NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_user_state_flags ON user_item_state (hidden, read, saved, item_id);
  `);

  // Safe idempotent column migrations for existing SQLite databases
  const cols = db.prepare('PRAGMA table_info(items)').all() as Array<{ name: string }>;
  const colNames = new Set(cols.map((c) => c.name));
  if (!colNames.has('ai_score')) {
    db.exec('ALTER TABLE items ADD COLUMN ai_score REAL;');
  }
  if (!colNames.has('ai_score_reason')) {
    db.exec("ALTER TABLE items ADD COLUMN ai_score_reason TEXT NOT NULL DEFAULT '';");
  }
  if (!colNames.has('ai_enriched')) {
    db.exec('ALTER TABLE items ADD COLUMN ai_enriched INTEGER NOT NULL DEFAULT 0;');
  }
  if (!colNames.has('profile_id')) {
    db.exec("ALTER TABLE items ADD COLUMN profile_id TEXT NOT NULL DEFAULT '';");
  }
  if (!colNames.has('stage1_score')) {
    db.exec('ALTER TABLE items ADD COLUMN stage1_score REAL;');
  }
  if (!colNames.has('stage1_reason')) {
    db.exec("ALTER TABLE items ADD COLUMN stage1_reason TEXT NOT NULL DEFAULT '';");
  }
  if (!colNames.has('stage1_passed')) {
    db.exec('ALTER TABLE items ADD COLUMN stage1_passed INTEGER NOT NULL DEFAULT 1;');
  }
  if (!colNames.has('history_context')) {
    db.exec("ALTER TABLE items ADD COLUMN history_context TEXT NOT NULL DEFAULT '';");
  }
  if (!colNames.has('community_comments')) {
    db.exec("ALTER TABLE items ADD COLUMN community_comments TEXT NOT NULL DEFAULT '[]';");
  }
  if (!colNames.has('fulltext_fetched')) {
    db.exec('ALTER TABLE items ADD COLUMN fulltext_fetched INTEGER NOT NULL DEFAULT 0;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_items_enriched_pub ON items (ai_enriched, published_at DESC);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_items_stage1 ON items (stage1_passed, stage1_score DESC);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_items_profile ON items (profile_id, published_at DESC);');
}

function seedIfEmpty(db: DatabaseSync): void {
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM sources').get() as { cnt: number };
  if (row.cnt > 0) return;

  const sources = createSeedSources();
  for (const s of sources) {
    insertSource(db, s);
  }

  const items = createSeedItems();
  for (const it of items) {
    insertItem(db, it);
    const vec = computeDeterministicEmbedding(`${it.title} ${it.summary} ${it.topics.join(' ')}`);
    saveEmbedding(db, it.id, vec, 'local-deterministic-64d');
  }

  const digest = createSeedDigest(items);
  insertDigest(db, digest);

  for (const job of createSeedJobs()) {
    insertJob(db, job);
  }

  setSetting(db, 'interest_profile', DEFAULT_INTEREST_PROFILE);
  setSetting(db, 'ranking_weights', DEFAULT_RANKING_WEIGHTS);
  setSetting(db, 'app_settings', DEFAULT_APP_SETTINGS);
  setSetting(db, 'categories', DEFAULT_CATEGORIES);
}

export function resetToSeedData(): void {
  const db = getDb();
  db.exec('DELETE FROM user_item_state; DELETE FROM item_embeddings; DELETE FROM items; DELETE FROM sources; DELETE FROM jobs; DELETE FROM digests; DELETE FROM llm_usage;');
  const sources = createSeedSources();
  for (const s of sources) insertSource(db, s);
  const items = createSeedItems();
  for (const it of items) {
    insertItem(db, it);
    const vec = computeDeterministicEmbedding(`${it.title} ${it.summary} ${it.topics.join(' ')}`);
    saveEmbedding(db, it.id, vec, 'local-deterministic-64d');
  }
  insertDigest(db, createSeedDigest(items));
  for (const job of createSeedJobs()) insertJob(db, job);
  setSetting(db, 'interest_profile', DEFAULT_INTEREST_PROFILE);
  setSetting(db, 'ranking_weights', DEFAULT_RANKING_WEIGHTS);
  setSetting(db, 'categories', DEFAULT_CATEGORIES);
}

export function insertSource(db: DatabaseSync, s: IntelSource): void {
  db.prepare(
    `INSERT INTO sources (id, type, name, category, config, enabled, schedule, priority, quality_rating, cursor, last_sync_at, last_error, consecutive_failures, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    s.id,
    s.type,
    s.name,
    s.category,
    JSON.stringify(s.config),
    s.enabled ? 1 : 0,
    s.schedule,
    s.priority,
    s.qualityRating,
    s.cursor,
    s.lastSyncAt,
    s.lastError,
    s.consecutiveFailures,
    s.createdAt
  );
}

export function listSources(db: DatabaseSync): IntelSource[] {
  const rows = db.prepare('SELECT * FROM sources ORDER BY priority DESC, created_at ASC').all() as Array<
    Record<string, unknown>
  >;
  const counts = db
    .prepare(
      `SELECT i.source_id,
              COUNT(*) AS total_count,
              SUM(CASE WHEN COALESCE(u.read, 0) = 0 AND COALESCE(u.hidden, 0) = 0 THEN 1 ELSE 0 END) AS unread_count
       FROM items i
       LEFT JOIN user_item_state u ON u.item_id = i.id
       GROUP BY i.source_id`
    )
    .all() as Array<{ source_id: string; total_count: number; unread_count: number }>;

  const countMap = new Map(counts.map((c) => [c.source_id, c]));

  return rows.map((r) => {
    const id = String(r.id);
    const c = countMap.get(id);
    return {
      id,
      type: String(r.type) as IntelSource['type'],
      name: String(r.name),
      category: String(r.category),
      config: JSON.parse(String(r.config || '{}')),
      enabled: Boolean(r.enabled),
      schedule: String(r.schedule),
      priority: Number(r.priority),
      qualityRating: Number(r.quality_rating),
      cursor: r.cursor ? String(r.cursor) : null,
      lastSyncAt: r.last_sync_at ? String(r.last_sync_at) : null,
      lastError: r.last_error ? String(r.last_error) : null,
      consecutiveFailures: Number(r.consecutive_failures),
      createdAt: String(r.created_at),
      itemCount: c?.total_count ?? 0,
      unreadCount: c?.unread_count ?? 0,
    };
  });
}

export function getSourceById(db: DatabaseSync, id: string): IntelSource | null {
  return listSources(db).find((s) => s.id === id) ?? null;
}

export function bulkDeleteSources(db: DatabaseSync, ids: string[]): number {
  const uniqueIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) return 0;
  let deleted = 0;
  db.exec('BEGIN IMMEDIATE;');
  try {
    const stmt = db.prepare('DELETE FROM sources WHERE id = ?');
    for (const id of uniqueIds) {
      const info = stmt.run(id);
      deleted += Number(info.changes || 0);
    }
    db.exec('COMMIT;');
    return deleted;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function getCategories(db: DatabaseSync): string[] {
  const stored = getSetting<string[] | null>(db, 'categories', null);
  const base = Array.isArray(stored) && stored.length > 0 ? stored : [...DEFAULT_CATEGORIES];
  const set = new Set<string>(base.map((c) => String(c).trim()).filter(Boolean));

  // Ensure categories referenced in sources/items are visible
  const sourceCats = db.prepare('SELECT DISTINCT category FROM sources').all() as Array<{ category: string }>;
  for (const r of sourceCats) {
    if (r.category && r.category.trim()) set.add(r.category.trim());
  }
  const itemCats = db.prepare('SELECT DISTINCT primary_category FROM items').all() as Array<{
    primary_category: string;
  }>;
  for (const r of itemCats) {
    if (r.primary_category && r.primary_category.trim()) set.add(r.primary_category.trim());
  }
  set.add('其他');
  return [...set];
}

export function saveCategories(db: DatabaseSync, categories: string[]): string[] {
  const cleaned = [...new Set(categories.map((c) => c.trim()).filter(Boolean))];
  if (!cleaned.includes('其他')) cleaned.push('其他');
  setSetting(db, 'categories', cleaned);
  return cleaned;
}

export function addCategory(db: DatabaseSync, rawName: string): { categories: string[]; created: boolean; name: string } {
  const name = rawName.trim().slice(0, 32);
  if (!name) {
    throw new Error('类别名称不能为空');
  }
  const current = getCategories(db);
  if (current.includes(name)) {
    return { categories: current, created: false, name };
  }
  const idxOther = current.indexOf('其他');
  const next =
    idxOther >= 0
      ? [...current.slice(0, idxOther), name, ...current.slice(idxOther)]
      : [...current, name];
  const saved = saveCategories(db, next);
  return { categories: saved, created: true, name };
}

export function renameCategory(db: DatabaseSync, rawOldName: string, rawNewName: string): string[] {
  const oldName = rawOldName.trim();
  const newName = rawNewName.trim().slice(0, 32);
  if (!oldName || !newName) {
    throw new Error('原类别名与新类别名均不能为空');
  }
  if (oldName === '其他') {
    throw new Error('默认兜底类别「其他」不可重命名');
  }
  if (oldName === newName) return getCategories(db);

  const current = getCategories(db);
  if (!current.includes(oldName)) {
    throw new Error(`类别「${oldName}」不存在`);
  }

  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare('UPDATE sources SET category = ? WHERE category = ?').run(newName, oldName);
    db.prepare('UPDATE items SET primary_category = ? WHERE primary_category = ?').run(newName, oldName);
    const rows = db.prepare('SELECT id, categories FROM items WHERE categories LIKE ?').all(`%${oldName}%`) as Array<{
      id: string;
      categories: string;
    }>;
    const upd = db.prepare('UPDATE items SET categories = ? WHERE id = ?');
    for (const r of rows) {
      try {
        const parsed = JSON.parse(r.categories) as Array<{ name: string; confidence: number }>;
        if (Array.isArray(parsed)) {
          const updated = parsed.map((c) => (c.name === oldName ? { ...c, name: newName } : c));
          upd.run(JSON.stringify(updated), r.id);
        }
      } catch {
        // ignore malformed JSON
      }
    }
    const nextList = current.map((c) => (c === oldName ? newName : c));
    const saved = saveCategories(db, nextList);
    db.exec('COMMIT;');
    return saved;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function deleteCategory(db: DatabaseSync, rawName: string, fallback = '其他'): string[] {
  const name = rawName.trim();
  const targetFallback = fallback.trim() || '其他';
  if (!name) throw new Error('请指定要删除的类别名称');
  if (name === '其他') throw new Error('默认兜底类别「其他」不可删除');
  if (name === targetFallback) throw new Error('迁移目标类别不能与待删除类别相同');

  const current = getCategories(db);
  if (!current.includes(name)) {
    throw new Error(`类别「${name}」不存在`);
  }

  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare('UPDATE sources SET category = ? WHERE category = ?').run(targetFallback, name);
    db.prepare('UPDATE items SET primary_category = ? WHERE primary_category = ?').run(targetFallback, name);
    const rows = db.prepare('SELECT id, categories FROM items WHERE categories LIKE ?').all(`%${name}%`) as Array<{
      id: string;
      categories: string;
    }>;
    const upd = db.prepare('UPDATE items SET categories = ? WHERE id = ?');
    for (const r of rows) {
      try {
        const parsed = JSON.parse(r.categories) as Array<{ name: string; confidence: number }>;
        if (Array.isArray(parsed)) {
          const filtered = parsed.filter((c) => c.name !== name);
          const finalCats = filtered.length > 0 ? filtered : [{ name: targetFallback, confidence: 0.7 }];
          upd.run(JSON.stringify(finalCats), r.id);
        }
      } catch {
        // ignore malformed
      }
    }
    const nextList = current.filter((c) => c !== name);
    if (!nextList.includes(targetFallback)) nextList.push(targetFallback);
    const saved = saveCategories(db, nextList);
    db.exec('COMMIT;');
    return saved;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function insertItem(db: DatabaseSync, it: IntelItem): void {
  db.prepare(
    `INSERT OR IGNORE INTO items (
      id, source_id, source_name, source_type, external_id, url, canonical_url,
      title, author, published_at, fetched_at, language, content_type,
      raw_content, clean_content, summary, key_points, categories, primary_category,
      topics, entities, why_recommended, reading_time_min, content_hash, simhash,
      cluster_id, quality_score, computed_score, ai_score, ai_score_reason, ai_enriched,
      profile_id, stage1_score, stage1_reason, stage1_passed, history_context,
      community_comments, fulltext_fetched,
      status, duplicate_sources
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    it.id,
    it.sourceId,
    it.sourceName,
    it.sourceType,
    it.externalId,
    it.url,
    it.canonicalUrl,
    it.title,
    it.author,
    it.publishedAt,
    it.fetchedAt,
    it.language,
    it.contentType,
    it.rawContent,
    it.cleanContent,
    it.summary,
    JSON.stringify(it.keyPoints),
    JSON.stringify(it.categories),
    it.primaryCategory,
    JSON.stringify(it.topics),
    JSON.stringify(it.entities),
    it.whyRecommended,
    it.readingTimeMin,
    it.contentHash,
    it.simhash,
    it.clusterId,
    it.qualityScore,
    it.computedScore,
    typeof it.aiScore === 'number' ? it.aiScore : null,
    it.aiScoreReason ?? '',
    it.aiEnriched ? 1 : 0,
    it.profileId ?? '',
    typeof it.stage1Score === 'number' ? it.stage1Score : null,
    it.stage1Reason ?? '',
    it.stage1Passed === false ? 0 : 1,
    it.historyContext ? JSON.stringify(it.historyContext) : '',
    JSON.stringify(it.communityComments ?? []),
    it.fulltextFetched ? 1 : 0,
    it.status,
    JSON.stringify(it.duplicateSources)
  );

  db.prepare(
    `INSERT OR IGNORE INTO user_item_state (item_id, read, saved, hidden, rating, note, read_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    it.id,
    it.read ? 1 : 0,
    it.saved ? 1 : 0,
    it.hidden ? 1 : 0,
    it.rating,
    it.note,
    it.readAt,
    new Date().toISOString()
  );
}

const ITEM_METADATA_SELECT_COLS = `
  i.id, i.source_id, i.source_name, i.source_type, i.external_id, i.url, i.canonical_url,
  i.title, i.author, i.published_at, i.fetched_at, i.language, i.content_type,
  '' AS raw_content, '' AS clean_content,
  i.summary, i.key_points, i.categories, i.primary_category, i.topics, i.entities,
  i.why_recommended, i.reading_time_min, i.content_hash, i.simhash, i.cluster_id,
  i.quality_score, i.computed_score, i.ai_score, i.ai_score_reason, i.ai_enriched,
  i.profile_id, i.stage1_score, i.stage1_reason, i.stage1_passed, i.history_context,
  i.community_comments, i.fulltext_fetched,
  i.status, i.duplicate_sources
`;

function safeParseJson<T>(raw: unknown, fallback: T): T {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

function rowToItem(r: Record<string, unknown>): IntelItem {
  const parsedHistory = safeParseJson<ItemHistoryContext | null>(r.history_context, null);
  const parsedComments = safeParseJson<CommunityComment[]>(r.community_comments, []);
  return {
    id: String(r.id),
    sourceId: String(r.source_id),
    sourceName: String(r.source_name),
    sourceType: String(r.source_type) as IntelItem['sourceType'],
    externalId: String(r.external_id),
    url: String(r.url),
    canonicalUrl: String(r.canonical_url),
    title: String(r.title),
    author: String(r.author || ''),
    publishedAt: String(r.published_at),
    fetchedAt: String(r.fetched_at),
    language: String(r.language || 'en'),
    contentType: String(r.content_type) as IntelItem['contentType'],
    rawContent: String(r.raw_content || ''),
    cleanContent: String(r.clean_content || ''),
    summary: String(r.summary || ''),
    keyPoints: safeParseJson<string[]>(r.key_points, []),
    categories: safeParseJson(r.categories, []),
    primaryCategory: String(r.primary_category || '其他'),
    topics: safeParseJson<string[]>(r.topics, []),
    entities: safeParseJson<string[]>(r.entities, []),
    whyRecommended: String(r.why_recommended || ''),
    readingTimeMin: Number(r.reading_time_min || 3),
    contentHash: String(r.content_hash || ''),
    simhash: String(r.simhash || ''),
    clusterId: String(r.cluster_id),
    qualityScore: Number(r.quality_score || 0.75),
    computedScore: Number(r.computed_score || 0.75),
    aiScore: r.ai_score === null || r.ai_score === undefined ? undefined : Number(r.ai_score),
    aiScoreReason: r.ai_score_reason ? String(r.ai_score_reason) : undefined,
    aiEnriched: Boolean(r.ai_enriched),
    profileId: r.profile_id ? String(r.profile_id) : undefined,
    stage1Score: r.stage1_score === null || r.stage1_score === undefined ? undefined : Number(r.stage1_score),
    stage1Reason: r.stage1_reason ? String(r.stage1_reason) : undefined,
    stage1Passed: r.stage1_passed === undefined || r.stage1_passed === null ? true : Boolean(r.stage1_passed),
    historyContext: parsedHistory && parsedHistory.summary ? parsedHistory : undefined,
    communityComments: Array.isArray(parsedComments) && parsedComments.length > 0 ? parsedComments : undefined,
    fulltextFetched: Boolean(r.fulltext_fetched),
    status: String(r.status || 'ready') as IntelItem['status'],
    duplicateSources: safeParseJson(r.duplicate_sources, []),
    read: Boolean(r.read),
    saved: Boolean(r.saved),
    hidden: Boolean(r.hidden),
    rating: r.rating === null || r.rating === undefined ? null : Number(r.rating),
    note: String(r.note || ''),
    readAt: r.read_at ? String(r.read_at) : null,
  };
}

export function listAllItems(db: DatabaseSync): IntelItem[] {
  const rows = db
    .prepare(
      `SELECT i.*, COALESCE(u.read, 0) AS read, COALESCE(u.saved, 0) AS saved,
              COALESCE(u.hidden, 0) AS hidden, u.rating, COALESCE(u.note, '') AS note, u.read_at
       FROM items i
       LEFT JOIN user_item_state u ON u.item_id = i.id
       ORDER BY i.computed_score DESC, i.published_at DESC`
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map(rowToItem);
}

/**
 * Lightweight list without multi-KB raw_content / clean_content columns for fast scoring,
 * digest selection, and category operations.
 */
export function listItemMetadata(db: DatabaseSync, limit?: number): IntelItem[] {
  const sql = `
    SELECT ${ITEM_METADATA_SELECT_COLS},
           COALESCE(u.read, 0) AS read, COALESCE(u.saved, 0) AS saved,
           COALESCE(u.hidden, 0) AS hidden, u.rating, COALESCE(u.note, '') AS note, u.read_at
    FROM items i
    LEFT JOIN user_item_state u ON u.item_id = i.id
    ORDER BY i.computed_score DESC, i.published_at DESC
    ${typeof limit === 'number' && limit > 0 ? 'LIMIT ?' : ''}
  `;
  const rows = (
    typeof limit === 'number' && limit > 0
      ? db.prepare(sql).all(limit)
      : db.prepare(sql).all()
  ) as Array<Record<string, unknown>>;
  return rows.map(rowToItem);
}

export interface DedupCandidateRow {
  id: string;
  sourceId: string;
  externalId: string;
  canonicalUrl: string;
  title: string;
  contentHash: string;
  simhash: string;
  clusterId: string;
  duplicateSources: DuplicateSourceRef[];
  read: boolean;
  topics: string[];
}

export function listDedupCandidates(db: DatabaseSync): DedupCandidateRow[] {
  const rows = db
    .prepare(
      `SELECT i.id, i.source_id, i.external_id, i.canonical_url, i.title,
              i.content_hash, i.simhash, i.cluster_id, i.duplicate_sources, i.topics,
              COALESCE(u.read, 0) AS read
       FROM items i
       LEFT JOIN user_item_state u ON u.item_id = i.id`
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    sourceId: String(r.source_id),
    externalId: String(r.external_id),
    canonicalUrl: String(r.canonical_url),
    title: String(r.title),
    contentHash: String(r.content_hash || ''),
    simhash: String(r.simhash || ''),
    clusterId: String(r.cluster_id),
    duplicateSources: JSON.parse(String(r.duplicate_sources || '[]')),
    topics: JSON.parse(String(r.topics || '[]')),
    read: Boolean(r.read),
  }));
}

export function batchUpdateItemScores(
  db: DatabaseSync,
  updates: Array<{ id: string; score: number }>
): void {
  if (updates.length === 0) return;
  db.exec('BEGIN IMMEDIATE;');
  try {
    const stmt = db.prepare('UPDATE items SET computed_score = ? WHERE id = ?');
    for (const u of updates) {
      stmt.run(u.score, u.id);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export interface ItemsQueryOptions {
  view?: 'inbox' | 'must_read' | 'saved' | 'all' | string;
  unreadOnly?: boolean;
  category?: string;
  sourceId?: string;
  profileId?: string;
  hideFiltered?: boolean;
  topic?: string;
  q?: string;
  dateFilter?: DateBucketFilter;
  tzOffsetMinutes?: number;
  sort?: 'score' | 'latest' | string;
  limit?: number;
  offset?: number;
  maxPerSourcePerDay?: number;
  maxPerCluster?: number;
  nowMs?: number;
}

export function queryItemsPaginated(
  db: DatabaseSync,
  options: ItemsQueryOptions = {}
): {
  items: IntelItem[];
  total: number;
  hasMore: boolean;
  dateBuckets: DateBucketSummary;
} {
  const view = options.view || 'inbox';
  const sort = options.sort === 'latest' ? 'latest' : 'score';
  const dateFilter = (options.dateFilter || 'all').trim() || 'all';
  const tzOffset =
    typeof options.tzOffsetMinutes === 'number' && Number.isFinite(options.tzOffsetMinutes)
      ? options.tzOffsetMinutes
      : new Date().getTimezoneOffset();
  const boundaries = computeDateBoundaries(options.nowMs ?? Date.now(), tzOffset);

  const whereClauses: string[] = ['COALESCE(u.hidden, 0) = 0'];
  const params: Array<string | number> = [];

  if (view === 'saved') {
    whereClauses.push('COALESCE(u.saved, 0) = 1');
  } else if (view === 'inbox' || options.unreadOnly) {
    whereClauses.push('COALESCE(u.read, 0) = 0');
  }

  if (options.category && options.category !== 'all') {
    whereClauses.push('(i.primary_category = ? OR i.categories LIKE ?)');
    params.push(options.category, `%"${options.category}"%`);
  }

  if (options.sourceId) {
    whereClauses.push('i.source_id = ?');
    params.push(options.sourceId);
  }

  if (options.profileId && options.profileId !== 'all') {
    whereClauses.push('i.profile_id = ?');
    params.push(options.profileId);
  }

  if (options.hideFiltered) {
    whereClauses.push('COALESCE(i.stage1_passed, 1) = 1');
  }

  if (options.topic && options.topic.trim()) {
    const tl = `%${options.topic.trim().toLowerCase()}%`;
    whereClauses.push('(LOWER(i.topics) LIKE ? OR LOWER(i.title) LIKE ? OR LOWER(i.summary) LIKE ?)');
    params.push(tl, tl, tl);
  }

  if (options.q && options.q.trim()) {
    const ql = `%${options.q.trim().toLowerCase()}%`;
    whereClauses.push('(LOWER(i.title) LIKE ? OR LOWER(i.summary) LIKE ? OR LOWER(i.topics) LIKE ?)');
    params.push(ql, ql, ql);
  }

  const baseWhere = whereClauses.join(' AND ');

  // 1. Scan only (published_at, read) for rows matching base filters to build fast date buckets
  const timelineRows = db
    .prepare(
      `SELECT i.published_at, COALESCE(u.read, 0) AS read
       FROM items i
       LEFT JOIN user_item_state u ON u.item_id = i.id
       WHERE ${baseWhere}`
    )
    .all(...params) as Array<{ published_at: string; read: number }>;

  let todayCount = 0;
  let yesterdayCount = 0;
  let weekCount = 0;
  let olderCount = 0;
  const dayMap = new Map<string, { total: number; unread: number }>();

  for (const r of timelineRows) {
    const pubIso = r.published_at;
    const key = toLocalDateKey(pubIso, tzOffset);
    const existing = dayMap.get(key) || { total: 0, unread: 0 };
    existing.total++;
    if (!r.read) existing.unread++;
    dayMap.set(key, existing);

    if (pubIso >= boundaries.todayStartIso && pubIso < boundaries.todayEndIso) {
      todayCount++;
    } else if (pubIso >= boundaries.yesterdayStartIso && pubIso < boundaries.todayStartIso) {
      yesterdayCount++;
    }

    if (pubIso >= boundaries.weekStartIso) {
      weekCount++;
    } else {
      olderCount++;
    }
  }

  const days: DateDayCount[] = [...dayMap.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 30)
    .map(([date, c]) => ({ date, total: c.total, unread: c.unread }));

  const dateBuckets: DateBucketSummary = {
    all: timelineRows.length,
    today: todayCount,
    yesterday: yesterdayCount,
    week: weekCount,
    older: olderCount,
    todayKey: boundaries.todayKey,
    yesterdayKey: boundaries.yesterdayKey,
    days,
  };

  // 2. Apply dateFilter clause
  const dateWhereClauses = [...whereClauses];
  const dateParams = [...params];

  if (dateFilter === 'today') {
    dateWhereClauses.push('i.published_at >= ? AND i.published_at < ?');
    dateParams.push(boundaries.todayStartIso, boundaries.todayEndIso);
  } else if (dateFilter === 'yesterday') {
    dateWhereClauses.push('i.published_at >= ? AND i.published_at < ?');
    dateParams.push(boundaries.yesterdayStartIso, boundaries.todayStartIso);
  } else if (dateFilter === 'week') {
    dateWhereClauses.push('i.published_at >= ?');
    dateParams.push(boundaries.weekStartIso);
  } else if (dateFilter === 'older') {
    dateWhereClauses.push('i.published_at < ?');
    dateParams.push(boundaries.weekStartIso);
  } else if (isExactDateFilter(dateFilter)) {
    const [yy, mm, dd] = dateFilter.split('-').map(Number);
    const startMs = Date.UTC(yy, mm - 1, dd, 0, 0, 0, 0) + tzOffset * 60_000;
    const startIso = new Date(startMs).toISOString();
    const endIso = new Date(startMs + 24 * 60 * 60 * 1000).toISOString();
    dateWhereClauses.push('i.published_at >= ? AND i.published_at < ?');
    dateParams.push(startIso, endIso);
  }

  const fullWhere = dateWhereClauses.join(' AND ');
  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM items i
       LEFT JOIN user_item_state u ON u.item_id = i.id
       WHERE ${fullWhere}`
    )
    .get(...dateParams) as { cnt: number };
  const total = view === 'must_read' ? Math.min(5, countRow.cnt) : countRow.cnt;

  const limit =
    view === 'must_read'
      ? 5
      : typeof options.limit === 'number' && options.limit > 0
        ? Math.min(250, Math.round(options.limit))
        : 200;
  const offset =
    view === 'must_read'
      ? 0
      : typeof options.offset === 'number' && options.offset >= 0
        ? Math.round(options.offset)
        : 0;

  if (sort === 'latest') {
    const rows = db
      .prepare(
        `SELECT ${ITEM_METADATA_SELECT_COLS},
                COALESCE(u.read, 0) AS read, COALESCE(u.saved, 0) AS saved,
                COALESCE(u.hidden, 0) AS hidden, u.rating, COALESCE(u.note, '') AS note, u.read_at
         FROM items i
         LEFT JOIN user_item_state u ON u.item_id = i.id
         WHERE ${fullWhere}
         ORDER BY i.published_at DESC, i.computed_score DESC
         LIMIT ? OFFSET ?`
      )
      .all(...dateParams, limit, offset) as Array<Record<string, unknown>>;
    const items = rows.map(rowToItem);
    return { items, total, hasMore: offset + items.length < total, dateBuckets };
  }

  // Score-ordered with MMR diversity: hydrate bounded top window for fast response even with thousands of items
  const windowLimit = Math.max(limit + offset, 400);
  const candidateRows = db
    .prepare(
      `SELECT ${ITEM_METADATA_SELECT_COLS},
              COALESCE(u.read, 0) AS read, COALESCE(u.saved, 0) AS saved,
              COALESCE(u.hidden, 0) AS hidden, u.rating, COALESCE(u.note, '') AS note, u.read_at
       FROM items i
       LEFT JOIN user_item_state u ON u.item_id = i.id
       WHERE ${fullWhere}
       ORDER BY i.computed_score DESC, i.published_at DESC
       LIMIT ?`
    )
    .all(...dateParams, windowLimit) as Array<Record<string, unknown>>;

  const reranked = rerankWithDiversity(
    candidateRows.map(rowToItem),
    options.maxPerSourcePerDay ?? 5,
    options.maxPerCluster ?? 2
  );
  const paged = reranked.slice(offset, offset + limit);
  return {
    items: paged,
    total,
    hasMore: offset + paged.length < total,
    dateBuckets,
  };
}

export function getRelatedItemsSql(db: DatabaseSync, item: IntelItem, limit = 3): IntelItem[] {
  const rows = db
    .prepare(
      `SELECT ${ITEM_METADATA_SELECT_COLS},
              COALESCE(u.read, 0) AS read, COALESCE(u.saved, 0) AS saved,
              COALESCE(u.hidden, 0) AS hidden, u.rating, COALESCE(u.note, '') AS note, u.read_at
       FROM items i
       LEFT JOIN user_item_state u ON u.item_id = i.id
       WHERE COALESCE(u.hidden, 0) = 0
         AND i.id != ?
         AND i.primary_category = ?
       ORDER BY i.computed_score DESC, i.published_at DESC
       LIMIT ?`
    )
    .all(item.id, item.primaryCategory, limit) as Array<Record<string, unknown>>;
  return rows.map(rowToItem);
}

export function getWorkspaceStatsSql(db: DatabaseSync, monthlyBudgetUsd: number): UsageStats {
  const itemAgg = db
    .prepare(
      `SELECT COUNT(*) AS total_items,
              SUM(CASE WHEN COALESCE(u.read, 0) = 0 THEN 1 ELSE 0 END) AS unread_count,
              SUM(CASE WHEN COALESCE(u.saved, 0) = 1 THEN 1 ELSE 0 END) AS saved_count
       FROM items i
       LEFT JOIN user_item_state u ON u.item_id = i.id
       WHERE COALESCE(u.hidden, 0) = 0`
    )
    .get() as { total_items: number; unread_count: number | null; saved_count: number | null };

  const dupRows = db
    .prepare(
      `SELECT i.duplicate_sources
       FROM items i
       LEFT JOIN user_item_state u ON u.item_id = i.id
       WHERE COALESCE(u.hidden, 0) = 0 AND i.duplicate_sources != '[]'`
    )
    .all() as Array<{ duplicate_sources: string }>;
  let dedupedClusters = 0;
  for (const r of dupRows) {
    try {
      const arr = JSON.parse(r.duplicate_sources) as unknown[];
      dedupedClusters += Array.isArray(arr) ? arr.length : 0;
    } catch {
      // ignore
    }
  }

  const catRows = db
    .prepare(
      `SELECT i.primary_category, COUNT(*) AS cnt
       FROM items i
       LEFT JOIN user_item_state u ON u.item_id = i.id
       WHERE COALESCE(u.hidden, 0) = 0
       GROUP BY i.primary_category`
    )
    .all() as Array<{ primary_category: string; cnt: number }>;
  const categoryCounts: Record<string, number> = {};
  for (const r of catRows) {
    categoryCounts[r.primary_category] = r.cnt;
  }

  const srcAgg = db
    .prepare(
      `SELECT SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS active_sources,
              SUM(CASE WHEN consecutive_failures >= 3 THEN 1 ELSE 0 END) AS failing_sources
       FROM sources`
    )
    .get() as { active_sources: number | null; failing_sources: number | null };

  const llm = getLlmUsageSummary(db);
  const unreadCount = itemAgg.unread_count ?? 0;

  return {
    totalItems: itemAgg.total_items ?? 0,
    unreadCount,
    savedCount: itemAgg.saved_count ?? 0,
    mustReadCount: Math.min(5, unreadCount),
    dedupedClusters,
    activeSources: srcAgg.active_sources ?? 0,
    failingSources: srcAgg.failing_sources ?? 0,
    llmCallsToday: llm.callsToday,
    llmTokensMonth: llm.tokensMonth,
    llmCostMonthUsd: llm.costMonthUsd,
    monthlyBudgetUsd,
    categoryCounts,
  };
}

export function getCategoryStatsSql(db: DatabaseSync): {
  categories: Record<string, CategoryStats>;
  list: string[];
} {
  const list = getCategories(db);
  const counts: Record<string, CategoryStats> = {};
  for (const c of list) {
    counts[c] = { total: 0, unread: 0, sourceCount: 0 };
  }

  const itemAgg = db
    .prepare(
      `SELECT i.primary_category,
              COUNT(*) AS total,
              SUM(CASE WHEN COALESCE(u.read, 0) = 0 THEN 1 ELSE 0 END) AS unread
       FROM items i
       LEFT JOIN user_item_state u ON u.item_id = i.id
       WHERE COALESCE(u.hidden, 0) = 0
       GROUP BY i.primary_category`
    )
    .all() as Array<{ primary_category: string; total: number; unread: number | null }>;

  for (const r of itemAgg) {
    if (!counts[r.primary_category]) {
      counts[r.primary_category] = { total: 0, unread: 0, sourceCount: 0 };
    }
    counts[r.primary_category].total = r.total;
    counts[r.primary_category].unread = r.unread ?? 0;
  }

  const srcAgg = db
    .prepare('SELECT category, COUNT(*) AS cnt FROM sources GROUP BY category')
    .all() as Array<{ category: string; cnt: number }>;
  for (const r of srcAgg) {
    if (!counts[r.category]) {
      counts[r.category] = { total: 0, unread: 0, sourceCount: 0 };
    }
    counts[r.category].sourceCount = r.cnt;
  }

  return { categories: counts, list };
}

export function getItemById(db: DatabaseSync, id: string): IntelItem | null {
  const r = db
    .prepare(
      `SELECT i.*, COALESCE(u.read, 0) AS read, COALESCE(u.saved, 0) AS saved,
              COALESCE(u.hidden, 0) AS hidden, u.rating, COALESCE(u.note, '') AS note, u.read_at
       FROM items i
       LEFT JOIN user_item_state u ON u.item_id = i.id
       WHERE i.id = ?`
    )
    .get(id) as Record<string, unknown> | undefined;
  return r ? rowToItem(r) : null;
}

export function updateItemState(
  db: DatabaseSync,
  itemId: string,
  patch: Partial<{ read: boolean; saved: boolean; hidden: boolean; rating: number | null; note: string }>
): IntelItem | null {
  const existing = getItemById(db, itemId);
  if (!existing) return null;
  const now = new Date().toISOString();
  const nextRead = patch.read ?? existing.read;
  const nextSaved = patch.saved ?? existing.saved;
  const nextHidden = patch.hidden ?? existing.hidden;
  const nextRating = patch.rating !== undefined ? patch.rating : existing.rating;
  const nextNote = patch.note !== undefined ? patch.note : existing.note;
  const nextReadAt = nextRead && !existing.read ? now : nextRead ? existing.readAt : null;

  db.prepare(
    `INSERT INTO user_item_state (item_id, read, saved, hidden, rating, note, read_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET
       read = excluded.read,
       saved = excluded.saved,
       hidden = excluded.hidden,
       rating = excluded.rating,
       note = excluded.note,
       read_at = excluded.read_at,
       updated_at = excluded.updated_at`
  ).run(itemId, nextRead ? 1 : 0, nextSaved ? 1 : 0, nextHidden ? 1 : 0, nextRating, nextNote, nextReadAt, now);

  return getItemById(db, itemId);
}

export function saveEmbedding(db: DatabaseSync, itemId: string, embedding: number[], model: string): void {
  db.prepare(
    `INSERT INTO item_embeddings (item_id, embedding, model) VALUES (?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET embedding = excluded.embedding, model = excluded.model`
  ).run(itemId, JSON.stringify(embedding), model);
}

export function loadEmbeddingsMap(db: DatabaseSync): Map<string, number[]> {
  const rows = db.prepare('SELECT item_id, embedding FROM item_embeddings').all() as Array<{
    item_id: string;
    embedding: string;
  }>;
  const map = new Map<string, number[]>();
  for (const r of rows) {
    try {
      map.set(r.item_id, JSON.parse(r.embedding));
    } catch {
      // ignore malformed
    }
  }
  return map;
}

export function insertJob(db: DatabaseSync, job: JobRecord): void {
  db.prepare(
    `INSERT INTO jobs (id, type, source_id, source_name, status, attempts, items_fetched, items_new, items_deduped, duration_ms, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    job.id,
    job.type,
    job.sourceId,
    job.sourceName,
    job.status,
    job.attempts,
    job.itemsFetched,
    job.itemsNew,
    job.itemsDeduped,
    job.durationMs,
    job.error,
    job.createdAt
  );
}

export function listJobs(db: DatabaseSync, limit = 50): JobRecord[] {
  const rows = db.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?').all(limit) as Array<
    Record<string, unknown>
  >;
  return rows.map((r) => ({
    id: String(r.id),
    type: String(r.type) as JobRecord['type'],
    sourceId: r.source_id ? String(r.source_id) : null,
    sourceName: r.source_name ? String(r.source_name) : null,
    status: String(r.status) as JobRecord['status'],
    attempts: Number(r.attempts),
    itemsFetched: Number(r.items_fetched),
    itemsNew: Number(r.items_new),
    itemsDeduped: Number(r.items_deduped),
    durationMs: Number(r.duration_ms),
    error: r.error ? String(r.error) : null,
    createdAt: String(r.created_at),
  }));
}

export function insertDigest(db: DatabaseSync, digest: DailyDigest): void {
  db.prepare(
    `INSERT OR REPLACE INTO digests (id, period_start, period_end, generated_at, content) VALUES (?, ?, ?, ?, ?)`
  ).run(digest.id, digest.periodStart, digest.periodEnd, digest.generatedAt, JSON.stringify(digest));
}

export function listDigests(db: DatabaseSync, limit = 14): DailyDigest[] {
  const rows = db.prepare('SELECT content FROM digests ORDER BY generated_at DESC LIMIT ?').all(limit) as Array<{
    content: string;
  }>;
  return rows.map((r) => JSON.parse(r.content) as DailyDigest);
}

export function getSetting<T>(db: DatabaseSync, key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function setSetting(db: DatabaseSync, key: string, value: unknown): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, JSON.stringify(value));
}

export function recordLlmUsage(db: DatabaseSync, model: string, tokens: number, costUsd: number): void {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const month = now.toISOString().slice(0, 7);
  db.prepare(
    `INSERT INTO llm_usage (day, month, model, tokens, cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(day, month, model, tokens, costUsd, now.toISOString());
}

export function getLlmUsageSummary(db: DatabaseSync): {
  callsToday: number;
  tokensMonth: number;
  costMonthUsd: number;
} {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const month = now.toISOString().slice(0, 7);
  const todayRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM llm_usage WHERE day = ?')
    .get(day) as { cnt: number };
  const monthRow = db
    .prepare('SELECT COALESCE(SUM(tokens), 0) AS tokens, COALESCE(SUM(cost_usd), 0) AS cost FROM llm_usage WHERE month = ?')
    .get(month) as { tokens: number; cost: number };
  return {
    callsToday: todayRow.cnt,
    tokensMonth: monthRow.tokens,
    costMonthUsd: Math.round(monthRow.cost * 10000) / 10000,
  };
}

export function getInterestProfile(db: DatabaseSync): InterestProfile {
  return getSetting(db, 'interest_profile', DEFAULT_INTEREST_PROFILE);
}

export function getRankingWeights(db: DatabaseSync): RankingWeights {
  return getSetting(db, 'ranking_weights', DEFAULT_RANKING_WEIGHTS);
}

export function getAppSettings(db: DatabaseSync): AppSettings {
  const merged = {
    twoStageFunnelEnabled: true,
    digestBilingual: false,
    digestMaxTotal: 24,
    digestMaxPerCategory: 5,
    autoFetchFullText: false,
    mcpEnabled: true,
    ...DEFAULT_APP_SETTINGS,
    ...getSetting<Partial<AppSettings>>(db, 'app_settings', {}),
  };
  const rawConc = Number(merged.syncConcurrency);
  merged.syncConcurrency = Number.isFinite(rawConc) ? Math.max(1, Math.min(20, Math.round(rawConc))) : 6;
  const rawMaxTotal = Number(merged.digestMaxTotal);
  merged.digestMaxTotal = Number.isFinite(rawMaxTotal) ? Math.max(6, Math.min(60, Math.round(rawMaxTotal))) : 24;
  const rawMaxCat = Number(merged.digestMaxPerCategory);
  merged.digestMaxPerCategory = Number.isFinite(rawMaxCat) ? Math.max(1, Math.min(15, Math.round(rawMaxCat))) : 5;
  return merged;
}

export function getEditorialProfiles(db: DatabaseSync): EditorialProfile[] {
  const stored = getSetting<EditorialProfile[] | null>(db, 'editorial_profiles', null);
  if (!Array.isArray(stored) || stored.length === 0) {
    return DEFAULT_EDITORIAL_PROFILES.map((p) => ({ ...p }));
  }
  return stored.map((p, idx) => sanitizeEditorialProfile(p, idx));
}

export function saveEditorialProfiles(db: DatabaseSync, profiles: EditorialProfile[]): EditorialProfile[] {
  const cleaned = profiles.map((p, idx) => sanitizeEditorialProfile(p, idx));
  const finalList = cleaned.length > 0 ? cleaned : DEFAULT_EDITORIAL_PROFILES.map((p) => ({ ...p }));
  setSetting(db, 'editorial_profiles', finalList);
  return finalList;
}

export function resetEditorialProfiles(db: DatabaseSync): EditorialProfile[] {
  const defaults = DEFAULT_EDITORIAL_PROFILES.map((p) => ({ ...p }));
  setSetting(db, 'editorial_profiles', defaults);
  return defaults;
}

export interface StoredLlmConfig {
  provider: LlmProviderId;
  baseUrl: string;
  model: string;
  fastModel: string;
  temperature: number;
  embeddingMode: EmbeddingMode;
  embeddingModel: string;
  encryptedApiKey: string;
}

export function getStoredLlmConfig(db: DatabaseSync): StoredLlmConfig {
  const envProvider = (process.env.LLM_PROVIDER?.trim() as LlmProviderId) || undefined;
  const hasGeminiEnv =
    Boolean(process.env.GEMINI_API_KEY?.trim()) && process.env.GEMINI_API_KEY?.trim() !== 'MY_GEMINI_API_KEY';

  const fallbackProvider: LlmProviderId = envProvider || (hasGeminiEnv ? 'gemini' : 'deepseek');
  const preset = LLM_PROVIDER_PRESETS[fallbackProvider] || LLM_PROVIDER_PRESETS.deepseek;

  const saved = getSetting<Partial<StoredLlmConfig> | null>(db, 'llm_config', null);
  if (!saved) {
    return {
      provider: fallbackProvider,
      baseUrl: process.env.LLM_BASE_URL?.trim() || preset.defaultBaseUrl,
      model: process.env.LLM_MODEL?.trim() || preset.defaultModel,
      fastModel: process.env.LLM_MODEL?.trim() || preset.defaultFastModel,
      temperature: 0.2,
      embeddingMode: hasGeminiEnv ? 'gemini' : 'local',
      embeddingModel: hasGeminiEnv ? 'gemini-embedding-2' : preset.defaultEmbeddingModel,
      encryptedApiKey: '',
    };
  }

  return {
    provider: saved.provider || fallbackProvider,
    baseUrl: saved.baseUrl ?? preset.defaultBaseUrl,
    model: saved.model ?? preset.defaultModel,
    fastModel: saved.fastModel ?? saved.model ?? preset.defaultFastModel,
    temperature: typeof saved.temperature === 'number' ? saved.temperature : 0.2,
    embeddingMode: saved.embeddingMode || 'local',
    embeddingModel: saved.embeddingModel || '',
    encryptedApiKey: saved.encryptedApiKey || '',
  };
}

export function getDecryptedLlmApiKey(db: DatabaseSync): { apiKey: string; source: 'ui_vault' | 'env' | 'none' } {
  const cfg = getStoredLlmConfig(db);
  const decrypted = cfg.encryptedApiKey ? decryptSecret(cfg.encryptedApiKey) : '';
  if (decrypted) {
    return { apiKey: decrypted, source: 'ui_vault' };
  }
  if (cfg.provider === 'gemini') {
    const gem = process.env.GEMINI_API_KEY?.trim();
    if (gem && gem !== 'MY_GEMINI_API_KEY') return { apiKey: gem, source: 'env' };
  }
  const envKey = process.env.LLM_API_KEY?.trim();
  if (envKey) return { apiKey: envKey, source: 'env' };
  return { apiKey: '', source: 'none' };
}

export function getPublicLlmConfig(db: DatabaseSync): LlmConfigPublic {
  const cfg = getStoredLlmConfig(db);
  const keyInfo = getDecryptedLlmApiKey(db);
  return {
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    fastModel: cfg.fastModel,
    temperature: cfg.temperature,
    embeddingMode: cfg.embeddingMode,
    embeddingModel: cfg.embeddingModel,
    hasApiKey: Boolean(keyInfo.apiKey),
    maskedApiKey: keyInfo.source === 'ui_vault' ? maskSecret(keyInfo.apiKey) : '',
    envFallbackAvailable: keyInfo.source === 'env',
  };
}

export function saveLlmConfig(
  db: DatabaseSync,
  patch: Partial<{
    provider: LlmProviderId;
    baseUrl: string;
    model: string;
    fastModel: string;
    temperature: number;
    embeddingMode: EmbeddingMode;
    embeddingModel: string;
    apiKey: string;
    clearApiKey: boolean;
  }>
): LlmConfigPublic {
  const current = getStoredLlmConfig(db);
  let encryptedApiKey = current.encryptedApiKey;
  if (patch.clearApiKey) {
    encryptedApiKey = '';
  } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
    encryptedApiKey = encryptSecret(patch.apiKey.trim());
  }

  const next: StoredLlmConfig = {
    provider: patch.provider ?? current.provider,
    baseUrl: patch.baseUrl !== undefined ? patch.baseUrl.trim() : current.baseUrl,
    model: patch.model !== undefined ? patch.model.trim() : current.model,
    fastModel: patch.fastModel !== undefined ? patch.fastModel.trim() : current.fastModel,
    temperature: typeof patch.temperature === 'number' ? patch.temperature : current.temperature,
    embeddingMode: patch.embeddingMode ?? current.embeddingMode,
    embeddingModel: patch.embeddingModel !== undefined ? patch.embeddingModel.trim() : current.embeddingModel,
    encryptedApiKey,
  };
  setSetting(db, 'llm_config', next);
  return getPublicLlmConfig(db);
}

export interface StoredConnectorSecrets {
  youtubeApiKey: string;
  xBearerToken: string;
  feedlyToken: string;
  telegramBotToken: string;
  emailUser: string;
  emailPassword: string;
  githubToken: string;
}

export function getConnectorSecrets(db: DatabaseSync): StoredConnectorSecrets {
  const raw = getSetting<Partial<Record<keyof StoredConnectorSecrets, string>>>(db, 'connector_secrets', {});
  return {
    youtubeApiKey: decryptSecret(raw.youtubeApiKey || '') || process.env.YOUTUBE_API_KEY?.trim() || '',
    xBearerToken: decryptSecret(raw.xBearerToken || '') || process.env.X_BEARER_TOKEN?.trim() || '',
    feedlyToken: decryptSecret(raw.feedlyToken || '') || process.env.FEEDLY_ACCESS_TOKEN?.trim() || '',
    telegramBotToken: decryptSecret(raw.telegramBotToken || '') || process.env.TELEGRAM_BOT_TOKEN?.trim() || '',
    emailUser: raw.emailUser || process.env.IMAP_USER?.trim() || '',
    emailPassword: decryptSecret(raw.emailPassword || '') || process.env.IMAP_PASSWORD?.trim() || '',
    githubToken: decryptSecret(raw.githubToken || '') || process.env.GITHUB_TOKEN?.trim() || '',
  };
}

export function getConnectorCredentialsStatus(db: DatabaseSync): ConnectorCredentialsStatus {
  const s = getConnectorSecrets(db);
  return {
    hasYoutubeApiKey: Boolean(s.youtubeApiKey),
    hasXBearerToken: Boolean(s.xBearerToken),
    hasFeedlyToken: Boolean(s.feedlyToken),
    hasTelegramBotToken: Boolean(s.telegramBotToken),
    emailUser: s.emailUser,
    hasEmailPassword: Boolean(s.emailPassword),
    hasGithubToken: Boolean(s.githubToken),
  };
}

export function saveConnectorSecrets(
  db: DatabaseSync,
  patch: Partial<StoredConnectorSecrets>
): ConnectorCredentialsStatus {
  const raw = getSetting<Partial<Record<keyof StoredConnectorSecrets, string>>>(db, 'connector_secrets', {});
  const next = { ...raw };
  if (typeof patch.youtubeApiKey === 'string') {
    next.youtubeApiKey = patch.youtubeApiKey.trim() ? encryptSecret(patch.youtubeApiKey.trim()) : '';
  }
  if (typeof patch.xBearerToken === 'string') {
    next.xBearerToken = patch.xBearerToken.trim() ? encryptSecret(patch.xBearerToken.trim()) : '';
  }
  if (typeof patch.feedlyToken === 'string') {
    next.feedlyToken = patch.feedlyToken.trim() ? encryptSecret(patch.feedlyToken.trim()) : '';
  }
  if (typeof patch.telegramBotToken === 'string') {
    next.telegramBotToken = patch.telegramBotToken.trim() ? encryptSecret(patch.telegramBotToken.trim()) : '';
  }
  if (typeof patch.emailUser === 'string') {
    next.emailUser = patch.emailUser.trim();
  }
  if (typeof patch.emailPassword === 'string') {
    next.emailPassword = patch.emailPassword.trim() ? encryptSecret(patch.emailPassword.trim()) : '';
  }
  if (typeof patch.githubToken === 'string') {
    next.githubToken = patch.githubToken.trim() ? encryptSecret(patch.githubToken.trim()) : '';
  }
  setSetting(db, 'connector_secrets', next);
  return getConnectorCredentialsStatus(db);
}

interface StoredNotificationConfig {
  enabled: boolean;
  webhookUrl: string;
  telegramChatId: string;
  encryptedTelegramBotToken: string;
  quietHoursStart: string;
  quietHoursEnd: string;
  maxAlertsPerDay: number;
}

export function getNotificationConfig(db: DatabaseSync): NotificationConfig & { telegramBotToken: string } {
  const saved = getSetting<Partial<StoredNotificationConfig>>(db, 'notification_config', {});
  const botToken =
    decryptSecret(saved.encryptedTelegramBotToken || '') || process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
  return {
    enabled: Boolean(saved.enabled),
    webhookUrl: saved.webhookUrl || '',
    telegramChatId: saved.telegramChatId || process.env.TELEGRAM_CHAT_ID?.trim() || '',
    hasTelegramBotToken: Boolean(botToken),
    telegramBotToken: botToken,
    quietHoursStart: saved.quietHoursStart || '23:00',
    quietHoursEnd: saved.quietHoursEnd || '07:30',
    maxAlertsPerDay: typeof saved.maxAlertsPerDay === 'number' ? saved.maxAlertsPerDay : 5,
  };
}

export function getPublicNotificationConfig(db: DatabaseSync): NotificationConfig {
  const { telegramBotToken: _omit, ...pub } = getNotificationConfig(db);
  return pub;
}

export function saveNotificationConfig(
  db: DatabaseSync,
  patch: Partial<{
    enabled: boolean;
    webhookUrl: string;
    telegramChatId: string;
    telegramBotToken: string;
    quietHoursStart: string;
    quietHoursEnd: string;
    maxAlertsPerDay: number;
  }>
): NotificationConfig {
  const saved = getSetting<Partial<StoredNotificationConfig>>(db, 'notification_config', {});
  const next: StoredNotificationConfig = {
    enabled: patch.enabled ?? Boolean(saved.enabled),
    webhookUrl: patch.webhookUrl !== undefined ? patch.webhookUrl.trim() : saved.webhookUrl || '',
    telegramChatId:
      patch.telegramChatId !== undefined ? patch.telegramChatId.trim() : saved.telegramChatId || '',
    encryptedTelegramBotToken:
      typeof patch.telegramBotToken === 'string'
        ? patch.telegramBotToken.trim()
          ? encryptSecret(patch.telegramBotToken.trim())
          : ''
        : saved.encryptedTelegramBotToken || '',
    quietHoursStart: patch.quietHoursStart ?? saved.quietHoursStart ?? '23:00',
    quietHoursEnd: patch.quietHoursEnd ?? saved.quietHoursEnd ?? '07:30',
    maxAlertsPerDay:
      typeof patch.maxAlertsPerDay === 'number' ? patch.maxAlertsPerDay : saved.maxAlertsPerDay ?? 5,
  };
  setSetting(db, 'notification_config', next);
  return getPublicNotificationConfig(db);
}

export interface StoredProxyConfig {
  enabled: boolean;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username: string;
  encryptedPassword: string;
  applyToSources: boolean;
  applyToLlm: boolean;
  bypassHosts: string;
}

export function getStoredProxyConfig(db: DatabaseSync): StoredProxyConfig {
  const saved = getSetting<Partial<StoredProxyConfig> | null>(db, 'proxy_config', null);
  if (saved) {
    const protocol: ProxyProtocol =
      saved.protocol === 'https' || saved.protocol === 'socks5' || saved.protocol === 'socks4'
        ? saved.protocol
        : 'http';
    const host = String(saved.host || '').trim();
    const port = Number(saved.port) || 7890;
    return {
      enabled: Boolean(saved.enabled),
      protocol,
      host,
      port: Math.max(1, Math.min(65535, port)),
      username: String(saved.username || '').trim(),
      encryptedPassword: String(saved.encryptedPassword || ''),
      applyToSources: saved.applyToSources !== false,
      applyToLlm: Boolean(saved.applyToLlm),
      bypassHosts:
        typeof saved.bypassHosts === 'string' ? saved.bypassHosts : 'localhost,127.0.0.1,.local',
    };
  }

  // Check standard env proxy fallback if nothing saved in DB yet
  const envProxy =
    process.env.HTTPS_PROXY?.trim() ||
    process.env.https_proxy?.trim() ||
    process.env.HTTP_PROXY?.trim() ||
    process.env.http_proxy?.trim() ||
    process.env.ALL_PROXY?.trim() ||
    process.env.all_proxy?.trim() ||
    '';

  if (envProxy) {
    const parsed = parseProxyUrl(envProxy);
    if (parsed.ok) {
      return {
        enabled: true,
        protocol: parsed.value.protocol,
        host: parsed.value.host,
        port: parsed.value.port,
        username: parsed.value.username,
        encryptedPassword: parsed.value.password ? encryptSecret(parsed.value.password) : '',
        applyToSources: true,
        applyToLlm: false,
        bypassHosts: process.env.NO_PROXY?.trim() || 'localhost,127.0.0.1,.local',
      };
    }
  }

  return {
    enabled: false,
    protocol: 'http',
    host: '127.0.0.1',
    port: 7890,
    username: '',
    encryptedPassword: '',
    applyToSources: true,
    applyToLlm: false,
    bypassHosts: 'localhost,127.0.0.1,.local',
  };
}

export function getDecryptedProxyCredentials(db: DatabaseSync): {
  config: StoredProxyConfig;
  password: string;
} {
  const config = getStoredProxyConfig(db);
  const password = config.encryptedPassword ? decryptSecret(config.encryptedPassword) : '';
  return { config, password };
}

export function getPublicProxyConfig(db: DatabaseSync): ProxyConfigPublic {
  const cfg = getStoredProxyConfig(db);
  return {
    enabled: cfg.enabled,
    protocol: cfg.protocol,
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    hasPassword: Boolean(cfg.encryptedPassword),
    displayUrl: formatProxyDisplayUrl(cfg.protocol, cfg.host, cfg.port),
    applyToSources: cfg.applyToSources,
    applyToLlm: cfg.applyToLlm,
    bypassHosts: cfg.bypassHosts,
  };
}

export function saveProxyConfig(
  db: DatabaseSync,
  patch: Partial<{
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
  }>
): ProxyConfigPublic {
  const current = getStoredProxyConfig(db);
  let protocol = patch.protocol ?? current.protocol;
  let host = patch.host !== undefined ? patch.host.trim() : current.host;
  let port = patch.port !== undefined ? Number(patch.port) : current.port;
  let username = patch.username !== undefined ? patch.username.trim() : current.username;
  let encryptedPassword = current.encryptedPassword;

  if (typeof patch.url === 'string' && patch.url.trim()) {
    const parsed = parseProxyUrl(patch.url);
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }
    protocol = parsed.value.protocol;
    host = parsed.value.host;
    port = parsed.value.port;
    if (parsed.value.username && patch.username === undefined) {
      username = parsed.value.username;
    }
    if (parsed.value.password && patch.password === undefined) {
      encryptedPassword = encryptSecret(parsed.value.password);
    }
  }

  if (patch.clearPassword) {
    encryptedPassword = '';
  } else if (typeof patch.password === 'string' && patch.password.trim()) {
    encryptedPassword = encryptSecret(patch.password.trim());
  }

  const nextEnabled = patch.enabled ?? current.enabled;
  if (nextEnabled) {
    if (!host) {
      throw new Error('启用代理时请填写代理服务器主机地址（例如 127.0.0.1）');
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('代理端口必须为 1–65535 之间的整数');
    }
  }

  const next: StoredProxyConfig = {
    enabled: nextEnabled,
    protocol,
    host,
    port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 7890,
    username,
    encryptedPassword,
    applyToSources: patch.applyToSources ?? current.applyToSources,
    applyToLlm: patch.applyToLlm ?? current.applyToLlm,
    bypassHosts: patch.bypassHosts !== undefined ? patch.bypassHosts.trim() : current.bypassHosts,
  };

  setSetting(db, 'proxy_config', next);
  return getPublicProxyConfig(db);
}

interface StoredMcpConfig {
  enabled: boolean;
  encryptedToken: string;
}

export function getStoredMcpToken(db: DatabaseSync): string {
  const saved = getSetting<Partial<StoredMcpConfig>>(db, 'mcp_config', {});
  return decryptSecret(saved.encryptedToken || '') || process.env.BEACON_MCP_TOKEN?.trim() || '';
}

export function getPublicMcpConfig(db: DatabaseSync): McpConfigPublic {
  const saved = getSetting<Partial<StoredMcpConfig>>(db, 'mcp_config', {});
  const settings = getAppSettings(db);
  const enabled = typeof saved.enabled === 'boolean' ? saved.enabled : settings.mcpEnabled !== false;
  const token = getStoredMcpToken(db);
  return {
    enabled,
    hasToken: Boolean(token),
    maskedToken: token ? maskSecret(token) : '',
    endpointPath: '/api/mcp',
    toolsCount: 6,
  };
}

export function saveMcpConfig(
  db: DatabaseSync,
  patch: Partial<{
    enabled: boolean;
    rotateToken: boolean;
    clearToken: boolean;
    customToken: string;
  }>
): { config: McpConfigPublic; plainToken?: string } {
  const saved = getSetting<Partial<StoredMcpConfig>>(db, 'mcp_config', {});
  const settings = getAppSettings(db);
  const nextEnabled =
    typeof patch.enabled === 'boolean'
      ? patch.enabled
      : typeof saved.enabled === 'boolean'
        ? saved.enabled
        : settings.mcpEnabled !== false;
  let encryptedToken = saved.encryptedToken || '';
  let plainToken: string | undefined;

  if (patch.clearToken) {
    encryptedToken = '';
  } else if (patch.rotateToken) {
    plainToken = `bd_mcp_${crypto.randomBytes(24).toString('hex')}`;
    encryptedToken = encryptSecret(plainToken);
  } else if (typeof patch.customToken === 'string' && patch.customToken.trim()) {
    plainToken = patch.customToken.trim();
    encryptedToken = encryptSecret(plainToken);
  }

  setSetting(db, 'mcp_config', { enabled: nextEnabled, encryptedToken });
  if (typeof patch.enabled === 'boolean') {
    setSetting(db, 'app_settings', { ...settings, mcpEnabled: nextEnabled });
  }
  return { config: getPublicMcpConfig(db), plainToken };
}



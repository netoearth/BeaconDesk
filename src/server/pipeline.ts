import crypto from 'node:crypto';
import { findDuplicateMatch, mergeDuplicateSourceRef } from '../core/dedup';
import { rerankWithDiversity, scoreIntelItem } from '../core/ranking';
import type { DailyDigest, DigestItemRef, IntelItem, IntelSource, JobRecord } from '../core/types';
import {
  detectLanguage,
  estimateReadingTimeMinutes,
  validateExternalFetchUrl,
} from '../core/urlAndSanitize';
import { enrichItemContent, generateEmbedding, synthesizeDigestSummary } from './ai';
import { fetchFromConnector, previewConnectorFetch } from './connectors';
import { formatNetworkError } from './proxy';
import {
  batchUpdateItemScores,
  getAppSettings,
  getDb,
  getInterestProfile,
  getItemById,
  getRankingWeights,
  getSourceById,
  insertDigest,
  insertItem,
  insertJob,
  listDedupCandidates,
  listItemMetadata,
  listSources,
  saveEmbedding,
  type DedupCandidateRow,
} from './db';

export interface SyncReport {
  sourceId: string;
  sourceName: string;
  status: 'success' | 'failed' | 'cancelled';
  itemsFetched: number;
  itemsNew: number;
  itemsDeduped: number;
  durationMs: number;
  error: string | null;
  note?: string;
}

function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err instanceof Error && (err.name === 'AbortError' || err.message.includes('已被中断'))) {
    return true;
  }
  return false;
}

export async function syncSingleSource(
  sourceId: string,
  options?: {
    signal?: AbortSignal;
    sharedItemsPool?: DedupCandidateRow[];
  }
): Promise<SyncReport> {
  const db = getDb();
  const source = getSourceById(db, sourceId);
  if (!source) {
    throw new Error('找不到指定的信息源');
  }

  const startedAt = Date.now();
  const jobId = `job-${crypto.randomUUID().slice(0, 8)}`;

  if (options?.signal?.aborted) {
    return {
      sourceId: source.id,
      sourceName: source.name,
      status: 'cancelled',
      itemsFetched: 0,
      itemsNew: 0,
      itemsDeduped: 0,
      durationMs: 0,
      error: '同步已中断',
    };
  }

  try {
    const result = await fetchFromConnector(source, { signal: options?.signal });
    const existingItems = options?.sharedItemsPool ?? listDedupCandidates(db);
    const profile = getInterestProfile(db);
    const weights = getRankingWeights(db);
    const readTopicSet = new Set(
      existingItems.filter((i) => i.read).flatMap((i) => i.topics.map((t) => t.toLowerCase()))
    );

    let itemsNew = 0;
    let itemsDeduped = 0;

    // Sort newest first so latest intel is processed immediately
    const sortedEntries = [...result.entries].sort(
      (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)
    );

    for (const entry of sortedEntries) {
      if (options?.signal?.aborted) {
        return {
          sourceId: source.id,
          sourceName: source.name,
          status: 'cancelled',
          itemsFetched: sortedEntries.length,
          itemsNew,
          itemsDeduped,
          durationMs: Date.now() - startedAt,
          error: '同步已中断',
        };
      }

      const fetchedAt = new Date().toISOString();
      const candidate = {
        sourceId: source.id,
        sourceName: source.name,
        sourceType: source.type,
        externalId: entry.externalId,
        url: entry.url,
        title: entry.title,
        cleanContent: entry.cleanContent,
        fetchedAt,
      };
      const dup = findDuplicateMatch(candidate, existingItems);

      if (dup.matched) {
        itemsDeduped++;
        if (dup.reason !== 'external_id') {
          const primary = existingItems.find((i) => i.id === dup.primaryItemId);
          if (primary) {
            const merged = mergeDuplicateSourceRef(primary.duplicateSources, candidate);
            primary.duplicateSources = merged;
            db.prepare('UPDATE items SET duplicate_sources = ? WHERE id = ?').run(
              JSON.stringify(merged),
              primary.id
            );
          }
        }
        continue;
      }

      const enriched = await enrichItemContent(
        {
          title: entry.title,
          cleanContent: entry.cleanContent,
          sourceName: source.name,
          sourceCategory: source.category,
        },
        profile,
        { signal: options?.signal }
      );

      if (options?.signal?.aborted) {
        return {
          sourceId: source.id,
          sourceName: source.name,
          status: 'cancelled',
          itemsFetched: sortedEntries.length,
          itemsNew,
          itemsDeduped,
          durationMs: Date.now() - startedAt,
          error: '同步已中断',
        };
      }

      // Re-check against shared pool after async enrichment in case a concurrent worker inserted it
      const postDup = findDuplicateMatch(candidate, existingItems);
      if (postDup.matched) {
        itemsDeduped++;
        continue;
      }

      const id = `item-${crypto.randomUUID().slice(0, 8)}`;
      const clusterId = `cluster-${crypto.randomUUID().slice(0, 8)}`;
      const newItem: IntelItem = {
        id,
        sourceId: source.id,
        sourceName: source.name,
        sourceType: source.type,
        externalId: entry.externalId,
        url: entry.url,
        canonicalUrl: dup.canonicalUrl,
        title: entry.title,
        author: entry.author || source.name,
        publishedAt: entry.publishedAt,
        fetchedAt,
        language: detectLanguage(`${entry.title} ${entry.cleanContent}`),
        contentType: entry.contentType,
        rawContent: entry.rawContent,
        cleanContent: entry.cleanContent,
        summary: enriched.summary,
        keyPoints: enriched.keyPoints,
        categories: enriched.categories,
        primaryCategory: enriched.primaryCategory,
        topics: enriched.topics,
        entities: enriched.entities,
        whyRecommended: enriched.whyRecommended,
        readingTimeMin: enriched.readingTimeMin || estimateReadingTimeMinutes(entry.cleanContent),
        contentHash: dup.contentHash,
        simhash: dup.simhash,
        clusterId,
        qualityScore: source.qualityRating,
        computedScore: 0.75,
        aiScore: enriched.aiScore,
        aiScoreReason: enriched.aiScoreReason,
        aiEnriched: enriched.usedAi,
        status: 'ready',
        duplicateSources: [],
        read: false,
        saved: false,
        hidden: false,
        rating: null,
        note: '',
        readAt: null,
      };

      newItem.computedScore = scoreIntelItem(newItem, profile, weights, { readTopicSet });
      insertItem(db, newItem);
      existingItems.unshift({
        id: newItem.id,
        sourceId: newItem.sourceId,
        externalId: newItem.externalId,
        canonicalUrl: newItem.canonicalUrl,
        title: newItem.title,
        contentHash: newItem.contentHash,
        simhash: newItem.simhash,
        clusterId: newItem.clusterId,
        duplicateSources: newItem.duplicateSources,
        read: false,
        topics: newItem.topics,
      });

      const emb = await generateEmbedding(`${newItem.title} ${newItem.summary} ${newItem.topics.join(' ')}`);
      saveEmbedding(db, newItem.id, emb.vector, emb.model);
      itemsNew++;
    }

    const durationMs = Date.now() - startedAt;
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE sources SET last_sync_at = ?, last_error = NULL, consecutive_failures = 0, cursor = ? WHERE id = ?`
    ).run(nowIso, result.nextCursor, source.id);

    const job: JobRecord = {
      id: jobId,
      type: 'sync',
      sourceId: source.id,
      sourceName: source.name,
      status: 'success',
      attempts: 1,
      itemsFetched: result.entries.length,
      itemsNew,
      itemsDeduped,
      durationMs,
      error: null,
      createdAt: nowIso,
    };
    insertJob(db, job);

    return {
      sourceId: source.id,
      sourceName: source.name,
      status: 'success',
      itemsFetched: result.entries.length,
      itemsNew,
      itemsDeduped,
      durationMs,
      error: null,
      note: result.note,
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    if (options?.signal?.aborted || isAbortError(err)) {
      return {
        sourceId: source.id,
        sourceName: source.name,
        status: 'cancelled',
        itemsFetched: 0,
        itemsNew: 0,
        itemsDeduped: 0,
        durationMs,
        error: '同步已中断',
      };
    }

    const errorMsg = formatNetworkError(err);
    const nowIso = new Date().toISOString();
    const nextFailures = source.consecutiveFailures + 1;
    const autoPaused = nextFailures >= 10;

    db.prepare(
      `UPDATE sources SET last_sync_at = ?, last_error = ?, consecutive_failures = ?, enabled = ? WHERE id = ?`
    ).run(nowIso, errorMsg, nextFailures, autoPaused ? 0 : source.enabled ? 1 : 0, source.id);

    const job: JobRecord = {
      id: jobId,
      type: 'sync',
      sourceId: source.id,
      sourceName: source.name,
      status: nextFailures >= 3 ? 'dead' : 'failed',
      attempts: nextFailures,
      itemsFetched: 0,
      itemsNew: 0,
      itemsDeduped: 0,
      durationMs,
      error: errorMsg,
      createdAt: nowIso,
    };
    insertJob(db, job);

    return {
      sourceId: source.id,
      sourceName: source.name,
      status: 'failed',
      itemsFetched: 0,
      itemsNew: 0,
      itemsDeduped: 0,
      durationMs,
      error: errorMsg,
    };
  }
}

export async function syncAllEnabledSources(options?: {
  concurrency?: number;
  signal?: AbortSignal;
  onSourceStart?: (source: IntelSource) => void;
  onSourceComplete?: (report: SyncReport, source: IntelSource) => void;
}): Promise<SyncReport[]> {
  const db = getDb();
  const settings = getAppSettings(db);
  const sources = listSources(db).filter((s) => s.enabled);
  if (sources.length === 0) return [];

  // Prioritize healthy, high-priority, least-recently-synced sources first
  sources.sort((a, b) => {
    const aFailing = a.consecutiveFailures > 0 ? 1 : 0;
    const bFailing = b.consecutiveFailures > 0 ? 1 : 0;
    if (aFailing !== bFailing) return aFailing - bFailing;
    if (b.priority !== a.priority) return b.priority - a.priority;
    const aSync = a.lastSyncAt ? Date.parse(a.lastSyncAt) : 0;
    const bSync = b.lastSyncAt ? Date.parse(b.lastSyncAt) : 0;
    return aSync - bSync;
  });

  const concurrency = Math.max(
    1,
    Math.min(20, Math.round(options?.concurrency ?? settings.syncConcurrency ?? 6), sources.length)
  );
  const sharedItemsPool = listDedupCandidates(db);
  const reports: SyncReport[] = [];
  let cursor = 0;

  const runWorker = async () => {
    while (!options?.signal?.aborted) {
      const idx = cursor++;
      if (idx >= sources.length) break;
      const src = sources[idx];
      options?.onSourceStart?.(src);
      const rep = await syncSingleSource(src.id, {
        signal: options?.signal,
        sharedItemsPool,
      });
      reports.push(rep);
      options?.onSourceComplete?.(rep, src);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  return reports;
}

export function recomputeAllItemScores(): void {
  const db = getDb();
  const items = listItemMetadata(db);
  const profile = getInterestProfile(db);
  const weights = getRankingWeights(db);
  const readTopicSet = new Set(
    items.filter((i) => i.read).flatMap((i) => i.topics.map((t) => t.toLowerCase()))
  );

  const updates = items.map((item) => ({
    id: item.id,
    score: scoreIntelItem(item, profile, weights, { readTopicSet }),
  }));
  batchUpdateItemScores(db, updates);
}

export async function generateDailyDigest(): Promise<DailyDigest> {
  const db = getDb();
  const startedAt = Date.now();
  const settings = getAppSettings(db);
  const items = listItemMetadata(db).filter((i) => !i.hidden);
  const reranked = rerankWithDiversity(items, settings.maxPerSourcePerDay, settings.maxPerCluster);

  const toRef = (it: IntelItem): DigestItemRef => ({
    itemId: it.id,
    title: it.title,
    url: it.url,
    sourceName: it.sourceName,
    sourceType: it.sourceType,
    primaryCategory: it.primaryCategory,
    summary: it.summary,
    keyPoints: it.keyPoints,
    whyRecommended: it.whyRecommended,
    score: it.computedScore,
    readingTimeMin: it.readingTimeMin,
  });

  const unreadOrRecent = reranked.filter((i) => !i.read);
  const pool = unreadOrRecent.length >= 5 ? unreadOrRecent : reranked;
  const mustReadItems = pool.slice(0, 5);
  const profile = getInterestProfile(db);
  const synth = await synthesizeDigestSummary(mustReadItems, pool.slice(0, 72), profile);

  const mustRead = mustReadItems.map((it) => {
    const ref = toRef(it);
    if (synth.mustReadReasons[it.id]) {
      ref.whyRecommended = synth.mustReadReasons[it.id];
    }
    return ref;
  });

  const quickBrowse: Record<string, DigestItemRef[]> = {};
  const categorySpotlight: Record<string, DigestItemRef> = {};

  for (const it of reranked) {
    if (!quickBrowse[it.primaryCategory]) quickBrowse[it.primaryCategory] = [];
    if (quickBrowse[it.primaryCategory].length < 4) {
      quickBrowse[it.primaryCategory].push(toRef(it));
    }
    if (!categorySpotlight[it.primaryCategory]) {
      categorySpotlight[it.primaryCategory] = toRef(it);
    }
  }

  const now = new Date();
  const periodStart = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const totalDeduped = items.reduce((acc, it) => acc + it.duplicateSources.length, 0);

  const digest: DailyDigest = {
    id: `digest-${now.toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 4)}`,
    periodStart,
    periodEnd: now.toISOString(),
    generatedAt: now.toISOString(),
    headline: synth.headline,
    overview: synth.overview,
    usedAi: synth.usedAi,
    modelUsed: synth.modelUsed,
    keyTrends: synth.keyTrends,
    actionItems: synth.actionItems,
    editorNote: synth.editorNote,
    categoryHighlights: synth.categoryHighlights,
    mustRead,
    quickBrowse,
    readLater: items.filter((i) => i.saved).slice(0, 10).map(toRef),
    categorySpotlight,
    totalProcessed: items.length,
    totalDeduped,
  };

  insertDigest(db, digest);
  insertJob(db, {
    id: `job-${crypto.randomUUID().slice(0, 8)}`,
    type: 'digest',
    sourceId: null,
    sourceName: '每日简报生成器',
    status: 'success',
    attempts: 1,
    itemsFetched: items.length,
    itemsNew: mustRead.length,
    itemsDeduped: totalDeduped,
    durationMs: Date.now() - startedAt,
    error: null,
    createdAt: now.toISOString(),
  });

  return digest;
}

export async function batchEnrichItems(
  limit = 24,
  options?: { concurrency?: number; includeRead?: boolean; forceAll?: boolean; allowFallback?: boolean }
): Promise<{
  processed: number;
  succeeded: number;
  failed: number;
  lastError: string | null;
}> {
  const db = getDb();
  const profile = getInterestProfile(db);
  const targetCap = Math.min(100, Math.max(1, Math.round(limit)));
  const candidates = listItemMetadata(db)
    .filter((i) => !i.hidden && (options?.includeRead ? true : !i.read))
    .sort((a, b) => {
      if (!options?.forceAll) {
        const aEnr = a.aiEnriched ? 1 : 0;
        const bEnr = b.aiEnriched ? 1 : 0;
        if (aEnr !== bEnr) return aEnr - bEnr;
      }
      if (Math.abs(b.computedScore - a.computedScore) > 0.02) {
        return b.computedScore - a.computedScore;
      }
      return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
    })
    .slice(0, targetCap);

  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let lastError: string | null = null;
  let authAborted = false;
  let cursor = 0;

  const workerCount = Math.min(
    Math.max(1, Math.min(6, Math.round(options?.concurrency ?? 4))),
    Math.max(1, candidates.length)
  );

  const updStmt = db.prepare(
    `UPDATE items SET summary = ?, key_points = ?, categories = ?, primary_category = ?,
     topics = ?, entities = ?, why_recommended = ?, reading_time_min = ?,
     ai_score = ?, ai_score_reason = ?, ai_enriched = ? WHERE id = ?`
  );

  const runWorker = async () => {
    while (!authAborted) {
      const idx = cursor++;
      if (idx >= candidates.length) break;
      const meta = candidates[idx];
      const fullItem = getItemById(db, meta.id) ?? meta;
      processed++;
      try {
        const enriched = await enrichItemContent(
          {
            title: fullItem.title,
            cleanContent: fullItem.cleanContent || fullItem.rawContent || fullItem.summary || fullItem.title,
            sourceName: fullItem.sourceName,
            sourceCategory: fullItem.primaryCategory,
            existingTopics: fullItem.topics,
          },
          profile,
          { strict: !options?.allowFallback }
        );
        updStmt.run(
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
          fullItem.id
        );

        const emb = await generateEmbedding(
          `${fullItem.title} ${enriched.summary} ${enriched.topics.join(' ')}`
        );
        saveEmbedding(db, fullItem.id, emb.vector, emb.model);
        succeeded++;
      } catch (err) {
        failed++;
        lastError = err instanceof Error ? err.message : String(err);
        if (lastError.includes('API Key') || lastError.includes('HTTP 401')) {
          authAborted = true;
          break;
        }
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  if (succeeded > 0) {
    recomputeAllItemScores();
  }
  return { processed, succeeded, failed, lastError };
}

export async function validateSourcesBatch(options?: {
  sourceIds?: string[];
  probeNetwork?: boolean;
  limit?: number;
}): Promise<{
  checked: number;
  valid: number;
  invalid: number;
  invalidIds: string[];
}> {
  const db = getDb();
  const allSources = listSources(db);
  const maxCheck = Math.min(200, Math.max(1, options?.limit ?? 80));
  const targets =
    options?.sourceIds && options.sourceIds.length > 0
      ? allSources.filter((s) => options.sourceIds!.includes(s.id)).slice(0, maxCheck)
      : allSources.slice(0, maxCheck);

  const probeNetwork = options?.probeNetwork !== false;
  const invalidIds: string[] = [];
  let valid = 0;

  const checkOne = async (s: IntelSource) => {
    // 1. Validate local config / URL syntax + SSRF rules
    if (s.type === 'rss' || s.type === 'news_site') {
      const url = String(s.config?.url || '').trim();
      const check = validateExternalFetchUrl(url);
      if (!check.ok) {
        db.prepare('UPDATE sources SET last_error = ?, consecutive_failures = MAX(consecutive_failures, 3) WHERE id = ?').run(
          check.reason,
          s.id
        );
        invalidIds.push(s.id);
        return;
      }
    }

    if (!probeNetwork) {
      valid++;
      return;
    }

    const preview = await previewConnectorFetch(s.type, s.config);
    if (preview.ok && preview.entriesCount > 0) {
      db.prepare('UPDATE sources SET last_error = NULL, consecutive_failures = 0 WHERE id = ?').run(s.id);
      valid++;
    } else {
      const errMsg = preview.error || '未解析到任何有效条目（可能已失效或格式不支持）';
      db.prepare('UPDATE sources SET last_error = ?, consecutive_failures = consecutive_failures + 1 WHERE id = ?').run(
        errMsg.slice(0, 240),
        s.id
      );
      invalidIds.push(s.id);
    }
  };

  // Bounded concurrency pool of 8
  const concurrency = 8;
  for (let i = 0; i < targets.length; i += concurrency) {
    await Promise.all(targets.slice(i, i + concurrency).map((s) => checkOne(s)));
  }

  return {
    checked: targets.length,
    valid,
    invalid: invalidIds.length,
    invalidIds,
  };
}


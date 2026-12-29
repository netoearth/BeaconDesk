import crypto from 'node:crypto';
import { findDuplicateMatch, mergeDuplicateSourceRef } from '../core/dedup';
import { applyDigestQuotas, matchItemToProfile } from '../core/profiles';
import { rerankWithDiversity, scoreIntelItem } from '../core/ranking';
import { searchIntelItems } from '../core/search';
import type {
  DailyDigest,
  DigestItemRef,
  HistoryContextRef,
  IntelItem,
  IntelSource,
  ItemHistoryContext,
  JobRecord,
  TwoStageFunnelResult,
} from '../core/types';
import {
  detectLanguage,
  estimateReadingTimeMinutes,
  validateExternalFetchUrl,
} from '../core/urlAndSanitize';
import { enrichItemContent, generateEmbedding, screenItemsStage1, synthesizeDigestSummary } from './ai';
import {
  extractHnItemIdFromText,
  fetchArticleFullText,
  fetchFromConnector,
  fetchHnTopComments,
  previewConnectorFetch,
} from './connectors';
import { formatNetworkError } from './proxy';
import {
  batchUpdateItemScores,
  getAppSettings,
  getDb,
  getEditorialProfiles,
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
  loadEmbeddingsMap,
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
    const editorialProfiles = getEditorialProfiles(db);
    const appSettings = getAppSettings(db);
    const weights = getRankingWeights(db);
    const readTopicSet = new Set(
      existingItems.filter((i) => i.read).flatMap((i) => i.topics.map((t) => t.toLowerCase()))
    );

    let itemsNew = 0;
    let itemsDeduped = 0;
    let autoFullTextCount = 0;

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
      let cleanContent = entry.cleanContent;
      let fulltextFetched = false;
      if (
        appSettings.autoFetchFullText &&
        autoFullTextCount < 3 &&
        cleanContent.length < 240 &&
        entry.url &&
        /^https?:\/\//i.test(entry.url)
      ) {
        try {
          const ft = await fetchArticleFullText(entry.url, options?.signal);
          if (ft.text.length > cleanContent.length) {
            cleanContent = ft.text;
            fulltextFetched = true;
            autoFullTextCount++;
          }
        } catch {
          // Non-fatal: keep RSS snippet
        }
      }

      const candidate = {
        sourceId: source.id,
        sourceName: source.name,
        sourceType: source.type,
        externalId: entry.externalId,
        url: entry.url,
        title: entry.title,
        cleanContent,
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

      const matchedProfile = matchItemToProfile(
        {
          primaryCategory: source.category,
          sourceType: source.type,
          title: entry.title,
          summary: cleanContent.slice(0, 240),
          topics: [],
        },
        editorialProfiles
      );

      const enriched = await enrichItemContent(
        {
          title: entry.title,
          cleanContent,
          sourceName: source.name,
          sourceCategory: source.category,
          profile: matchedProfile,
          communityComments: entry.communityComments,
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
        language: detectLanguage(`${entry.title} ${cleanContent}`),
        contentType: entry.contentType,
        rawContent: entry.rawContent,
        cleanContent,
        summary: enriched.summary,
        keyPoints: enriched.keyPoints,
        categories: enriched.categories,
        primaryCategory: enriched.primaryCategory,
        topics: enriched.topics,
        entities: enriched.entities,
        whyRecommended: enriched.whyRecommended,
        readingTimeMin: enriched.readingTimeMin || estimateReadingTimeMinutes(cleanContent),
        contentHash: dup.contentHash,
        simhash: dup.simhash,
        clusterId,
        qualityScore: source.qualityRating,
        computedScore: 0.75,
        aiScore: enriched.aiScore,
        aiScoreReason: enriched.aiScoreReason,
        aiEnriched: enriched.usedAi,
        profileId: matchedProfile.id,
        stage1Passed: true,
        communityComments: entry.communityComments,
        fulltextFetched,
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

export function findHistoricalContextForItem(
  item: IntelItem,
  limit = 3
): HistoryContextRef[] {
  const db = getDb();
  const candidates = listItemMetadata(db, 300).filter(
    (other) => !other.hidden && other.id !== item.id && other.clusterId !== item.clusterId
  );
  if (candidates.length === 0) return [];
  const embMap = loadEmbeddingsMap(db);
  const query = `${item.title} ${item.topics.slice(0, 4).join(' ')} ${item.primaryCategory}`.trim();
  const matches = searchIntelItems(candidates, query, { mode: 'hybrid', embeddingsMap: embMap })
    .filter((m) => m.combinedScore >= 0.22)
    .slice(0, limit);

  return matches.map((m) => ({
    itemId: m.item.id,
    title: m.item.title,
    publishedAt: m.item.publishedAt,
    sourceName: m.item.sourceName,
    summary: m.item.summary,
  }));
}

export async function enrichItemFullTextAndComments(itemId: string): Promise<IntelItem> {
  const db = getDb();
  const item = getItemById(db, itemId);
  if (!item) {
    throw new Error('找不到指定的情报条目');
  }

  const fetched = await fetchArticleFullText(item.url);
  const readingTimeMin = estimateReadingTimeMinutes(fetched.text);

  let comments = item.communityComments ?? [];
  if (comments.length === 0) {
    const hnId = extractHnItemIdFromText(item.url, item.rawContent);
    if (hnId) {
      comments = await fetchHnTopComments(hnId, undefined, 3);
    }
  }

  db.prepare(
    `UPDATE items SET clean_content = ?, reading_time_min = ?, fulltext_fetched = 1, community_comments = ? WHERE id = ?`
  ).run(fetched.text, readingTimeMin, JSON.stringify(comments), item.id);

  return getItemById(db, item.id) ?? { ...item, cleanContent: fetched.text, readingTimeMin, fulltextFetched: true, communityComments: comments };
}

export async function runTwoStageFunnel(options?: {
  screenLimit?: number;
  enrichLimit?: number;
  concurrency?: number;
  allowFallback?: boolean;
  forceRescreen?: boolean;
}): Promise<TwoStageFunnelResult> {
  const db = getDb();
  const startedAt = Date.now();
  const profiles = getEditorialProfiles(db);
  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const interestProfile = getInterestProfile(db);

  const screenCap = Math.min(120, Math.max(5, Math.round(options?.screenLimit ?? 40)));
  const enrichCap = Math.min(40, Math.max(1, Math.round(options?.enrichLimit ?? 12)));

  // Stage 1: Pick unread, non-hidden items (prioritize unscreened items first)
  const allUnread = listItemMetadata(db)
    .filter((i) => !i.hidden && !i.read)
    .sort((a, b) => {
      if (!options?.forceRescreen) {
        const aScreened = typeof a.stage1Score === 'number' ? 1 : 0;
        const bScreened = typeof b.stage1Score === 'number' ? 1 : 0;
        if (aScreened !== bScreened) return aScreened - bScreened;
      }
      return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
    })
    .slice(0, screenCap);

  const stage1 = await screenItemsStage1(allUnread, profiles, interestProfile, {
    allowFallback: options?.allowFallback !== false,
  });

  const updStage1 = db.prepare(
    `UPDATE items SET profile_id = ?, stage1_score = ?, stage1_reason = ?, stage1_passed = ?, ai_score = COALESCE(ai_score, ?) WHERE id = ?`
  );
  const profileBreakdown: Record<string, { screened: number; passed: number }> = {};
  let passedCount = 0;
  let filteredOutCount = 0;

  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const r of stage1.results) {
      updStage1.run(
        r.profileId,
        r.score,
        r.reason,
        r.passed ? 1 : 0,
        Math.round((r.score / 10) * 100) / 100,
        r.itemId
      );
      if (!profileBreakdown[r.profileName]) {
        profileBreakdown[r.profileName] = { screened: 0, passed: 0 };
      }
      profileBreakdown[r.profileName].screened++;
      if (r.passed) {
        passedCount++;
        profileBreakdown[r.profileName].passed++;
      } else {
        filteredOutCount++;
      }
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  // Stage 2: Deep profile-guided enrichment + history context only on top passed items
  const stage2Candidates = listItemMetadata(db)
    .filter((i) => !i.hidden && !i.read && i.stage1Passed !== false && !i.aiEnriched)
    .sort((a, b) => {
      const aS1 = typeof a.stage1Score === 'number' ? a.stage1Score : a.computedScore * 10;
      const bS1 = typeof b.stage1Score === 'number' ? b.stage1Score : b.computedScore * 10;
      if (Math.abs(bS1 - aS1) > 0.05) return bS1 - aS1;
      return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
    })
    .slice(0, enrichCap);

  let enrichedCount = 0;
  let failedCount = 0;
  let lastError: string | null = null;
  let cursor = 0;
  const workers = Math.min(Math.max(1, Math.min(6, Math.round(options?.concurrency ?? 4))), Math.max(1, stage2Candidates.length));

  const updStage2 = db.prepare(
    `UPDATE items SET summary = ?, key_points = ?, categories = ?, primary_category = ?,
     topics = ?, entities = ?, why_recommended = ?, reading_time_min = ?,
     ai_score = ?, ai_score_reason = ?, ai_enriched = ?, profile_id = ?, history_context = ? WHERE id = ?`
  );

  const runWorker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= stage2Candidates.length) break;
      const meta = stage2Candidates[idx];
      const fullItem = getItemById(db, meta.id) ?? meta;
      const matchedProfile =
        (fullItem.profileId && profileMap.get(fullItem.profileId)) ||
        matchItemToProfile(fullItem, profiles);
      const historicalItems = findHistoricalContextForItem(fullItem, 3);

      try {
        const enriched = await enrichItemContent(
          {
            title: fullItem.title,
            cleanContent: fullItem.cleanContent || fullItem.rawContent || fullItem.summary || fullItem.title,
            sourceName: fullItem.sourceName,
            sourceCategory: fullItem.primaryCategory,
            existingTopics: fullItem.topics,
            profile: matchedProfile,
            historicalItems,
            communityComments: fullItem.communityComments,
          },
          interestProfile,
          { strict: options?.allowFallback === false }
        );

        const historyContextObj: ItemHistoryContext | null =
          enriched.historyContextSummary && historicalItems.length > 0
            ? {
                summary: enriched.historyContextSummary,
                relatedItems: historicalItems,
                updatedAt: new Date().toISOString(),
              }
            : null;

        updStage2.run(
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
          1,
          matchedProfile.id,
          historyContextObj ? JSON.stringify(historyContextObj) : '',
          fullItem.id
        );

        const emb = await generateEmbedding(
          `${fullItem.title} ${enriched.summary} ${enriched.topics.join(' ')}`
        );
        saveEmbedding(db, fullItem.id, emb.vector, emb.model);
        enrichedCount++;
      } catch (err) {
        failedCount++;
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
  };

  await Promise.all(Array.from({ length: workers }, () => runWorker()));

  if (stage1.results.length > 0 || enrichedCount > 0) {
    recomputeAllItemScores();
  }

  insertJob(db, {
    id: `job-${crypto.randomUUID().slice(0, 8)}`,
    type: 'enrich',
    sourceId: null,
    sourceName: '两阶段 AI 漏斗 (初筛→精炼)',
    status: failedCount > 0 && enrichedCount === 0 ? 'failed' : 'success',
    attempts: 1,
    itemsFetched: stage1.results.length,
    itemsNew: enrichedCount,
    itemsDeduped: filteredOutCount,
    durationMs: Date.now() - startedAt,
    error: lastError,
    createdAt: new Date().toISOString(),
  });

  return {
    screened: stage1.results.length,
    passed: passedCount,
    filteredOut: filteredOutCount,
    enriched: enrichedCount,
    failed: failedCount,
    usedAi: stage1.usedAi,
    modelUsed: stage1.modelUsed,
    profileBreakdown,
    lastError,
  };
}

export async function generateDailyDigest(options?: { bilingual?: boolean }): Promise<DailyDigest> {
  const db = getDb();
  const startedAt = Date.now();
  const settings = getAppSettings(db);
  const profiles = getEditorialProfiles(db);
  const bilingual = options?.bilingual ?? Boolean(settings.digestBilingual);
  const items = listItemMetadata(db).filter((i) => !i.hidden);
  const passedItems = items.filter((i) => i.stage1Passed !== false);
  const eligible = passedItems.length >= 5 ? passedItems : items;
  const reranked = rerankWithDiversity(eligible, settings.maxPerSourcePerDay, settings.maxPerCluster);

  const toRef = (it: IntelItem): DigestItemRef => ({
    itemId: it.id,
    title: it.title,
    url: it.url,
    sourceName: it.sourceName,
    sourceType: it.sourceType,
    primaryCategory: it.primaryCategory,
    profileId: it.profileId,
    summary: it.summary,
    keyPoints: it.keyPoints,
    whyRecommended: it.whyRecommended,
    score: it.computedScore,
    readingTimeMin: it.readingTimeMin,
  });

  const unreadOrRecent = reranked.filter((i) => !i.read);
  const rawPool = unreadOrRecent.length >= 5 ? unreadOrRecent : reranked;
  const quotaResult = applyDigestQuotas(rawPool, profiles, {
    maxTotal: settings.digestMaxTotal ?? 24,
    maxPerCategory: settings.digestMaxPerCategory ?? 5,
  });
  const pool = quotaResult.selected.length >= 5 ? quotaResult.selected : rawPool;
  const mustReadItems = pool.slice(0, 5);
  const profile = getInterestProfile(db);
  const synth = await synthesizeDigestSummary(mustReadItems, pool.slice(0, 60), profile, { bilingual });

  const mustRead = mustReadItems.map((it) => {
    const ref = toRef(it);
    if (synth.mustReadReasons[it.id]) {
      ref.whyRecommended = synth.mustReadReasons[it.id];
    }
    return ref;
  });

  const quickBrowse: Record<string, DigestItemRef[]> = {};
  const categorySpotlight: Record<string, DigestItemRef> = {};

  for (const it of pool) {
    if (!quickBrowse[it.primaryCategory]) quickBrowse[it.primaryCategory] = [];
    if (quickBrowse[it.primaryCategory].length < Math.max(3, settings.digestMaxPerCategory ?? 5)) {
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
    headlineEn: synth.headlineEn,
    overview: synth.overview,
    overviewEn: synth.overviewEn,
    languageMode: synth.languageMode,
    usedAi: synth.usedAi,
    modelUsed: synth.modelUsed,
    keyTrends: synth.keyTrends,
    actionItems: synth.actionItems,
    actionItemsEn: synth.actionItemsEn,
    editorNote: synth.editorNote,
    editorNoteEn: synth.editorNoteEn,
    categoryHighlights: synth.categoryHighlights,
    appliedQuotas: quotaResult.appliedQuotas,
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
    sourceName: bilingual ? '每日双语简报生成器' : '每日简报生成器',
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


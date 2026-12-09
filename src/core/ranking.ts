import type { IntelItem, InterestProfile, RankingWeights } from './types';

export const DEFAULT_RANKING_WEIGHTS: RankingWeights = {
  recency: 0.25,
  topicMatch: 0.25,
  sourceQuality: 0.15,
  novelty: 0.15,
  engagementPred: 0.10,
  userAffinity: 0.10,
  duplication: 0.10,
  clickbait: 0.05,
};

const CLICKBAIT_PATTERNS = [
  /震惊/,
  /必看/,
  /万万没想到/,
  /彻夜难眠/,
  /刚刚！/,
  /突发！！/,
  /you won'?t believe/i,
  /shocking/i,
  /10x faster overnight/i,
];

export function computeRecencyScore(publishedAtIso: string, nowMs = Date.now()): number {
  const ts = Date.parse(publishedAtIso);
  if (Number.isNaN(ts)) return 0.4;
  const ageHours = Math.max(0, (nowMs - ts) / (1000 * 60 * 60));
  // Half-life around 24h, exponential decay
  return Math.exp(-ageHours / 30);
}

export function computeTopicMatchScore(
  item: Pick<IntelItem, 'topics' | 'primaryCategory' | 'title'>,
  profile: InterestProfile
): number {
  const keys = new Set<string>([
    ...item.topics,
    item.primaryCategory,
    ...(profile.trackedTopics ?? []).filter((t) =>
      `${item.title} ${item.topics.join(' ')}`.toLowerCase().includes(t.toLowerCase())
    ),
  ]);

  // Negative topic penalty
  for (const neg of profile.negativeTopics ?? []) {
    const lowerNeg = neg.toLowerCase();
    if (
      item.title.toLowerCase().includes(lowerNeg) ||
      item.topics.some((t) => t.toLowerCase().includes(lowerNeg))
    ) {
      return 0.05;
    }
  }

  let best = 0.35;
  let sum = 0;
  let hits = 0;
  for (const [topicKey, weight] of Object.entries(profile.topicWeights)) {
    const normalizedKey = topicKey.toLowerCase();
    for (const k of keys) {
      const lowerK = k.toLowerCase();
      if (normalizedKey.includes(lowerK) || lowerK.includes(normalizedKey.split('/').pop() || normalizedKey)) {
        best = Math.max(best, weight);
        sum += weight;
        hits++;
      }
    }
  }
  if (hits === 0) return 0.35;
  return Math.min(1, 0.6 * best + 0.4 * (sum / hits));
}

export function detectClickbaitScore(title: string): number {
  if (!title) return 0;
  let hits = 0;
  for (const pat of CLICKBAIT_PATTERNS) {
    if (pat.test(title)) hits++;
  }
  const exclamations = (title.match(/[!！?？]{2,}/g) ?? []).length;
  return Math.min(1, hits * 0.45 + exclamations * 0.3);
}

export function computeContentSignalScore(
  item: Pick<IntelItem, 'qualityScore' | 'aiScore' | 'aiEnriched'> &
    Partial<Pick<IntelItem, 'readingTimeMin' | 'keyPoints' | 'entities' | 'duplicateSources'>>
): number {
  const baseSource = Math.max(0, Math.min(1, item.qualityScore || 0.7));
  if (typeof item.aiScore === 'number' && Number.isFinite(item.aiScore)) {
    const clampedAi = Math.max(0.05, Math.min(1, item.aiScore));
    return 0.52 * baseSource + 0.48 * clampedAi;
  }

  let depthBonus = 0;
  if (typeof item.readingTimeMin === 'number' && item.readingTimeMin >= 4) {
    depthBonus += 0.04;
  }
  if (Array.isArray(item.keyPoints) && item.keyPoints.length >= 3) {
    depthBonus += 0.03;
  }
  if (Array.isArray(item.duplicateSources) && item.duplicateSources.length > 0) {
    depthBonus += Math.min(0.06, item.duplicateSources.length * 0.02);
  }
  return Math.max(0, Math.min(1, baseSource + depthBonus));
}

export function scoreIntelItem(
  item: Pick<
    IntelItem,
    | 'publishedAt'
    | 'topics'
    | 'primaryCategory'
    | 'title'
    | 'sourceName'
    | 'qualityScore'
    | 'duplicateSources'
    | 'rating'
  > &
    Partial<Pick<IntelItem, 'aiScore' | 'aiEnriched' | 'readingTimeMin' | 'keyPoints' | 'entities'>>,
  profile: InterestProfile,
  weights: RankingWeights = DEFAULT_RANKING_WEIGHTS,
  options?: { readTopicSet?: Set<string>; clusterSeenCount?: number; nowMs?: number }
): number {
  const recency = computeRecencyScore(item.publishedAt, options?.nowMs);
  const topicMatch = computeTopicMatchScore(item, profile);
  const sourceQuality = computeContentSignalScore(item);

  // Novelty decreases if the user already read many items on the exact same topics
  const readTopics = options?.readTopicSet;
  let novelty = 0.85;
  if (readTopics && item.topics.length > 0) {
    const overlap = item.topics.filter((t) => readTopics.has(t.toLowerCase())).length;
    novelty = Math.max(0.25, 1 - (overlap / item.topics.length) * 0.55);
  }

  const userAffinity = profile.sourceWeights[item.sourceName] ?? 0.6;
  const aiBoost =
    typeof item.aiScore === 'number' && Number.isFinite(item.aiScore)
      ? Math.max(0.1, Math.min(0.95, item.aiScore))
      : 0.6;
  const engagementPred = item.rating === 1 ? 0.95 : item.rating === -1 ? 0.15 : aiBoost;
  const duplication = Math.min(1, (options?.clusterSeenCount ?? 0) * 0.4 + item.duplicateSources.length * 0.1);
  const clickbait = detectClickbaitScore(item.title);

  const raw =
    weights.recency * recency +
    weights.topicMatch * topicMatch +
    weights.sourceQuality * sourceQuality +
    weights.novelty * novelty +
    weights.engagementPred * engagementPred +
    weights.userAffinity * userAffinity -
    weights.duplication * duplication -
    weights.clickbait * clickbait;

  return Math.round(Math.max(0.01, Math.min(0.99, raw)) * 100) / 100;
}

/**
 * Applies diversity-aware MMR reranking per PRD §8.3:
 * - Max N items per source (default 5) in primary feed boost window
 * - Max 2 items per clusterId
 */
export function rerankWithDiversity(
  items: IntelItem[],
  maxPerSource = 5,
  maxPerCluster = 2
): IntelItem[] {
  const sorted = [...items].sort((a, b) => b.computedScore - a.computedScore);
  const sourceCounts = new Map<string, number>();
  const clusterCounts = new Map<string, number>();
  const primary: IntelItem[] = [];
  const deferred: IntelItem[] = [];

  for (const item of sorted) {
    const sCount = sourceCounts.get(item.sourceId) ?? 0;
    const cCount = clusterCounts.get(item.clusterId) ?? 0;
    if (sCount < maxPerSource && cCount < maxPerCluster) {
      primary.push(item);
      sourceCounts.set(item.sourceId, sCount + 1);
      clusterCounts.set(item.clusterId, cCount + 1);
    } else {
      deferred.push(item);
    }
  }

  return [...primary, ...deferred];
}

export type FeedbackSignal = 'useful' | 'not_useful' | 'not_interested' | 'saved' | 'read';

export function applyFeedbackToProfile(
  profile: InterestProfile,
  item: Pick<IntelItem, 'topics' | 'primaryCategory' | 'sourceName'>,
  signal: FeedbackSignal
): InterestProfile {
  const next: InterestProfile = {
    topicWeights: { ...profile.topicWeights },
    sourceWeights: { ...profile.sourceWeights },
    negativeTopics: [...profile.negativeTopics],
    trackedTopics: [...profile.trackedTopics],
  };

  const deltaMap: Record<FeedbackSignal, number> = {
    useful: 0.08,
    saved: 0.06,
    read: 0.02,
    not_useful: -0.08,
    not_interested: -0.15,
  };
  const delta = deltaMap[signal];

  const currentSource = next.sourceWeights[item.sourceName] ?? 0.6;
  next.sourceWeights[item.sourceName] = Math.round(
    Math.max(0.1, Math.min(1.0, currentSource + delta)) * 100
  ) / 100;

  for (const topic of item.topics.slice(0, 4)) {
    const key = `${item.primaryCategory.split('/')[0]}/${topic}`;
    const existingKey =
      Object.keys(next.topicWeights).find((k) => k.toLowerCase().endsWith('/' + topic.toLowerCase())) || key;
    const current = next.topicWeights[existingKey] ?? 0.5;
    next.topicWeights[existingKey] = Math.round(
      Math.max(0.05, Math.min(1.0, current + delta)) * 100
    ) / 100;

    if (signal === 'not_interested' && next.topicWeights[existingKey] <= 0.15) {
      if (!next.negativeTopics.includes(topic)) {
        next.negativeTopics.push(topic);
      }
    }
  }

  return next;
}

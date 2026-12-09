export type SourceType =
  | 'rss'
  | 'news_site'
  | 'youtube'
  | 'email'
  | 'feedly'
  | 'x'
  | 'telegram';

export type ContentType = 'article' | 'video' | 'tweet' | 'message' | 'email';

export type CategoryName =
  | 'IT/编程'
  | 'AI/大模型'
  | '财经/投资'
  | '网络安全'
  | '产品/设计'
  | '科技产业'
  | '国际/政策'
  | '其他';

export type LlmProviderId =
  | 'gemini'
  | 'deepseek'
  | 'qwen'
  | 'kimi'
  | 'zhipu'
  | 'siliconflow'
  | 'openai'
  | 'ollama'
  | 'custom';

export type EmbeddingMode = 'local' | 'gemini' | 'openai_compatible';

export interface LlmConfigPublic {
  provider: LlmProviderId;
  baseUrl: string;
  model: string;
  fastModel: string;
  temperature: number;
  embeddingMode: EmbeddingMode;
  embeddingModel: string;
  hasApiKey: boolean;
  maskedApiKey: string;
  envFallbackAvailable: boolean;
}

export interface NotificationConfig {
  enabled: boolean;
  webhookUrl: string;
  telegramChatId: string;
  hasTelegramBotToken: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  maxAlertsPerDay: number;
}

export interface ConnectorCredentialsStatus {
  hasYoutubeApiKey: boolean;
  hasXBearerToken: boolean;
  hasFeedlyToken: boolean;
  hasTelegramBotToken: boolean;
  emailUser: string;
  hasEmailPassword: boolean;
}

export type ProxyProtocol = 'http' | 'https' | 'socks5' | 'socks4';

export interface ProxyConfigPublic {
  enabled: boolean;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  displayUrl: string;
  applyToSources: boolean;
  applyToLlm: boolean;
  bypassHosts: string;
}

export interface CategoryScore {
  name: string;
  confidence: number;
}

export interface DuplicateSourceRef {
  sourceId: string;
  sourceName: string;
  sourceType: SourceType;
  url: string;
  title: string;
  fetchedAt: string;
}

export interface IntelItem {
  id: string;
  sourceId: string;
  sourceName: string;
  sourceType: SourceType;
  externalId: string;
  url: string;
  canonicalUrl: string;
  title: string;
  author: string;
  publishedAt: string;
  fetchedAt: string;
  language: string;
  contentType: ContentType;
  rawContent: string;
  cleanContent: string;
  summary: string;
  keyPoints: string[];
  categories: CategoryScore[];
  primaryCategory: string;
  topics: string[];
  entities: string[];
  whyRecommended: string;
  readingTimeMin: number;
  contentHash: string;
  simhash: string;
  clusterId: string;
  qualityScore: number;
  computedScore: number;
  aiScore?: number;
  aiScoreReason?: string;
  aiEnriched?: boolean;
  status: 'new' | 'processing' | 'ready' | 'failed';
  duplicateSources: DuplicateSourceRef[];
  // User state
  read: boolean;
  saved: boolean;
  hidden: boolean;
  rating: number | null; // 1 = useful, -1 = not useful, -2 = not interested
  note: string;
  readAt: string | null;
}

export interface IntelSource {
  id: string;
  type: SourceType;
  name: string;
  category: string;
  config: Record<string, unknown>;
  enabled: boolean;
  schedule: string;
  priority: number; // 1 (lowest) - 5 (highest)
  qualityRating: number; // 0 - 1
  cursor: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  createdAt: string;
  itemCount?: number;
  unreadCount?: number;
}

export interface RankingWeights {
  recency: number;
  topicMatch: number;
  sourceQuality: number;
  novelty: number;
  engagementPred: number;
  userAffinity: number;
  duplication: number;
  clickbait: number;
}

export interface InterestProfile {
  topicWeights: Record<string, number>;
  sourceWeights: Record<string, number>;
  negativeTopics: string[];
  trackedTopics: string[];
}

export interface AppSettings {
  digestTime: string; // e.g. "08:00"
  monthlyBudgetUsd: number;
  maxPerSourcePerDay: number;
  maxPerCluster: number;
  unreadSemantics: 'local' | 'source';
  llmModelSummary: string;
  llmModelClassify: string;
  onboardingCompleted: boolean;
  passwordEnabled: boolean;
  autoSyncEnabled: boolean;
  syncConcurrency: number;
}

export interface DigestItemRef {
  itemId: string;
  title: string;
  url: string;
  sourceName: string;
  sourceType: SourceType;
  primaryCategory: string;
  summary: string;
  keyPoints: string[];
  whyRecommended: string;
  score: number;
  readingTimeMin: number;
}

export interface DigestTrendCluster {
  theme: string;
  summary: string;
  itemIds: string[];
}

export interface DailyDigest {
  id: string;
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  headline: string;
  overview: string;
  usedAi?: boolean;
  modelUsed?: string;
  keyTrends?: DigestTrendCluster[];
  actionItems?: string[];
  editorNote?: string;
  categoryHighlights?: Record<string, string>;
  mustRead: DigestItemRef[];
  quickBrowse: Record<string, DigestItemRef[]>;
  readLater: DigestItemRef[];
  categorySpotlight: Record<string, DigestItemRef>;
  totalProcessed: number;
  totalDeduped: number;
}

export type DateBucketFilter = 'all' | 'today' | 'yesterday' | 'week' | 'older' | (string & {});

export interface DateDayCount {
  date: string;
  total: number;
  unread: number;
}

export interface DateBucketSummary {
  all: number;
  today: number;
  yesterday: number;
  week: number;
  older: number;
  todayKey: string;
  yesterdayKey: string;
  days: DateDayCount[];
}

export interface CategoryStats {
  total: number;
  unread: number;
  sourceCount: number;
}

export interface AutoOrganizeResult {
  usedAi: boolean;
  modelUsed: string;
  sourcesUpdated: number;
  itemsUpdated: number;
  newCategoriesCreated: string[];
  newTopicsAdded: string[];
  batchesProcessed?: number;
  summary: string;
}

export interface JobRecord {
  id: string;
  type: 'sync' | 'enrich' | 'digest' | 'cleanup';
  sourceId: string | null;
  sourceName: string | null;
  status: 'pending' | 'running' | 'success' | 'failed' | 'dead';
  attempts: number;
  itemsFetched: number;
  itemsNew: number;
  itemsDeduped: number;
  durationMs: number;
  error: string | null;
  createdAt: string;
}

export interface UsageStats {
  totalItems: number;
  unreadCount: number;
  savedCount: number;
  mustReadCount: number;
  dedupedClusters: number;
  activeSources: number;
  failingSources: number;
  llmCallsToday: number;
  llmTokensMonth: number;
  llmCostMonthUsd: number;
  monthlyBudgetUsd: number;
  categoryCounts: Record<string, number>;
}

export type SyncRunStatus = 'idle' | 'running' | 'completed' | 'cancelled' | 'error';

export interface SyncProgressEvent {
  sourceId: string;
  sourceName: string;
  status: 'success' | 'failed' | 'cancelled';
  itemsFetched: number;
  itemsNew: number;
  itemsDeduped: number;
  durationMs: number;
  error: string | null;
}

export interface SyncProgressSnapshot {
  runId: string;
  status: SyncRunStatus;
  startedAt: string | null;
  finishedAt: string | null;
  concurrency: number;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  itemsFetched: number;
  itemsNew: number;
  itemsDeduped: number;
  activeSources: Array<{ id: string; name: string }>;
  recentEvents: SyncProgressEvent[];
  elapsedMs: number;
  proxyActive: boolean;
}

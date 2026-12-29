import type { DailyDigest, EditorialProfile, IntelItem, SourceType } from './types';

export const DEFAULT_EDITORIAL_PROFILES: EditorialProfile[] = [
  {
    id: 'tech-news',
    name: '突发科技与 AI 动态',
    description: '追踪重大模型发布、行业并购、安全漏洞与高热度社区新闻，重点提炼事件影响与社区争议。',
    enabled: true,
    matchCategories: ['AI/大模型', '科技产业', '网络安全', '国际/政策'],
    matchKeywords: [
      'release',
      'launch',
      'announces',
      'cve',
      'vulnerability',
      'outage',
      'acquires',
      '发布',
      '开源',
      '漏洞',
      '融资',
      '并购',
      '法案',
    ],
    matchSourceTypes: ['news_site', 'x', 'telegram', 'reddit'],
    minScoreThreshold: 6.0,
    digestQuota: 5,
    scoringRubric:
      '9-10分：颠覆性模型/基础软件发布、重大安全漏洞或行业格局变化；7-8分：有明确数据或一手实测的重点动态；5-6分：常规产品更新或二手转述；0-4分：标题党、纯公关软文或重复水文。',
    enrichmentGuidance:
      '聚焦「发生了什么」「为什么重要（行业/工程影响）」「社区核心争议或质疑点」，避免复述营销口号。',
    outputSections: ['事件脉络', '核心影响', '社区反响'],
    isBuiltIn: true,
  },
  {
    id: 'tech-blog',
    name: '工程深度博客与开源演进',
    description: '面向长文技术剖析、系统架构复盘、开源项目 Release 与基准测试，提炼可迁移的工程经验。',
    enabled: true,
    matchCategories: ['IT/编程', '产品/设计'],
    matchKeywords: [
      'architecture',
      'benchmark',
      'postmortem',
      'deep dive',
      'internals',
      'compiler',
      'database',
      'sqlite',
      'rust',
      'kernel',
      'github',
      'v1.',
      'v2.',
      '架构',
      '源码',
      '性能优化',
      '压测',
      '复盘',
    ],
    matchSourceTypes: ['github', 'rss'],
    minScoreThreshold: 6.2,
    digestQuota: 5,
    scoringRubric:
      '9-10分：包含源码级分析、可复现基准数据或一线故障深度复盘；7-8分：结构清晰、含可落地设计模式的实践文章或重要开源大版本发布；5-6分：入门教程或浅层工具介绍；0-4分：拼凑清单、无技术深度的翻译水文。',
    enrichmentGuidance:
      '按「问题背景 → 核心技术方案/权衡 → 可直接迁移的工程实践与避坑点」提炼要点，保留关键指标与版本号。',
    outputSections: ['问题背景', '核心方案', '可迁移实践'],
    isBuiltIn: true,
  },
  {
    id: 'finance-news',
    name: '财经、宏观与市场催化',
    description: '聚焦财报数据、央行利率、半导体/AI 产业链业绩与资本流向，提炼关键标的与风险催化。',
    enabled: true,
    matchCategories: ['财经/投资'],
    matchKeywords: [
      'earnings',
      'fed',
      'rate',
      'inflation',
      'ipo',
      'revenue',
      'guidance',
      'treasury',
      '财报',
      '美联储',
      '降息',
      '通胀',
      '市值',
      '指引',
      '营收',
    ],
    matchSourceTypes: ['news_site', 'rss'],
    minScoreThreshold: 6.0,
    digestQuota: 4,
    scoringRubric:
      '9-10分：超预期财报/宏观政策拐点/直接影响产业链估值的核心数据；7-8分：有详实财务数据支撑的研报或行业跟踪；5-6分：常规行情播报；0-4分：情绪化喊单或无数据支撑的臆测。',
    enrichmentGuidance:
      '重点抽出「核心财务/宏观数字」「涉及标的或产业链环节」「多空逻辑与潜在风险点」。',
    outputSections: ['核心数据', '影响标的', '风险催化'],
    isBuiltIn: true,
  },
  {
    id: 'ai-creator',
    name: '研究论文与深度观点素材',
    description: '聚合 arXiv 论文、独立研究者长文与深度访谈，提炼方法创新点与值得二次创作的观点钩子。',
    enabled: true,
    matchCategories: ['AI/大模型', '其他'],
    matchKeywords: [
      'arxiv',
      'paper',
      'agent',
      'reasoning',
      'alignment',
      'eval',
      'podcast',
      'interview',
      '论文',
      '对齐',
      '评测',
      '访谈',
      '方法论',
    ],
    matchSourceTypes: ['youtube', 'rss'],
    minScoreThreshold: 6.5,
    digestQuota: 3,
    scoringRubric:
      '9-10分：提出新范式/SOTA方法或具备极高认知密度的深度访谈；7-8分：给出清晰实验对比或独特视角的高质量研究笔记；5-6分：增量改进论文或常规复盘；0-4分：空泛观点或过度炒作。',
    enrichmentGuidance:
      '提炼「核心论点/创新机制」「实验或案例证据」「值得进一步追踪或分享的观点钩子」。',
    outputSections: ['核心创新', '关键证据', '观点钩子'],
    isBuiltIn: true,
  },
];

export function sanitizeEditorialProfile(
  raw: Partial<EditorialProfile>,
  fallbackId?: string | number
): EditorialProfile {
  const fallbackStr =
    typeof fallbackId === 'number' ? `profile-${fallbackId + 1}` : fallbackId;
  const id = String(raw.id || fallbackStr || `profile-${Date.now()}`)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

  const validTypes = new Set<SourceType>([
    'rss',
    'news_site',
    'youtube',
    'email',
    'feedly',
    'x',
    'telegram',
    'github',
    'reddit',
  ]);

  const matchSourceTypes = Array.isArray(raw.matchSourceTypes)
    ? raw.matchSourceTypes.filter((t): t is SourceType => validTypes.has(t as SourceType))
    : undefined;

  const thresholdNum = Number(raw.minScoreThreshold);
  const quotaNum = Number(raw.digestQuota);

  return {
    id: id || `profile-${Date.now()}`,
    name: String(raw.name || '自定义模板').trim().slice(0, 40) || '自定义模板',
    description: String(raw.description || '').trim().slice(0, 200),
    enabled: raw.enabled !== false,
    matchCategories: Array.isArray(raw.matchCategories)
      ? [...new Set(raw.matchCategories.map((s) => String(s).trim()).filter(Boolean))].slice(0, 12)
      : [],
    matchKeywords: Array.isArray(raw.matchKeywords)
      ? [...new Set(raw.matchKeywords.map((s) => String(s).trim()).filter(Boolean))].slice(0, 30)
      : [],
    ...(matchSourceTypes && matchSourceTypes.length > 0 ? { matchSourceTypes } : {}),
    minScoreThreshold: Number.isFinite(thresholdNum)
      ? Math.round(Math.max(0, Math.min(10, thresholdNum)) * 10) / 10
      : 6.0,
    digestQuota: Number.isFinite(quotaNum)
      ? Math.max(1, Math.min(30, Math.round(quotaNum)))
      : 4,
    scoringRubric: String(raw.scoringRubric || '').trim().slice(0, 600),
    enrichmentGuidance: String(raw.enrichmentGuidance || '').trim().slice(0, 600),
    outputSections: Array.isArray(raw.outputSections)
      ? raw.outputSections.map((s) => String(s).trim()).filter(Boolean).slice(0, 6)
      : ['核心要点', '关键影响'],
    isBuiltIn: Boolean(raw.isBuiltIn),
  };
}

/**
 * Deterministic routing engine matching an item to the highest-affinity enabled EditorialProfile.
 */
export function matchItemToProfile(
  item: Pick<IntelItem, 'title' | 'primaryCategory' | 'topics' | 'sourceType'> &
    Partial<Pick<IntelItem, 'summary' | 'readingTimeMin' | 'profileId'>>,
  profiles: EditorialProfile[]
): EditorialProfile {
  const enabled = profiles.filter((p) => p.enabled);
  const pool = enabled.length > 0 ? enabled : DEFAULT_EDITORIAL_PROFILES;

  // Respect explicit non-empty profileId if still present & enabled
  if (item.profileId) {
    const explicit = pool.find((p) => p.id === item.profileId);
    if (explicit) return explicit;
  }

  const haystack = `${item.title} ${item.summary || ''} ${item.topics.join(' ')}`.toLowerCase();

  let best = pool[0];
  let bestScore = -1;

  for (const profile of pool) {
    let score = 0;

    // 1. Category match (+3)
    if (profile.matchCategories.includes(item.primaryCategory)) {
      score += 3.0;
    }

    // 2. Source type match (+2)
    if (profile.matchSourceTypes?.includes(item.sourceType)) {
      score += 2.0;
    }

    // 3. Keyword hits (+1.2 per hit, capped at +4.8)
    let kwHits = 0;
    for (const kw of profile.matchKeywords) {
      if (kw && haystack.includes(kw.toLowerCase())) {
        kwHits++;
      }
    }
    score += Math.min(4.8, kwHits * 1.2);

    // 4. Long-form blog / engineering heuristic
    if (profile.id === 'tech-blog' && (item.readingTimeMin ?? 0) >= 6) {
      score += 1.0;
    }
    if (profile.id === 'ai-creator' && (item.sourceType === 'youtube' || /arxiv|paper|论文/i.test(haystack))) {
      score += 1.5;
    }

    if (score > bestScore) {
      bestScore = score;
      best = profile;
    }
  }

  return best;
}

/**
 * Enforces per-profile and per-category quotas while keeping overall digest length bounded
 * so high-volume feeds never crowd out other topics.
 */
export function applyDigestQuotas(
  rankedItems: IntelItem[],
  profiles: EditorialProfile[],
  options?: { maxTotal?: number; maxPerCategory?: number }
): {
  selected: IntelItem[];
  profileCounts: Record<string, number>;
  appliedQuotas: Record<string, number>;
  categoryCounts: Record<string, number>;
} {
  const maxTotal = Math.max(5, Math.min(80, options?.maxTotal ?? 24));
  const maxPerCategory = Math.max(2, Math.min(15, options?.maxPerCategory ?? 5));
  const profileMap = new Map(profiles.map((p) => [p.id, p]));

  const profileCounts: Record<string, number> = {};
  const categoryCounts: Record<string, number> = {};
  const selected: IntelItem[] = [];

  // Pass 1: Respect Stage-1 passed items, profile quotas, and category caps
  const eligible = rankedItems.filter((it) => it.stage1Passed !== false);
  const pool = eligible.length >= 5 ? eligible : rankedItems;

  for (const item of pool) {
    if (selected.length >= maxTotal) break;
    const matched = matchItemToProfile(item, profiles);
    const profileQuota = profileMap.get(matched.id)?.digestQuota ?? 5;
    const pCount = profileCounts[matched.id] ?? 0;
    const cCount = categoryCounts[item.primaryCategory] ?? 0;

    if (pCount >= profileQuota || cCount >= maxPerCategory) continue;

    selected.push({ ...item, profileId: item.profileId || matched.id });
    profileCounts[matched.id] = pCount + 1;
    categoryCounts[item.primaryCategory] = cCount + 1;
  }

  // Pass 2: If strict quotas produced too few items (<5), backfill cleanly
  if (selected.length < Math.min(5, pool.length)) {
    const pickedIds = new Set(selected.map((s) => s.id));
    for (const item of pool) {
      if (selected.length >= Math.min(5, pool.length)) break;
      if (pickedIds.has(item.id)) continue;
      const matched = matchItemToProfile(item, profiles);
      selected.push({ ...item, profileId: item.profileId || matched.id });
      pickedIds.add(item.id);
      profileCounts[matched.id] = (profileCounts[matched.id] ?? 0) + 1;
      categoryCounts[item.primaryCategory] = (categoryCounts[item.primaryCategory] ?? 0) + 1;
    }
  }

  return { selected, profileCounts, appliedQuotas: profileCounts, categoryCounts };
}

/**
 * Formats a DailyDigest into clean, portable Markdown (Chinese or Bilingual)
 * suitable for Obsidian, Notion, GitHub Pages, or MCP clients.
 */
export function formatDigestToMarkdown(
  digest: DailyDigest,
  options?: { language?: 'zh' | 'bilingual'; lang?: 'zh' | 'bilingual' }
): string {
  const requestedLang = options?.lang ?? options?.language;
  const bilingual =
    requestedLang === 'bilingual' ||
    (requestedLang === undefined && digest.languageMode === 'bilingual');

  const lines: string[] = [];
  lines.push(`# ${digest.headline}`);
  if (bilingual && digest.headlineEn) {
    lines.push(`> **EN:** ${digest.headlineEn}`);
  }
  lines.push('');
  lines.push(
    `*Generated: ${digest.generatedAt.slice(0, 16).replace('T', ' ')} | Processed: ${digest.totalProcessed} | Deduped: ${digest.totalDeduped}*`
  );
  lines.push('');
  lines.push(digest.overview);
  if (bilingual && digest.overviewEn) {
    lines.push('');
    lines.push(digest.overviewEn);
  }

  if (digest.editorNote) {
    lines.push('');
    lines.push(`> **主编观察**：${digest.editorNote}`);
    if (bilingual && digest.editorNoteEn) {
      lines.push(`> **Editor's Note**: ${digest.editorNoteEn}`);
    }
  }

  if (digest.keyTrends && digest.keyTrends.length > 0) {
    lines.push('');
    lines.push(bilingual ? '## 核心趋势脉络 / Key Trends' : '## 核心趋势脉络');
    for (const t of digest.keyTrends) {
      lines.push(`- **${t.theme}**：${t.summary}`);
      if (bilingual && (t.themeEn || t.summaryEn)) {
        lines.push(`  - *${t.themeEn || t.theme}*: ${t.summaryEn || ''}`);
      }
    }
  }

  if (digest.actionItems && digest.actionItems.length > 0) {
    lines.push('');
    lines.push(bilingual ? '## 行动建议与关注信号 / Actionable Signals' : '## 行动建议与关注信号');
    digest.actionItems.forEach((act, idx) => {
      lines.push(`${idx + 1}. ${act}`);
      if (bilingual && digest.actionItemsEn?.[idx]) {
        lines.push(`   *${digest.actionItemsEn[idx]}*`);
      }
    });
  }

  lines.push('');
  lines.push(bilingual ? `## 今日必读 / Must Read (Top ${digest.mustRead.length})` : `## 今日必读（Top ${digest.mustRead.length}）`);
  digest.mustRead.forEach((m, idx) => {
    lines.push(
      `${idx + 1}. **[${m.title}](${m.url})** (${m.sourceName} · ${m.primaryCategory} · 评分 ${m.score.toFixed(2)})`
    );
    lines.push(`   - ${m.summary}`);
    if (m.whyRecommended) {
      lines.push(`   - 推荐理由：${m.whyRecommended}`);
    }
  });

  lines.push('');
  lines.push(bilingual ? '## 分类速览 / Category Quick Browse' : '## 分类速览');
  for (const [cat, list] of Object.entries(digest.quickBrowse)) {
    lines.push(`### ${cat} (${list.length})`);
    if (digest.categoryHighlights?.[cat]) {
      lines.push(`> ${digest.categoryHighlights[cat]}`);
    }
    for (const it of list) {
      lines.push(`- [${it.title}](${it.url}) — ${it.sourceName} (${it.score.toFixed(2)})`);
    }
    lines.push('');
  }

  return lines.join('\n').trim() + '\n';
}

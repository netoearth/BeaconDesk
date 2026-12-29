import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalizeUrl,
  isBlockedIpOrHost,
  validateExternalFetchUrl,
  stripHtmlToCleanText,
  estimateReadingTimeMinutes,
  parseProxyUrl,
  formatProxyDisplayUrl,
  shouldBypassProxy,
} from './urlAndSanitize';
import {
  computeContentHash,
  computeSimHash,
  hammingDistanceHex64,
  findDuplicateMatch,
} from './dedup';
import {
  DEFAULT_RANKING_WEIGHTS,
  scoreIntelItem,
  rerankWithDiversity,
  applyFeedbackToProfile,
} from './ranking';
import { searchIntelItems } from './search';
import {
  extractJsonFromLlmText,
  maskSecret,
  normalizeFeedUrlForDedup,
  parseOpmlFeeds,
  parseOpmlFeedsDetailed,
  validateLlmBaseUrl,
} from './llmConfig';
import {
  DEFAULT_EDITORIAL_PROFILES,
  applyDigestQuotas,
  formatDigestToMarkdown,
  matchItemToProfile,
  sanitizeEditorialProfile,
} from './profiles';
import type { DailyDigest, IntelItem, InterestProfile } from './types';

test('canonicalizeUrl removes tracking query params and enforces http/https', () => {
  assert.equal(
    canonicalizeUrl('https://Example.COM/article/?utm_source=hn&ref=123&id=42#section'),
    'https://example.com/article?id=42'
  );
  assert.equal(canonicalizeUrl('javascript:alert(1)'), '');
  assert.equal(canonicalizeUrl('file:///etc/passwd'), '');
});

test('SSRF blocker rejects loopback, private RFC1918, metadata IPs, and allows public hosts', () => {
  assert.equal(isBlockedIpOrHost('127.0.0.1'), true);
  assert.equal(isBlockedIpOrHost('localhost'), true);
  assert.equal(isBlockedIpOrHost('10.24.1.5'), true);
  assert.equal(isBlockedIpOrHost('172.16.0.1'), true);
  assert.equal(isBlockedIpOrHost('192.168.1.10'), true);
  assert.equal(isBlockedIpOrHost('169.254.169.254'), true);
  assert.equal(isBlockedIpOrHost('::1'), true);
  assert.equal(isBlockedIpOrHost('hnrss.org'), false);

  assert.equal(validateExternalFetchUrl('http://127.0.0.1:8080/feed').ok, false);
  assert.equal(validateExternalFetchUrl('https://hnrss.org/frontpage').ok, true);
});

test('HTML stripping and reading time estimator work for CN and EN content', () => {
  const clean = stripHtmlToCleanText(
    '<div><script>evil()</script><p>Hello <b>World</b> &amp; AI</p></div>'
  );
  assert.equal(clean, 'Hello World & AI');
  assert.equal(estimateReadingTimeMinutes('人工智能 '.repeat(220)), 3);
});

test('3-layer deduplication catches canonical URL, content hash, and SimHash near-duplicates', () => {
  const existing = [
    {
      id: 'item-1',
      sourceId: 'src-hn',
      externalId: 'hn-100',
      canonicalUrl: 'https://openai.com/blog/agent-sdk',
      title: 'OpenAI Releases Next-Gen Agent SDK for Multi-Tool Workflows',
      contentHash: computeContentHash(
        'OpenAI Releases Next-Gen Agent SDK for Multi-Tool Workflows',
        'Today OpenAI announced a new Agent SDK supporting structured outputs and tool tracing.'
      ),
      simhash: computeSimHash(
        'OpenAI Releases Next-Gen Agent SDK for Multi-Tool Workflows Today OpenAI announced a new Agent SDK supporting structured outputs and tool tracing.'
      ),
      clusterId: 'cluster-1',
    },
  ];

  // Exact canonical URL with utm_source stripped
  const urlDup = findDuplicateMatch(
    {
      sourceId: 'src-feedly',
      sourceName: 'Feedly',
      sourceType: 'feedly',
      externalId: 'fl-999',
      url: 'https://openai.com/blog/agent-sdk?utm_source=feedly',
      title: 'OpenAI Agent SDK Launch',
      cleanContent: 'Different short blurb',
      fetchedAt: '2026-11-30T08:00:00Z',
    },
    existing
  );
  assert.equal(urlDup.matched, true);
  if (urlDup.matched) assert.equal(urlDup.reason, 'canonical_url');

  // Near-duplicate via SimHash across different URLs
  const simDup = findDuplicateMatch(
    {
      sourceId: 'src-x',
      sourceName: 'X',
      sourceType: 'x',
      externalId: 'x-555',
      url: 'https://x.com/user/status/555',
      title: 'OpenAI Releases Next-Gen Agent SDK for Multi-Tool Workflows!',
      cleanContent:
        'Today OpenAI announced a new Agent SDK supporting structured outputs and tool tracing across production apps.',
      fetchedAt: '2026-11-30T08:05:00Z',
    },
    existing,
    14
  );
  assert.equal(simDup.matched, true);
  assert.ok(hammingDistanceHex64(existing[0].simhash, simDup.simhash) <= 14);

  // Completely unrelated item should not match
  const distinct = findDuplicateMatch(
    {
      sourceId: 'src-ft',
      sourceName: 'FT',
      sourceType: 'rss',
      externalId: 'ft-1',
      url: 'https://ft.com/fed-rates-2026',
      title: 'Federal Reserve Signals Cautious Rate Path Amid Cooling Inflation',
      cleanContent: 'Central bank governors discussed treasury yields and labor market stability.',
      fetchedAt: '2026-11-30T08:10:00Z',
    },
    existing
  );
  assert.equal(distinct.matched, false);
});

test('8-factor scoring, MMR diversity, and feedback learning behave deterministically', () => {
  const profile: InterestProfile = {
    topicWeights: { 'AI/Agent': 0.95, '财经/美股': 0.6 },
    sourceWeights: { 'Hacker News': 0.85 },
    negativeTopics: ['娱乐八卦'],
    trackedTopics: ['Agent'],
  };

  const nowMs = Date.parse('2026-11-30T08:00:00Z');
  const highScore = scoreIntelItem(
    {
      publishedAt: '2026-11-30T07:30:00Z',
      topics: ['Agent', 'LLM'],
      primaryCategory: 'AI/大模型',
      title: 'Deep Dive: Multi-Agent Memory Architectures in 2026',
      sourceName: 'Hacker News',
      qualityScore: 0.9,
      duplicateSources: [],
      rating: null,
    },
    profile,
    DEFAULT_RANKING_WEIGHTS,
    { nowMs }
  );

  const clickbaitNegScore = scoreIntelItem(
    {
      publishedAt: '2026-11-26T07:30:00Z',
      topics: ['娱乐八卦'],
      primaryCategory: '其他',
      title: '震惊！！万万没想到！！',
      sourceName: 'Unknown',
      qualityScore: 0.3,
      duplicateSources: [],
      rating: -1,
    },
    profile,
    DEFAULT_RANKING_WEIGHTS,
    { nowMs }
  );

  assert.ok(highScore > clickbaitNegScore);
  assert.ok(highScore >= 0.7);

  const updated = applyFeedbackToProfile(
    profile,
    { topics: ['Agent'], primaryCategory: 'AI/大模型', sourceName: 'Hacker News' },
    'useful'
  );
  assert.ok(updated.topicWeights['AI/Agent'] >= profile.topicWeights['AI/Agent']);
  assert.ok(updated.sourceWeights['Hacker News'] > profile.sourceWeights['Hacker News']);

  const mockItems = Array.from({ length: 7 }, (_, i) => ({
    id: `i-${i}`,
    sourceId: 'same-source',
    sourceName: 'Same',
    sourceType: 'rss' as const,
    externalId: `e-${i}`,
    url: `https://example.com/${i}`,
    canonicalUrl: `https://example.com/${i}`,
    title: `Item ${i}`,
    author: 'Author',
    publishedAt: '2026-11-30T07:00:00Z',
    fetchedAt: '2026-11-30T07:05:00Z',
    language: 'zh',
    contentType: 'article' as const,
    rawContent: '',
    cleanContent: '',
    summary: '',
    keyPoints: [],
    categories: [],
    primaryCategory: 'AI/大模型',
    topics: [],
    entities: [],
    whyRecommended: '',
    readingTimeMin: 3,
    contentHash: '',
    simhash: '',
    clusterId: `c-${i}`,
    qualityScore: 0.8,
    computedScore: 0.9 - i * 0.05,
    status: 'ready' as const,
    duplicateSources: [],
    read: false,
    saved: false,
    hidden: false,
    rating: null,
    note: '',
    readAt: null,
  })) satisfies IntelItem[];

  const reranked = rerankWithDiversity(mockItems, 3, 2);
  assert.equal(reranked.length, 7);
});

test('Hybrid search finds matching items by keyword and semantic similarity', () => {
  const items: IntelItem[] = [
    {
      id: '1',
      sourceId: 's1',
      sourceName: 'HN',
      sourceType: 'rss',
      externalId: '1',
      url: 'https://a.com/1',
      canonicalUrl: 'https://a.com/1',
      title: 'Production RAG Systems with Hybrid Vector Search',
      author: 'Alice',
      publishedAt: '2026-11-30T07:00:00Z',
      fetchedAt: '2026-11-30T07:05:00Z',
      language: 'en',
      contentType: 'article',
      rawContent: '',
      cleanContent: 'Combining BM25 and dense embeddings improves retrieval precision.',
      summary: '结合 BM25 与向量检索提升 RAG 准确率。',
      keyPoints: [],
      categories: [],
      primaryCategory: 'AI/大模型',
      topics: ['RAG', 'Vector Search'],
      entities: [],
      whyRecommended: '',
      readingTimeMin: 5,
      contentHash: '',
      simhash: '',
      clusterId: 'c1',
      qualityScore: 0.9,
      computedScore: 0.88,
      status: 'ready',
      duplicateSources: [],
      read: false,
      saved: false,
      hidden: false,
      rating: null,
      note: '',
      readAt: null,
    },
  ];

  const hits = searchIntelItems(items, 'RAG embeddings', { mode: 'hybrid' });
  assert.equal(hits.length, 1);
  assert.ok(hits[0].combinedScore > 0.3);
});

test('LLM config validation, DeepSeek reasoning JSON extraction, secret masking, and OPML parsing', () => {
  // DeepSeek / Qwen public endpoints valid, private SSRF endpoints blocked
  assert.equal(validateLlmBaseUrl('deepseek', 'https://api.deepseek.com/v1/').ok, true);
  assert.equal(validateLlmBaseUrl('custom', 'http://169.254.169.254/v1').ok, false);
  assert.equal(validateLlmBaseUrl('custom', 'http://127.0.0.1:8080/v1').ok, false);
  // Ollama explicitly permits local loopback
  assert.equal(validateLlmBaseUrl('ollama', 'http://127.0.0.1:11434/v1').ok, true);

  // Extract JSON wrapped in <think> and markdown fence
  const rawDeepSeek = `<think>Analyzing the article...</think>\n\`\`\`json\n{"summary":"测试摘要","keyPoints":["要点1","要点2","要点3"],"readingTimeMin":4}\n\`\`\``;
  const parsed = extractJsonFromLlmText<{ summary: string; keyPoints: string[]; readingTimeMin: number }>(rawDeepSeek);
  assert.equal(parsed.summary, '测试摘要');
  assert.equal(parsed.keyPoints.length, 3);
  assert.equal(parsed.readingTimeMin, 4);

  // Masking hides middle of key
  assert.equal(maskSecret('sk-1234567890abcdef'), 'sk-1****cdef');
  assert.equal(maskSecret(''), '');

  // OPML parsing extracts valid external feeds and ignores internal/SSRF feeds
  const opml = `<?xml version="1.0" encoding="UTF-8"?>
  <opml version="2.0">
    <body>
      <outline text="AI/大模型" title="AI/大模型">
        <outline type="rss" text="阮一峰的网络日志" xmlUrl="https://www.ruanyifeng.com/blog/atom.xml" />
        <outline type="rss" text="Blocked Internal" xmlUrl="http://127.0.0.1/feed.xml" />
      </outline>
    </body>
  </opml>`;
  const feeds = parseOpmlFeeds(opml);
  assert.equal(feeds.length, 1);
  assert.equal(feeds[0].title, '阮一峰的网络日志');
  assert.equal(feeds[0].category, 'AI/大模型');
});

test('688-feed OPML parser preserves category attributes, deduplicates canonical URLs, and counts invalid feeds', () => {
  const uniqueOutlines = Array.from({ length: 684 }, (_, idx) => {
    const folderCat = idx % 2 === 0 ? '科技产业' : '';
    const attr = folderCat ? ` category="${folderCat}"` : '';
    const attrName = idx % 3 === 0 ? 'xmlurl' : 'xmlUrl';
    return `<outline type="rss" text="Feed ${idx + 1}" title="Feed ${idx + 1}"${attr} ${attrName}="https://feed-${idx + 1}.example.com/rss.xml?utm_source=opml" />`;
  });

  // Add 2 internal duplicate URLs (different tracking param / trailing slash) and 2 invalid URLs => 688 total outlines
  const largeOpml = `<?xml version="1.0" encoding="UTF-8"?>
  <opml version="2.0">
    <body>
      <outline text="AI/大模型" title="AI/大模型">
        ${uniqueOutlines.join('\n        ')}
        <outline type="rss" text="Dup 1" xmlUrl="https://feed-1.example.com/rss.xml/" />
        <outline type="rss" text="Dup 2" xmlUrl="https://FEED-2.EXAMPLE.COM/rss.xml" />
        <outline type="rss" text="Bad Local" xmlUrl="http://127.0.0.1:9000/feed.xml" />
        <outline type="rss" text="Bad Proto" xmlUrl="ftp://example.com/feed.xml" />
      </outline>
    </body>
  </opml>`;

  const parsed = parseOpmlFeedsDetailed(largeOpml);
  assert.equal(parsed.totalOutlinesWithUrl, 688);
  assert.equal(parsed.feeds.length, 684);
  assert.equal(parsed.internalDuplicates, 2);
  assert.equal(parsed.invalidCount, 2);
  assert.equal(parsed.feeds[0].category, '科技产业');
  assert.equal(parsed.feeds[1].category, 'AI/大模型');
  assert.equal(
    normalizeFeedUrlForDedup('https://Example.COM/rss.xml/?utm_source=feedly'),
    'https://example.com/rss.xml'
  );
});

test('Proxy URL parser handles HTTP/HTTPS/SOCKS5/SOCKS4, auth credentials, validation, and bypass rules', () => {
  const clash = parseProxyUrl('http://127.0.0.1:7890');
  assert.equal(clash.ok, true);
  if (clash.ok) {
    assert.equal(clash.value.protocol, 'http');
    assert.equal(clash.value.host, '127.0.0.1');
    assert.equal(clash.value.port, 7890);
    assert.equal(formatProxyDisplayUrl(clash.value.protocol, clash.value.host, clash.value.port), 'http://127.0.0.1:7890');
  }

  const v2ray = parseProxyUrl('socks5://user%40org:p%40ss@127.0.0.1:10808');
  assert.equal(v2ray.ok, true);
  if (v2ray.ok) {
    assert.equal(v2ray.value.protocol, 'socks5');
    assert.equal(v2ray.value.port, 10808);
    assert.equal(v2ray.value.username, 'user@org');
    assert.equal(v2ray.value.password, 'p@ss');
  }

  const socks4 = parseProxyUrl('socks4://proxy.example.com:1080');
  assert.equal(socks4.ok, true);
  if (socks4.ok) {
    assert.equal(socks4.value.protocol, 'socks4');
  }

  const ipv6Formatted = formatProxyDisplayUrl('http', '::1', 7890);
  assert.equal(ipv6Formatted, 'http://[::1]:7890');

  assert.equal(parseProxyUrl('').ok, false);
  assert.equal(parseProxyUrl('ftp://127.0.0.1:21').ok, false);
  assert.equal(parseProxyUrl('http://127.0.0.1:99999').ok, false);

  const bypassRules = 'localhost, 127.0.0.1, *.cn, .internal';
  assert.equal(shouldBypassProxy('localhost', bypassRules), true);
  assert.equal(shouldBypassProxy('sspai.cn', bypassRules), true);
  assert.equal(shouldBypassProxy('news.sina.cn', bypassRules), true);
  assert.equal(shouldBypassProxy('api.corp.internal', bypassRules), true);
  assert.equal(shouldBypassProxy('hnrss.org', bypassRules), false);
});
import { computeDateBoundaries, formatDateGroupLabel, isExactDateFilter, toLocalDateKey } from './dateBuckets';

test('dateBuckets computes local day keys, boundaries, and labels accurately across timezones', () => {
  const nowMs = Date.parse('2026-12-09T02:30:00Z'); // UTC Dec 9 02:30 == UTC+8 Dec 9 10:30
  const boundaries = computeDateBoundaries(nowMs, -480); // UTC+8 (-480 min)
  assert.equal(boundaries.todayKey, '2026-12-09');
  assert.equal(boundaries.yesterdayKey, '2026-12-08');
  assert.equal(toLocalDateKey('2026-12-08T18:00:00Z', -480), '2026-12-09');
  assert.equal(toLocalDateKey('2026-12-08T15:59:59Z', -480), '2026-12-08');
  assert.equal(isExactDateFilter('2026-12-05'), true);
  assert.equal(isExactDateFilter('today'), false);
  assert.equal(formatDateGroupLabel('2026-12-09', boundaries.todayKey, boundaries.yesterdayKey), '今日 · 2026-12-09');
  assert.equal(formatDateGroupLabel('2026-12-08', boundaries.todayKey, boundaries.yesterdayKey), '昨日 · 2026-12-08');
});

test('scoreIntelItem boosts items with high aiScore and penalizes low aiScore', () => {
  const profile: InterestProfile = {
    topicWeights: { 'AI/Agent': 0.8 },
    sourceWeights: { 'Tech Blog': 0.7 },
    negativeTopics: [],
    trackedTopics: [],
  };
  const baseItem = {
    publishedAt: '2026-12-09T01:00:00Z',
    topics: ['Agent'],
    primaryCategory: 'AI/大模型',
    title: 'Benchmarking Agent Memory Stores',
    sourceName: 'Tech Blog',
    qualityScore: 0.75,
    duplicateSources: [],
    rating: null,
  };
  const nowMs = Date.parse('2026-12-09T02:00:00Z');
  const highAi = scoreIntelItem({ ...baseItem, aiScore: 0.96, aiEnriched: true }, profile, DEFAULT_RANKING_WEIGHTS, { nowMs });
  const lowAi = scoreIntelItem({ ...baseItem, aiScore: 0.15, aiEnriched: true }, profile, DEFAULT_RANKING_WEIGHTS, { nowMs });
  assert.ok(highAi > lowAi + 0.08, `Expected highAi (${highAi}) to exceed lowAi (${lowAi}) substantially`);
});

test('Editorial Profiles routing, sanitization, digest quotas, and bilingual Markdown export work deterministically', () => {
  assert.equal(DEFAULT_EDITORIAL_PROFILES.length, 4);

  const financeProfile = matchItemToProfile(
    {
      title: 'Federal Reserve Q3 Earnings & Rate Guidance Impact on Equities',
      primaryCategory: '财经/投资',
      topics: ['宏观', '利率'],
      sourceType: 'rss',
    },
    DEFAULT_EDITORIAL_PROFILES
  );
  assert.equal(financeProfile.id, 'finance-news');

  const githubProfile = matchItemToProfile(
    {
      title: 'v2.4.0 Release: Faster Rust Compiler Diagnostics',
      primaryCategory: 'IT/编程',
      topics: ['Rust', '架构'],
      sourceType: 'github',
    },
    DEFAULT_EDITORIAL_PROFILES
  );
  assert.equal(githubProfile.id, 'tech-blog');

  const sanitized = sanitizeEditorialProfile({
    id: 'My Custom Profile!!',
    name: '自定义硬件模板',
    minScoreThreshold: 14,
    digestQuota: 99,
    matchCategories: ['硬件/机器人', '硬件/机器人'],
    matchKeywords: ['RISC-V', ''],
  });
  assert.equal(sanitized.id, 'my-custom-profile');
  assert.equal(sanitized.minScoreThreshold, 10);
  assert.equal(sanitized.digestQuota, 30);
  assert.deepEqual(sanitized.matchCategories, ['硬件/机器人']);

  // Digest quota enforcement per profile & per category
  const candidates = Array.from({ length: 12 }, (_, i) => ({
    id: `q-${i}`,
    sourceId: `s-${i % 3}`,
    sourceName: `Src ${i % 3}`,
    sourceType: 'rss' as const,
    externalId: `ext-${i}`,
    url: `https://example.com/${i}`,
    canonicalUrl: `https://example.com/${i}`,
    title: `Item ${i}`,
    author: 'A',
    publishedAt: '2026-12-20T08:00:00Z',
    fetchedAt: '2026-12-20T08:00:00Z',
    language: 'zh',
    contentType: 'article' as const,
    rawContent: '',
    cleanContent: '',
    summary: `Summary ${i}`,
    keyPoints: [],
    categories: [],
    primaryCategory: i < 8 ? 'AI/大模型' : '财经/投资',
    profileId: i < 8 ? 'tech-news' : 'finance-news',
    topics: [],
    entities: [],
    whyRecommended: '',
    readingTimeMin: 3,
    contentHash: '',
    simhash: '',
    clusterId: `c-${i}`,
    qualityScore: 0.85,
    computedScore: 0.95 - i * 0.02,
    stage1Score: 8.5,
    stage1Passed: true,
    status: 'ready' as const,
    duplicateSources: [],
    read: false,
    saved: false,
    hidden: false,
    rating: null,
    note: '',
    readAt: null,
  })) satisfies IntelItem[];

  const quotaRes = applyDigestQuotas(candidates, DEFAULT_EDITORIAL_PROFILES, {
    maxTotal: 7,
    maxPerCategory: 4,
  });
  assert.equal(quotaRes.selected.length, 7);
  const aiSelected = quotaRes.selected.filter((x) => x.primaryCategory === 'AI/大模型');
  assert.equal(aiSelected.length, 4);
  assert.equal(quotaRes.appliedQuotas['tech-news'], 4);
  assert.equal(quotaRes.appliedQuotas['finance-news'], 3);

  const sampleDigest: DailyDigest = {
    id: 'dig-1',
    periodStart: '2026-12-19T00:00:00Z',
    periodEnd: '2026-12-20T00:00:00Z',
    generatedAt: '2026-12-20T08:00:00Z',
    headline: '今日技术与AI简报',
    headlineEn: 'Daily Tech & AI Brief',
    overview: '聚焦开源模型推理优化与工具链演进。',
    overviewEn: 'Focused on open-weight inference optimization and agent tooling.',
    languageMode: 'bilingual',
    keyTrends: [
      {
        theme: '本地推理提速',
        themeEn: 'Local Inference Speedups',
        summary: '量化与 KV 缓存压缩持续降低端侧门槛。',
        summaryEn: 'Quantization and KV-cache compression lower edge deployment barriers.',
        itemIds: ['q-0'],
      },
    ],
    actionItems: ['评估本地量化模型部署'],
    actionItemsEn: ['Evaluate local quantized model deployment'],
    editorNote: '高信噪比工程进展显著。',
    editorNoteEn: 'High-signal engineering milestones dominate today.',
    mustRead: [
      {
        itemId: 'q-0',
        title: 'Item 0',
        url: 'https://example.com/0',
        sourceName: 'Src 0',
        sourceType: 'rss',
        primaryCategory: 'AI/大模型',
        summary: 'Summary 0',
        keyPoints: ['KP1'],
        whyRecommended: 'High signal',
        score: 0.95,
        readingTimeMin: 3,
      },
    ],
    quickBrowse: { 'AI/大模型': [] },
    readLater: [],
    categorySpotlight: {},
    totalProcessed: 12,
    totalDeduped: 2,
  };

  const mdZh = formatDigestToMarkdown(sampleDigest, { lang: 'zh' });
  assert.ok(mdZh.includes('# 今日技术与AI简报'));
  assert.ok(!mdZh.includes('Daily Tech & AI Brief'));

  const mdBi = formatDigestToMarkdown(sampleDigest, { lang: 'bilingual' });
  assert.ok(mdBi.includes('# 今日技术与AI简报'));
  assert.ok(mdBi.includes('Daily Tech & AI Brief'));
  assert.ok(mdBi.includes('Local Inference Speedups'));
  assert.ok(mdBi.includes('Evaluate local quantized model deployment'));
});


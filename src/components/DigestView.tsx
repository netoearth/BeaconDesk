import React, { useState } from 'react';
import { Copy, ExternalLink, Lightbulb, Loader2, Sparkles, TrendingUp } from 'lucide-react';
import type { DailyDigest } from '../core/types';
import { apiRequest } from '../utils/api';
import { safeExternalHref } from '../utils/format';

interface DigestViewProps {
  digests: DailyDigest[];
  onRefresh: () => Promise<void>;
  onOpenItemById: (itemId: string) => void;
}

export const DigestView: React.FC<DigestViewProps> = ({
  digests,
  onRefresh,
  onOpenItemById,
}) => {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [generating, setGenerating] = useState(false);
  const [enrichFirst, setEnrichFirst] = useState(true);
  const [copied, setCopied] = useState(false);

  const active = digests[selectedIdx] ?? digests[0] ?? null;

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      await apiRequest('/api/digests/generate', {
        method: 'POST',
        body: JSON.stringify({ enrichFirst }),
      });
      await onRefresh();
      setSelectedIdx(0);
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyMarkdown = async () => {
    if (!active) return;
    const trendSection =
      active.keyTrends && active.keyTrends.length > 0
        ? [
            '',
            '## 核心趋势脉络',
            ...active.keyTrends.map((t) => `- **${t.theme}**：${t.summary}`),
          ]
        : [];
    const actionSection =
      active.actionItems && active.actionItems.length > 0
        ? [
            '',
            '## 行动建议与关注信号',
            ...active.actionItems.map((a, i) => `${i + 1}. ${a}`),
          ]
        : [];
    const editorSection = active.editorNote ? ['', `> 主编观察：${active.editorNote}`] : [];

    const lines: string[] = [
      `# ${active.headline}`,
      '',
      active.overview,
      ...editorSection,
      ...trendSection,
      ...actionSection,
      '',
      '## 今日必读（Top 5）',
      ...active.mustRead.map(
        (m, i) => `${i + 1}. **${m.title}** (${m.sourceName} · 评分 ${m.score.toFixed(2)})\n   ${m.summary}\n   原文：${m.url}`
      ),
      '',
      '## 分类速览',
      ...Object.entries(active.quickBrowse).flatMap(([cat, list]) => [
        `### ${cat}`,
        ...list.map((it) => `- [${it.title}](${it.url}) — ${it.sourceName}`),
      ]),
    ];
    await navigator.clipboard.writeText(lines.join('\n'));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
            每日情报简报（AI 综合整理）
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
            自动及手动简报均支持调用 AI 提炼跨源趋势脉络、行动建议与主编观察，支持归档回溯与 Markdown 导出。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <label className="inline-flex items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-300 mr-1">
            <input
              type="checkbox"
              checked={enrichFirst}
              onChange={(e) => setEnrichFirst(e.target.checked)}
              className="h-3.5 w-3.5 accent-teal-700"
            />
            生成前 AI 深度处理未读条目
          </label>

          {digests.length > 1 && (
            <select
              aria-label="选择简报归档"
              value={selectedIdx}
              onChange={(e) => setSelectedIdx(Number(e.target.value))}
              className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-xs text-neutral-700 dark:text-neutral-200"
            >
              {digests.map((d, idx) => (
                <option key={d.id} value={idx}>
                  {d.generatedAt.slice(0, 16).replace('T', ' ')}
                </option>
              ))}
            </select>
          )}

          {active && (
            <button
              type="button"
              onClick={handleCopyMarkdown}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 whitespace-nowrap"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              {copied ? '已复制 Markdown' : '复制 Markdown'}
            </button>
          )}

          <button
            type="button"
            onClick={handleGenerate}
            disabled={generating}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap"
          >
            {generating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {generating ? 'AI 生成简报中...' : '立即生成今日简报'}
          </button>
        </div>
      </div>

      {!active ? (
        <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-10 text-center text-sm text-neutral-500">
          尚未生成简报，请点击右上角「立即生成今日简报」。
        </div>
      ) : (
        <div className="space-y-6">
          {/* Digest Overview Header */}
          <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-6 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
              <span>
                生成时间：{active.generatedAt.slice(0, 16).replace('T', ' ')} · 已处理 {active.totalProcessed} 条 · 去重合并 {active.totalDeduped} 组
              </span>
              <span className="font-mono text-[11px] text-teal-800 dark:text-teal-300">
                {active.usedAi
                  ? `AI 深度综合 · ${active.modelUsed || 'LLM'}`
                  : '本地规则摘要（配置大模型密钥后自动升级）'}
              </span>
            </div>
            <h3 className="text-lg font-bold text-neutral-900 dark:text-neutral-100">
              {active.headline}
            </h3>
            <p className="text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
              {active.overview}
            </p>
            {active.editorNote && (
              <div className="rounded-lg border border-teal-200/70 dark:border-teal-900/60 bg-teal-50/40 dark:bg-teal-950/20 px-4 py-2.5 text-xs leading-relaxed text-teal-900 dark:text-teal-200">
                <span className="font-semibold">AI 主编观察：</span>
                {active.editorNote}
              </div>
            )}
          </section>

          {/* AI Trend Clusters & Action Items */}
          {((active.keyTrends && active.keyTrends.length > 0) ||
            (active.actionItems && active.actionItems.length > 0)) && (
            <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {active.keyTrends && active.keyTrends.length > 0 && (
                <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                    <TrendingUp className="h-4 w-4 text-teal-700 dark:text-teal-400" aria-hidden="true" />
                    核心趋势脉络（{active.keyTrends.length}）
                  </div>
                  <div className="space-y-3">
                    {active.keyTrends.map((trend, idx) => (
                      <div key={idx} className="space-y-1 border-l-2 border-teal-600/60 pl-3">
                        <div className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                          {trend.theme}
                        </div>
                        <p className="text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
                          {trend.summary}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {active.actionItems && active.actionItems.length > 0 && (
                <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                    <Lightbulb className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                    行动建议与关注信号
                  </div>
                  <ul className="space-y-2 text-xs text-neutral-700 dark:text-neutral-300">
                    {active.actionItems.map((act, idx) => (
                      <li key={idx} className="flex items-start gap-2 leading-relaxed">
                        <span className="font-mono text-teal-700 dark:text-teal-400 shrink-0">
                          0{idx + 1}.
                        </span>
                        <span>{act}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          {/* Must Read Top 5 */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              今日必读（Top {active.mustRead.length}）
            </h3>
            <div className="space-y-3">
              {active.mustRead.map((item, idx) => (
                <article
                  key={item.itemId}
                  className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 sm:p-5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                    <span>
                      0{idx + 1}. {item.sourceName} · {item.primaryCategory} · 约 {item.readingTimeMin} 分钟
                    </span>
                    <span className="font-mono text-teal-800 dark:text-teal-300 tabular-nums">
                      评分 {item.score.toFixed(2)}
                    </span>
                  </div>
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => onOpenItemById(item.itemId)}
                      className="text-left text-base font-semibold text-neutral-900 dark:text-neutral-100 hover:text-teal-700 dark:hover:text-teal-400"
                    >
                      {item.title}
                    </button>
                    <a
                      href={safeExternalHref(item.url)}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`打开「${item.title}」原文`}
                      className="text-teal-700 dark:text-teal-400 hover:opacity-80 shrink-0 mt-0.5"
                    >
                      <ExternalLink className="h-4 w-4" aria-hidden="true" />
                    </a>
                  </div>
                  <p className="text-sm text-neutral-700 dark:text-neutral-300 leading-relaxed">
                    {item.summary}
                  </p>
                  <p className="text-xs text-teal-800 dark:text-teal-300">
                    推荐理由：{item.whyRecommended}
                  </p>
                </article>
              ))}
            </div>
          </section>

          {/* Quick Browse by Category */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              分类速览
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {Object.entries(active.quickBrowse).map(([cat, list]) => (
                <div
                  key={cat}
                  className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 space-y-2.5"
                >
                  <div className="pb-2 border-b border-neutral-100 dark:border-neutral-800 space-y-1">
                    <div className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                      {cat}（{list.length}）
                    </div>
                    {active.categoryHighlights?.[cat] && (
                      <p className="text-[11px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                        {active.categoryHighlights[cat]}
                      </p>
                    )}
                  </div>
                  <ul className="space-y-2">
                    {list.map((it) => (
                      <li key={it.itemId} className="text-xs space-y-0.5">
                        <button
                          type="button"
                          onClick={() => onOpenItemById(it.itemId)}
                          className="text-left font-medium text-neutral-900 dark:text-neutral-100 hover:text-teal-700 dark:hover:text-teal-400 line-clamp-1"
                        >
                          {it.title}
                        </button>
                        <div className="text-neutral-500 dark:text-neutral-400 tabular-nums">
                          {it.sourceName} · 评分 {it.score.toFixed(2)}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>

          {/* Read Later */}
          {active.readLater.length > 0 && (
            <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 space-y-2">
              <h3 className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                稍后阅读提醒（{active.readLater.length} 条已收藏未读/待回顾）
              </h3>
              <ul className="space-y-1.5 text-xs">
                {active.readLater.map((it) => (
                  <li key={it.itemId} className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenItemById(it.itemId)}
                      className="text-left text-neutral-800 dark:text-neutral-200 hover:text-teal-700 truncate"
                    >
                      {it.title}
                    </button>
                    <span className="text-neutral-500 shrink-0">{it.sourceName}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
};

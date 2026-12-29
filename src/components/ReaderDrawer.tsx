import React, { useEffect, useState } from 'react';
import {
  Bookmark,
  Check,
  ExternalLink,
  EyeOff,
  FileText,
  History,
  Loader2,
  MessageSquare,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import type { FeedbackSignal } from '../core/ranking';
import type { IntelItem } from '../core/types';
import { apiRequest } from '../utils/api';
import { formatRelativeTime, formatSourceTypeLabel, safeExternalHref } from '../utils/format';

interface ReaderDrawerProps {
  item: IntelItem | null;
  onClose: () => void;
  onItemUpdated: (updated: IntelItem) => void;
  onFeedback: (item: IntelItem, signal: FeedbackSignal) => Promise<void>;
  onOpenRelated: (item: IntelItem) => void;
  onGoToSettings?: () => void;
}

export const ReaderDrawer: React.FC<ReaderDrawerProps> = ({
  item,
  onClose,
  onItemUpdated,
  onFeedback,
  onOpenRelated,
  onGoToSettings,
}) => {
  const [fullItem, setFullItem] = useState<IntelItem | null>(null);
  const [note, setNote] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [enrichError, setEnrichError] = useState<string | null>(null);
  const [fetchingFullText, setFetchingFullText] = useState(false);
  const [fullTextMsg, setFullTextMsg] = useState<string | null>(null);
  const [related, setRelated] = useState<IntelItem[]>([]);
  const [fontScale, setFontScale] = useState<'sm' | 'base' | 'lg'>('base');

  useEffect(() => {
    if (!item) {
      setFullItem(null);
      return;
    }
    setFullItem(item);
    setNote(item.note || '');
    setEnrichError(null);
    setFullTextMsg(null);
    let active = true;
    apiRequest<{ item: IntelItem; related: IntelItem[] }>(`/api/items/${item.id}`)
      .then((res) => {
        if (!active) return;
        setFullItem(res.item);
        setNote(res.item.note || '');
        setRelated(res.related);
      })
      .catch(() => {
        if (active) setRelated([]);
      });
    return () => {
      active = false;
    };
  }, [item?.id]);

  useEffect(() => {
    if (!item) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [item, onClose]);

  const activeItem = fullItem && item && fullItem.id === item.id ? fullItem : item;
  if (!activeItem) return null;

  const handleSaveNote = async () => {
    setSavingNote(true);
    try {
      const res = await apiRequest<{ item: IntelItem }>(`/api/items/${activeItem.id}/state`, {
        method: 'PATCH',
        body: JSON.stringify({ note }),
      });
      setFullItem(res.item);
      onItemUpdated(res.item);
    } finally {
      setSavingNote(false);
    }
  };

  const handleToggleState = async (patch: Partial<{ read: boolean; saved: boolean; hidden: boolean }>) => {
    const res = await apiRequest<{ item: IntelItem }>(`/api/items/${activeItem.id}/state`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    setFullItem(res.item);
    onItemUpdated(res.item);
    if (patch.hidden) onClose();
  };

  const handleReEnrich = async () => {
    setEnriching(true);
    setEnrichError(null);
    try {
      const res = await apiRequest<{ item: IntelItem }>(`/api/items/${activeItem.id}/enrich`, {
        method: 'POST',
      });
      setFullItem(res.item);
      onItemUpdated(res.item);
    } catch (err) {
      setEnrichError(err instanceof Error ? err.message : 'AI 分析失败');
    } finally {
      setEnriching(false);
    }
  };

  const handleFetchFullText = async () => {
    setFetchingFullText(true);
    setFullTextMsg(null);
    setEnrichError(null);
    try {
      const res = await apiRequest<{
        item: IntelItem;
        extractedLength: number;
        commentsAdded: number;
      }>(`/api/items/${activeItem.id}/fetch-fulltext`, {
        method: 'POST',
      });
      setFullItem(res.item);
      onItemUpdated(res.item);
      setFullTextMsg(
        `已抓取正文（${res.extractedLength} 字符）${res.commentsAdded > 0 ? `并补充 ${res.commentsAdded} 条社区讨论` : ''}`
      );
    } catch (err) {
      setEnrichError(err instanceof Error ? err.message : '原文全文抓取失败');
    } finally {
      setFetchingFullText(false);
    }
  };

  const handleOpenHistoryRef = async (refItemId: string) => {
    try {
      const res = await apiRequest<{ item: IntelItem }>(`/api/items/${refItemId}`);
      onOpenRelated(res.item);
    } catch {
      // Ignore missing historical item
    }
  };

  const bodySizeClass =
    fontScale === 'sm' ? 'text-sm' : fontScale === 'lg' ? 'text-[17px]' : 'text-[15px]';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={`阅读详情：${activeItem.title}`}
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl h-full overflow-y-auto bg-[#FAFAF8] dark:bg-[#14171A] border-l border-neutral-200 dark:border-neutral-800 shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Top Controls */}
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 px-5 py-3.5 border-b border-neutral-200 dark:border-neutral-800 bg-[#FAFAF8]/95 dark:bg-[#14171A]/95 backdrop-blur">
          <div className="flex items-center gap-2 min-w-0 text-xs text-neutral-500 dark:text-neutral-400">
            <span className="font-medium text-neutral-800 dark:text-neutral-200 truncate">
              {activeItem.sourceName}
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums shrink-0">{formatRelativeTime(activeItem.publishedAt)}</span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => handleToggleState({ read: !activeItem.read })}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                activeItem.read
                  ? 'bg-teal-700 text-white'
                  : 'border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800'
              }`}
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              {activeItem.read ? '已读' : '标为已读'}
            </button>

            <button
              type="button"
              onClick={() => handleToggleState({ saved: !activeItem.saved })}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                activeItem.saved
                  ? 'bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 border border-teal-300 dark:border-teal-800'
                  : 'border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800'
              }`}
            >
              <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
              {activeItem.saved ? '已收藏' : '收藏'}
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭阅读抽屉"
              className="rounded-lg p-1.5 text-neutral-500 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 hover:text-neutral-900 dark:hover:text-neutral-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Main Content */}
        <div className="p-5 sm:p-7 space-y-6 flex-1">
          <header className="space-y-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400">
              <span>{formatSourceTypeLabel(activeItem.sourceType)}</span>
              <span aria-hidden="true">·</span>
              <span>{activeItem.primaryCategory}</span>
              <span aria-hidden="true">·</span>
              <span>作者：{activeItem.author || activeItem.sourceName}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">约 {activeItem.readingTimeMin} 分钟</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-teal-800 dark:text-teal-300 tabular-nums">
                评分 {activeItem.computedScore.toFixed(2)}
              </span>
              {typeof activeItem.aiScore === 'number' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-neutral-600 dark:text-neutral-300 tabular-nums">
                    AI 质评 {activeItem.aiScore.toFixed(2)}
                  </span>
                </>
              )}
            </div>

            <h2 className="text-xl sm:text-2xl font-bold leading-snug text-neutral-900 dark:text-neutral-100">
              {activeItem.title}
            </h2>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <a
                href={safeExternalHref(activeItem.url)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 transition-colors whitespace-nowrap"
              >
                阅读原文 <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={handleFetchFullText}
                  disabled={fetchingFullText}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {fetchingFullText ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {activeItem.fulltextFetched ? '刷新原文全文' : '抓取原文全文'}
                </button>

                <button
                  type="button"
                  onClick={handleReEnrich}
                  disabled={enriching}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {enriching ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  AI 重新提炼与打分
                </button>

                <div className="flex items-center rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 p-0.5 text-xs shrink-0">
                  {(['sm', 'base', 'lg'] as const).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => setFontScale(sz)}
                      className={`px-2 py-1 rounded ${
                        fontScale === sz
                          ? 'bg-neutral-200 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 font-medium'
                          : 'text-neutral-500'
                      }`}
                    >
                      {sz === 'sm' ? '小' : sz === 'base' ? '中' : '大'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {fullTextMsg && (
              <div
                role="status"
                className="text-xs text-teal-800 dark:text-teal-300 bg-teal-50/70 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-900 rounded-lg px-3 py-2"
              >
                {fullTextMsg}
              </div>
            )}

            {enrichError && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg px-3 py-2">
                <span>{enrichError}</span>
                {onGoToSettings && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onGoToSettings();
                    }}
                    className="underline font-medium text-teal-800 dark:text-teal-300 shrink-0"
                  >
                    前往配置 DeepSeek / 大模型 API
                  </button>
                )}
              </div>
            )}
          </header>

          {/* AI Summary Box */}
          <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                AI 摘要与核心要点
              </h3>
              <span className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                {activeItem.topics.join(' · ')}
              </span>
            </div>
            <p className="text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
              {activeItem.summary}
            </p>
            {activeItem.keyPoints.length > 0 && (
              <ul className="space-y-1.5 text-sm text-neutral-700 dark:text-neutral-300 list-disc pl-5">
                {activeItem.keyPoints.map((kp, i) => (
                  <li key={i}>{kp}</li>
                ))}
              </ul>
            )}
            <div className="pt-2 border-t border-neutral-100 dark:border-neutral-800 space-y-1 text-xs">
              <p className="text-teal-800 dark:text-teal-300">
                为什么推荐给我：{activeItem.whyRecommended}
              </p>
              {typeof activeItem.stage1Score === 'number' && (
                <p className="text-neutral-500 dark:text-neutral-400 tabular-nums">
                  两阶段初筛：{activeItem.stage1Score.toFixed(1)}/10
                  {activeItem.stage1Passed === false ? '（未达阈值）' : '（已通过）'}
                  {activeItem.stage1Reason ? ` · ${activeItem.stage1Reason}` : ''}
                </p>
              )}
              {activeItem.aiScoreReason && (
                <p className="text-neutral-500 dark:text-neutral-400">
                  AI 质量打分说明（{typeof activeItem.aiScore === 'number' ? activeItem.aiScore.toFixed(2) : '-'}）：
                  {activeItem.aiScoreReason}
                </p>
              )}
            </div>
          </section>

          {/* Historical Context Continuity */}
          {activeItem.historyContext?.summary && (
            <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                <History className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400" aria-hidden="true" />
                历史脉络与前情提要
              </div>
              <p className="text-xs leading-relaxed text-neutral-700 dark:text-neutral-300">
                {activeItem.historyContext.summary}
              </p>
              {activeItem.historyContext.relatedItems.length > 0 && (
                <div className="pt-1.5 border-t border-neutral-100 dark:border-neutral-800 space-y-1.5">
                  {activeItem.historyContext.relatedItems.map((ref) => (
                    <button
                      key={ref.itemId}
                      type="button"
                      onClick={() => handleOpenHistoryRef(ref.itemId)}
                      className="w-full text-left flex items-center justify-between gap-2 text-xs text-neutral-700 dark:text-neutral-300 hover:text-teal-700 dark:hover:text-teal-400"
                    >
                      <span className="truncate">{ref.title}</span>
                      <span className="text-[11px] text-neutral-400 tabular-nums shrink-0">
                        {ref.sourceName} · {ref.publishedAt.slice(0, 10)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Cleaned Reader Content */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                {activeItem.fulltextFetched ? '已抓取完整正文' : '清洗后正文摘录'}
              </h3>
              {activeItem.fulltextFetched && (
                <span className="text-[11px] text-teal-700 dark:text-teal-400">
                  已从源网页提取全文
                </span>
              )}
            </div>
            <div
              className={`${bodySizeClass} leading-relaxed text-neutral-800 dark:text-neutral-200 whitespace-pre-line`}
            >
              {activeItem.cleanContent ||
                activeItem.rawContent ||
                '当前来源仅提供了标题与外链，请点击上方「抓取原文全文」或「阅读原文」查看完整网页。'}
            </div>
          </section>

          {/* Community Top Comments (HN / Reddit / GitHub) */}
          {activeItem.communityComments && activeItem.communityComments.length > 0 && (
            <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                <MessageSquare className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400" aria-hidden="true" />
                社区高赞讨论摘录（{activeItem.communityComments.length}）
              </div>
              <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {activeItem.communityComments.map((comment, idx) => (
                  <div key={idx} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                      <span className="font-medium text-neutral-700 dark:text-neutral-300">
                        {comment.author} · {comment.platform === 'hn' ? 'Hacker News' : comment.platform === 'reddit' ? 'Reddit' : 'GitHub'}
                      </span>
                      {typeof comment.score === 'number' && (
                        <span className="font-mono tabular-nums">+{comment.score}</span>
                      )}
                    </div>
                    <p className="text-xs leading-relaxed text-neutral-700 dark:text-neutral-300 whitespace-pre-line">
                      {comment.text}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Cross-Source Duplicate Info */}
          {activeItem.duplicateSources.length > 0 && (
            <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 space-y-2">
              <h3 className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                跨源去重合并来源（{activeItem.duplicateSources.length}）
              </h3>
              <ul className="space-y-1.5 text-xs">
                {activeItem.duplicateSources.map((dup, idx) => (
                  <li key={idx} className="flex items-center justify-between gap-2 text-neutral-600 dark:text-neutral-400">
                    <span className="truncate">
                      {dup.sourceName} · {dup.title}
                    </span>
                    <a
                      href={safeExternalHref(dup.url)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-teal-700 dark:text-teal-400 hover:underline shrink-0"
                    >
                      查看
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Feedback Learning Controls */}
          <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                反馈学习（将实时调整你的兴趣画像与排序权重）
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onFeedback(activeItem, 'useful')}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium border transition-colors ${
                    activeItem.rating === 1
                      ? 'bg-teal-700 text-white border-teal-700'
                      : 'border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800'
                  }`}
                >
                  <ThumbsUp className="h-3.5 w-3.5" aria-hidden="true" /> 有用
                </button>
                <button
                  type="button"
                  onClick={() => onFeedback(activeItem, 'not_useful')}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium border transition-colors ${
                    activeItem.rating === -1
                      ? 'bg-amber-600 text-white border-amber-600'
                      : 'border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800'
                  }`}
                >
                  <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" /> 没用
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onFeedback(activeItem, 'not_interested');
                    onClose();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium border border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                >
                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> 不感兴趣
                </button>
              </div>
            </div>
          </section>

          {/* Personal Note */}
          <section className="space-y-2">
            <label htmlFor="reader-note" className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300">
              个人阅读笔记
            </label>
            <textarea
              id="reader-note"
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="记录你的判断、摘录或待跟进事项..."
              className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#181B1F] px-3.5 py-2.5 text-sm text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-teal-700/40"
            />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleSaveNote}
                disabled={savingNote}
                className="rounded-lg bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 px-4 py-1.5 text-xs font-medium hover:opacity-90 disabled:opacity-50"
              >
                {savingNote ? '保存中...' : '保存笔记'}
              </button>
            </div>
          </section>

          {/* Related Items */}
          {related.length > 0 && (
            <section className="space-y-2 pt-2 border-t border-neutral-200 dark:border-neutral-800">
              <h3 className="text-xs font-semibold text-neutral-600 dark:text-neutral-400">
                相关情报推荐
              </h3>
              <div className="space-y-2">
                {related.map((rel) => (
                  <button
                    key={rel.id}
                    type="button"
                    onClick={() => onOpenRelated(rel)}
                    className="w-full text-left rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-3 hover:border-teal-600/50 transition-colors"
                  >
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">
                      {rel.sourceName} · {rel.primaryCategory}
                    </p>
                    <p className="mt-1 text-sm font-medium text-neutral-900 dark:text-neutral-100 line-clamp-1">
                      {rel.title}
                    </p>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};

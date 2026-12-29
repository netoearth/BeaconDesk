import React, { useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  EyeOff,
} from 'lucide-react';
import type { IntelItem } from '../core/types';
import { formatRelativeTime, formatSourceTypeLabel, safeExternalHref } from '../utils/format';

interface ItemCardProps {
  item: IntelItem;
  isSelected?: boolean;
  onOpen: (item: IntelItem) => void;
  onToggleRead: (item: IntelItem) => void;
  onToggleSave: (item: IntelItem) => void;
  onHide: (item: IntelItem) => void;
}

const ItemCardComponent: React.FC<ItemCardProps> = ({
  item,
  isSelected = false,
  onOpen,
  onToggleRead,
  onToggleSave,
  onHide,
}) => {
  const [summaryExpanded, setSummaryExpanded] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 640 : true
  );
  const href = safeExternalHref(item.url);

  return (
    <article
      data-testid="item-card"
      className={`rounded-xl border transition-colors p-4 sm:p-5 ${
        isSelected
          ? 'border-teal-700/60 dark:border-teal-500/60 bg-teal-50/30 dark:bg-teal-950/20'
          : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] hover:border-neutral-300 dark:hover:border-neutral-700'
      } ${item.read ? 'opacity-75' : ''}`}
    >
      {/* Quiet 1-line unboxed metadata kicker */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-500 dark:text-neutral-400">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
          <span className="font-medium text-neutral-700 dark:text-neutral-300">
            {item.sourceName}
          </span>
          <span aria-hidden="true">·</span>
          <span>{formatSourceTypeLabel(item.sourceType)}</span>
          <span aria-hidden="true">·</span>
          <span>{item.primaryCategory}</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">{formatRelativeTime(item.publishedAt)}</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">约 {item.readingTimeMin} 分钟</span>
          {item.duplicateSources.length > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-teal-700 dark:text-teal-400 font-medium tabular-nums">
                另有 {item.duplicateSources.length} 个来源合并
              </span>
            </>
          )}
          {item.fulltextFetched && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-neutral-600 dark:text-neutral-300">已抓全文</span>
            </>
          )}
          {item.communityComments && item.communityComments.length > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">社区讨论 {item.communityComments.length}</span>
            </>
          )}
        </div>
        <div className="flex items-center gap-2 font-mono text-xs tabular-nums shrink-0">
          {typeof item.stage1Score === 'number' && (
            <span
              className={
                item.stage1Passed === false
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-neutral-500 dark:text-neutral-400'
              }
              title={item.stage1Reason || '两阶段漏斗初筛评分 (0-10)'}
            >
              初筛 {item.stage1Score.toFixed(1)}/10
            </span>
          )}
          {typeof item.aiScore === 'number' && (
            <span
              className="text-neutral-500 dark:text-neutral-400"
              title={item.aiScoreReason || 'AI 信息质量评估'}
            >
              AI {item.aiScore.toFixed(2)}
            </span>
          )}
          <span className="font-medium text-teal-800 dark:text-teal-300">
            推荐分 {item.computedScore.toFixed(2)}
          </span>
        </div>
      </div>

      {/* Primary Title Action */}
      <h3 className="mt-2 text-base sm:text-[17px] font-semibold leading-snug text-neutral-900 dark:text-neutral-100">
        <button
          type="button"
          onClick={() => onOpen(item)}
          className="text-left hover:text-teal-700 dark:hover:text-teal-400 transition-colors focus:outline-none focus-visible:underline"
        >
          {item.title}
        </button>
      </h3>

      {/* Collapsible AI Summary */}
      <div className="mt-2.5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
            推荐理由：{item.whyRecommended || '匹配你的关注主题'}
          </p>
          <button
            type="button"
            onClick={() => setSummaryExpanded((prev) => !prev)}
            aria-expanded={summaryExpanded}
            aria-label={summaryExpanded ? `折叠「${item.title}」摘要` : `展开「${item.title}」摘要`}
            className="inline-flex items-center gap-1 text-xs text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 whitespace-nowrap shrink-0 py-1 px-1.5 rounded"
          >
            {summaryExpanded ? (
              <>
                收起摘要 <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              </>
            ) : (
              <>
                展开摘要 <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              </>
            )}
          </button>
        </div>

        {summaryExpanded && (
          <div className="mt-2 space-y-2 text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
            <p>{item.summary}</p>
            {item.keyPoints.length > 0 && (
              <ul className="space-y-1 text-xs sm:text-[13px] text-neutral-600 dark:text-neutral-400 list-disc pl-4">
                {item.keyPoints.map((kp, i) => (
                  <li key={i}>{kp}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Footer: unboxed topics + single-line action controls */}
      <div className="mt-3.5 pt-3 border-t border-neutral-100 dark:border-neutral-800/80 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-neutral-500 dark:text-neutral-400 truncate max-w-full sm:max-w-[45%]">
          {item.topics.length > 0 ? item.topics.join(' · ') : item.primaryCategory}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => onToggleRead(item)}
            aria-label={item.read ? `标「${item.title}」为未读` : `标「${item.title}」为已读`}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              item.read
                ? 'bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300'
                : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
            }`}
          >
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            {item.read ? '已读' : '标为已读'}
          </button>

          <button
            type="button"
            onClick={() => onToggleSave(item)}
            aria-label={item.saved ? `取消收藏「${item.title}」` : `收藏「${item.title}」`}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              item.saved
                ? 'bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300'
                : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
            }`}
          >
            <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
            {item.saved ? '已收藏' : '收藏'}
          </button>

          <button
            type="button"
            onClick={() => onHide(item)}
            aria-label={`隐藏「${item.title}」`}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors whitespace-nowrap shrink-0"
          >
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            隐藏
          </button>

          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`打开「${item.title}」原文`}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/40 transition-colors whitespace-nowrap shrink-0"
          >
            原文 <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>
    </article>
  );
};

export const ItemCard = React.memo(ItemCardComponent);


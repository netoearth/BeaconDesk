import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Square,
  X,
} from 'lucide-react';
import type { SyncProgressSnapshot } from '../core/types';

interface SyncProgressBannerProps {
  progress: SyncProgressSnapshot;
  cancelling: boolean;
  onCancel: () => void;
  onDismiss: () => void;
}

export const SyncProgressBanner: React.FC<SyncProgressBannerProps> = ({
  progress,
  cancelling,
  onCancel,
  onDismiss,
}) => {
  const [showDetails, setShowDetails] = useState(true);

  const isRunning = progress.status === 'running';
  const isCancelled = progress.status === 'cancelled';
  const pct =
    progress.total > 0
      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
      : isRunning
        ? 0
        : 100;

  const elapsedSec = (progress.elapsedMs / 1000).toFixed(1);

  return (
    <section
      aria-label="并发同步进度"
      className="mb-5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 space-y-3"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {isRunning ? (
            <Loader2
              className="h-4 w-4 text-teal-700 dark:text-teal-400 animate-spin shrink-0"
              aria-hidden="true"
            />
          ) : isCancelled ? (
            <AlertTriangle
              className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0"
              aria-hidden="true"
            />
          ) : (
            <CheckCircle2
              className="h-4 w-4 text-teal-700 dark:text-teal-400 shrink-0"
              aria-hidden="true"
            />
          )}

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                {isRunning
                  ? cancelling
                    ? '正在中断同步任务...'
                    : '正在并发抓取最新情报'
                  : isCancelled
                    ? '同步任务已中断'
                    : '并发同步已完成'}
              </h3>
              <span className="text-xs text-neutral-500 dark:text-neutral-400 font-mono tabular-nums">
                {progress.concurrency} 并发 · {elapsedSec}s
                {progress.proxyActive ? ' · 已走代理' : ''}
              </span>
            </div>

            {isRunning && progress.activeSources.length > 0 && (
              <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate mt-0.5">
                正在抓取：
                {progress.activeSources
                  .slice(0, 4)
                  .map((s) => s.name)
                  .join('、')}
                {progress.activeSources.length > 4
                  ? ` 等 ${progress.activeSources.length} 个源`
                  : ''}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {progress.recentEvents.length > 0 && (
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 dark:border-neutral-700 px-2.5 py-1.5 text-xs text-neutral-600 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 whitespace-nowrap shrink-0"
            >
              {showDetails ? (
                <>
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                  收起明细
                </>
              ) : (
                <>
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  抓取明细
                </>
              )}
            </button>
          )}

          {isRunning ? (
            <button
              type="button"
              onClick={onCancel}
              disabled={cancelling}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Square className="h-3 w-3 fill-current" aria-hidden="true" />
              {cancelling ? '中断中...' : '中断同步'}
            </button>
          ) : (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="关闭同步进度面板"
              className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 dark:border-neutral-700 px-2.5 py-1.5 text-xs text-neutral-600 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 whitespace-nowrap shrink-0"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              关闭
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar & Tabular Counters */}
      <div className="space-y-1.5">
        <div
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-2 w-full rounded-full bg-neutral-100 dark:bg-neutral-800 overflow-hidden"
        >
          <div
            className={`h-full transition-all duration-200 rounded-full ${
              isCancelled
                ? 'bg-amber-600 dark:bg-amber-500'
                : 'bg-teal-700 dark:bg-teal-500'
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-600 dark:text-neutral-300 font-mono tabular-nums">
          <span>
            已完成 {progress.completed} / {progress.total} ({pct}%)
          </span>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-teal-800 dark:text-teal-300">新增 +{progress.itemsNew}</span>
            <span>去重 {progress.itemsDeduped}</span>
            {progress.failed > 0 && (
              <span className="text-red-700 dark:text-red-400">异常 {progress.failed}</span>
            )}
            {progress.cancelled > 0 && (
              <span className="text-amber-700 dark:text-amber-400">
                中断 {progress.cancelled}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Recent Source Completion Feed */}
      {showDetails && progress.recentEvents.length > 0 && (
        <div className="pt-2 border-t border-neutral-100 dark:border-neutral-800 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          {progress.recentEvents.slice(0, 4).map((ev) => (
            <div
              key={`${ev.sourceId}-${ev.durationMs}-${ev.status}`}
              className="flex items-center justify-between gap-2 text-xs py-1 px-2 rounded-md bg-neutral-50 dark:bg-neutral-900/60"
            >
              <span className="truncate text-neutral-800 dark:text-neutral-200">
                {ev.sourceName}
              </span>
              <span className="shrink-0 font-mono tabular-nums text-[11px]">
                {ev.status === 'success' ? (
                  <span className="text-teal-700 dark:text-teal-400">
                    +{ev.itemsNew} / {ev.durationMs}ms
                  </span>
                ) : ev.status === 'cancelled' ? (
                  <span className="text-amber-600 dark:text-amber-400">已中断</span>
                ) : (
                  <span
                    className="text-red-600 dark:text-red-400"
                    title={ev.error || '同步失败'}
                  >
                    失败 ({ev.durationMs}ms)
                  </span>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};

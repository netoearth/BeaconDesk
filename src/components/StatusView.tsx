import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, Clock, Filter, Loader2, Sparkles } from 'lucide-react';
import { LLM_PROVIDER_PRESETS } from '../core/llmConfig';
import type { JobRecord, LlmConfigPublic, TwoStageFunnelResult, UsageStats } from '../core/types';
import type { SchedulerStatus } from '../server/scheduler';
import { apiRequest } from '../utils/api';
import { formatRelativeTime } from '../utils/format';

interface StatusViewProps {
  stats: UsageStats | null;
  jobs: JobRecord[];
  llmConfig: LlmConfigPublic | null;
  scheduler: SchedulerStatus | null;
  onRefresh: () => Promise<void>;
  onGoToSettings: () => void;
}

export const StatusView: React.FC<StatusViewProps> = ({
  stats,
  jobs,
  llmConfig,
  scheduler,
  onRefresh,
  onGoToSettings,
}) => {
  const [enrichingBatch, setEnrichingBatch] = useState(false);
  const [runningFunnel, setRunningFunnel] = useState(false);
  const [funnelResult, setFunnelResult] = useState<TwoStageFunnelResult | null>(null);
  const [batchMsg, setBatchMsg] = useState<string | null>(null);

  const budgetPct = stats
    ? Math.min(100, Math.round((stats.llmCostMonthUsd / Math.max(0.01, stats.monthlyBudgetUsd)) * 100))
    : 0;

  const handleBatchEnrich = async () => {
    setEnrichingBatch(true);
    setBatchMsg(null);
    try {
      const res = await apiRequest<{
        processed: number;
        succeeded: number;
        failed: number;
        lastError: string | null;
      }>('/api/items/batch-enrich', {
        method: 'POST',
        body: JSON.stringify({ limit: 30, concurrency: 4 }),
      });
      if (res.succeeded > 0) {
        setBatchMsg(
          `批量 AI 提炼与打分完成：成功 ${res.succeeded} 条${res.failed > 0 ? `，失败 ${res.failed} 条（${res.lastError}）` : ''}`
        );
      } else {
        setBatchMsg(res.lastError || '未能完成 AI 提炼，请检查大模型接口配置');
      }
      await onRefresh();
    } catch (err) {
      setBatchMsg(err instanceof Error ? err.message : '批量 AI 提炼失败');
    } finally {
      setEnrichingBatch(false);
    }
  };

  const handleRunFunnel = async () => {
    setRunningFunnel(true);
    setBatchMsg(null);
    setFunnelResult(null);
    try {
      const res = await apiRequest<{ result: TwoStageFunnelResult }>('/api/items/funnel-run', {
        method: 'POST',
        body: JSON.stringify({ screenLimit: 40, enrichLimit: 12, allowFallback: true }),
      });
      setFunnelResult(res.result);
      await onRefresh();
    } catch (err) {
      setBatchMsg(err instanceof Error ? err.message : '两阶段 AI 漏斗运行失败');
    } finally {
      setRunningFunnel(false);
    }
  };

  const presetLabel = llmConfig
    ? LLM_PROVIDER_PRESETS[llmConfig.provider]?.label || llmConfig.provider
    : '未配置';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
            运行状态、调度器与任务队列
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
            监控定时同步调度、两阶段 AI 漏斗筛选、死信隔离队列及本月 LLM 预算消耗。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={handleRunFunnel}
            disabled={runningFunnel || enrichingBatch}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {runningFunnel ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Filter className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {runningFunnel ? '漏斗初筛与精炼中...' : '运行两阶段 AI 漏斗 (40→12)'}
          </button>

          <button
            type="button"
            onClick={handleBatchEnrich}
            disabled={enrichingBatch || runningFunnel}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3.5 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {enrichingBatch ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400" aria-hidden="true" />
            )}
            批量 AI 提炼与打分 (30条)
          </button>
        </div>
      </div>

      {funnelResult && (
        <div
          role="status"
          className="rounded-xl border border-teal-200 dark:border-teal-900 bg-teal-50/60 dark:bg-teal-950/30 px-4 py-3 text-xs text-teal-950 dark:text-teal-100 space-y-1"
        >
          <div className="font-semibold tabular-nums">
            两阶段 AI 漏斗完成：Stage-1 初筛 {funnelResult.screened} 条 → 通过 {funnelResult.passed} 条 · 过滤低分噪音 {funnelResult.filteredOut} 条 · Stage-2 深度精炼 {funnelResult.enriched} 条
            {funnelResult.failed > 0 ? ` · 失败 ${funnelResult.failed} 条` : ''}
          </div>
          <div className="text-[11px] opacity-80">
            执行引擎：{funnelResult.usedAi ? `LLM (${funnelResult.modelUsed})` : '本地规则初筛 + 结构化提炼'}
            {funnelResult.lastError ? ` · 备注：${funnelResult.lastError}` : ''}
          </div>
        </div>
      )}

      {batchMsg && (
        <div
          role="status"
          className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] px-4 py-3 text-xs text-neutral-700 dark:text-neutral-200"
        >
          {batchMsg}
        </div>
      )}

      {/* Runtime Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 flex items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="text-xs text-neutral-500 dark:text-neutral-400">当前 AI 分析引擎</div>
            <div className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 truncate">
              {presetLabel} · <span className="font-mono text-xs">{llmConfig?.model || '-'}</span>
            </div>
            <div className="text-xs text-neutral-500 dark:text-neutral-400">
              {llmConfig?.hasApiKey
                ? '密钥已就绪'
                : llmConfig?.provider === 'ollama'
                  ? '本地 Ollama 免密钥模式'
                  : '未配置 API Key（将降级为本地规则摘要）'}
            </div>
          </div>
          <button
            type="button"
            onClick={onGoToSettings}
            className="rounded-lg border border-neutral-200 dark:border-neutral-700 px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 shrink-0"
          >
            切换模型
          </button>
        </div>

        <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 space-y-1">
          <div className="text-xs text-neutral-500 dark:text-neutral-400">后台定时调度器</div>
          <div className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
            {scheduler?.running && scheduler.autoSyncEnabled
              ? '运行中（每 60 秒检查到期的 Cron 订阅源与简报时间）'
              : '已暂停自动调度（可在系统设置重新开启）'}
          </div>
          <div className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
            上次巡检：{scheduler?.lastTickAt ? formatRelativeTime(scheduler.lastTickAt) : '等待首轮巡检'}
          </div>
        </div>
      </div>

      {/* KPI Metrics Row */}
      {stats && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 space-y-1">
            <div className="text-xs text-neutral-500 dark:text-neutral-400">未读 / 总条目</div>
            <div className="text-xl font-bold text-neutral-900 dark:text-neutral-100 tabular-nums">
              {stats.unreadCount} <span className="text-sm font-normal text-neutral-400">/ {stats.totalItems}</span>
            </div>
          </div>

          <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 space-y-1">
            <div className="text-xs text-neutral-500 dark:text-neutral-400">启用源 / 异常源</div>
            <div className="text-xl font-bold text-neutral-900 dark:text-neutral-100 tabular-nums">
              {stats.activeSources}{' '}
              <span className={`text-sm font-normal ${stats.failingSources > 0 ? 'text-amber-600' : 'text-neutral-400'}`}>
                / {stats.failingSources} 异常
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 space-y-1">
            <div className="text-xs text-neutral-500 dark:text-neutral-400">跨源去重合并</div>
            <div className="text-xl font-bold text-neutral-900 dark:text-neutral-100 tabular-nums">
              {stats.dedupedClusters} 组
            </div>
          </div>

          <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
              <span>本月 LLM 预算</span>
              <span className="font-mono tabular-nums">{budgetPct}%</span>
            </div>
            <div className="text-base font-bold text-neutral-900 dark:text-neutral-100 font-mono tabular-nums">
              ${stats.llmCostMonthUsd.toFixed(4)} / ${stats.monthlyBudgetUsd}
            </div>
            <div className="h-1.5 w-full rounded-full bg-neutral-100 dark:bg-neutral-800 overflow-hidden">
              <div
                className={`h-full rounded-full ${budgetPct >= 80 ? 'bg-amber-600' : 'bg-teal-700'}`}
                style={{ width: `${budgetPct}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Jobs History Table */}
      <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] overflow-hidden">
        <div className="px-4 py-3 border-b border-neutral-100 dark:border-neutral-800 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
            最近同步与处理记录（{jobs.length}）
          </h3>
          <span className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
            SQLite WAL 本地队列
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-neutral-100 dark:border-neutral-800 text-neutral-500 dark:text-neutral-400">
                <th className="py-2.5 px-4 font-medium whitespace-nowrap">任务来源</th>
                <th className="py-2.5 px-4 font-medium whitespace-nowrap">类型</th>
                <th className="py-2.5 px-4 font-medium whitespace-nowrap">状态</th>
                <th className="py-2.5 px-4 font-medium text-right whitespace-nowrap">拉取 / 新增 / 去重</th>
                <th className="py-2.5 px-4 font-medium text-right whitespace-nowrap">耗时</th>
                <th className="py-2.5 px-4 font-medium text-right whitespace-nowrap">时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/80">
              {jobs.map((job) => (
                <tr key={job.id} className="hover:bg-neutral-50/70 dark:hover:bg-neutral-900/40">
                  <td className="py-2.5 px-4 font-medium text-neutral-900 dark:text-neutral-100">
                    <div className="whitespace-nowrap">{job.sourceName || '系统任务'}</div>
                    {job.error && (
                      <div className="text-red-700 dark:text-red-400 font-normal mt-0.5 max-w-md truncate">
                        {job.error}
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 px-4 text-neutral-600 dark:text-neutral-400 whitespace-nowrap">
                    {job.type === 'sync'
                      ? '源同步'
                      : job.type === 'digest'
                        ? '简报生成'
                        : job.type === 'enrich'
                          ? 'AI 漏斗/精炼'
                          : job.type}
                  </td>
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    {job.status === 'success' ? (
                      <span className="inline-flex items-center gap-1 text-teal-800 dark:text-teal-300">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" /> 成功
                      </span>
                    ) : job.status === 'failed' || job.status === 'dead' ? (
                      <span className="inline-flex items-center gap-1 text-red-700 dark:text-red-400">
                        <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />{' '}
                        {job.status === 'dead' ? '死信隔离' : '失败重试'}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-neutral-500">
                        <Clock className="h-3.5 w-3.5" aria-hidden="true" /> {job.status}
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-neutral-700 dark:text-neutral-300 whitespace-nowrap">
                    {job.itemsFetched} / {job.itemsNew} / {job.itemsDeduped}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-neutral-500 dark:text-neutral-400 whitespace-nowrap">
                    {job.durationMs}ms
                  </td>
                  <td className="py-2.5 px-4 text-right tabular-nums text-neutral-500 dark:text-neutral-400 whitespace-nowrap">
                    {formatRelativeTime(job.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

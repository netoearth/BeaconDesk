import React, { useState } from 'react';
import { Loader2, MessageSquareText, Search } from 'lucide-react';
import type { SearchHit } from '../core/search';
import type { IntelItem } from '../core/types';
import { apiRequest } from '../utils/api';
import { ItemCard } from './ItemCard';

interface SearchAndQAViewProps {
  onOpenItem: (item: IntelItem) => void;
  onToggleRead: (item: IntelItem) => void;
  onToggleSave: (item: IntelItem) => void;
  onHide: (item: IntelItem) => void;
  initialQuery?: string;
}

interface QAResponse {
  answer: string;
  citations: Array<{
    index: number;
    itemId: string;
    title: string;
    sourceName: string;
    url: string;
  }>;
  usedAi: boolean;
}

export const SearchAndQAView: React.FC<SearchAndQAViewProps> = ({
  onOpenItem,
  onToggleRead,
  onToggleSave,
  onHide,
  initialQuery = '',
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [mode, setMode] = useState<'hybrid' | 'keyword' | 'semantic'>('hybrid');
  const [days, setDays] = useState<number>(30);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);

  const [question, setQuestion] = useState('');
  const [qaResult, setQaResult] = useState<QAResponse | null>(null);
  const [asking, setAsking] = useState(false);
  const [qaError, setQaError] = useState<string | null>(null);

  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setSearching(true);
    try {
      const params = new URLSearchParams({
        q: query,
        mode,
        days: String(days),
      });
      const res = await apiRequest<{ hits: SearchHit[] }>(`/api/search?${params.toString()}`);
      setHits(res.hits);
    } finally {
      setSearching(false);
    }
  };

  const handleAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim()) return;
    setAsking(true);
    setQaError(null);
    try {
      const res = await apiRequest<QAResponse>('/api/qa', {
        method: 'POST',
        body: JSON.stringify({ question }),
      });
      setQaResult(res);
    } catch (err) {
      setQaError(err instanceof Error ? err.message : '问答请求失败');
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Search Bar Section */}
      <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
            关键词与语义混合检索
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
            支持中文/英文关键词匹配、64维/Gemini 向量语义检索与时间范围过滤。
          </p>
        </div>

        <form onSubmit={handleSearch} className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search
              className="h-4 w-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <label htmlFor="intel-search-input" className="sr-only">
              搜索个人情报库
            </label>
            <input
              id="intel-search-input"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="例如：过去一个月关于 RAG 或 Agent 记忆的文章"
              className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 pl-9 pr-3 py-2 text-sm text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-teal-700/40"
            />
          </div>

          <select
            aria-label="检索模式"
            value={mode}
            onChange={(e) => setMode(e.target.value as 'hybrid' | 'keyword' | 'semantic')}
            className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-xs text-neutral-700 dark:text-neutral-200"
          >
            <option value="hybrid">混合检索（推荐）</option>
            <option value="semantic">语义向量检索</option>
            <option value="keyword">精确关键词</option>
          </select>

          <select
            aria-label="时间范围"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-xs text-neutral-700 dark:text-neutral-200"
          >
            <option value={7}>最近 7 天</option>
            <option value={30}>最近 30 天</option>
            <option value={0}>全部时间</option>
          </select>

          <button
            type="submit"
            disabled={searching}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap"
          >
            {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            检索
          </button>
        </form>
      </section>

      {/* Personal Knowledge Base RAG Q&A */}
      <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-4">
        <div className="flex items-start gap-2.5">
          <MessageSquareText className="h-5 w-5 text-teal-700 dark:text-teal-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <h2 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
              个人情报库问答（带引用）
            </h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              仅基于你已采集的本地条目回答问题，并标注出处编号，防止脱离原始信源的幻觉。
            </p>
          </div>
        </div>

        <form onSubmit={handleAsk} className="flex flex-col sm:flex-row gap-2.5">
          <label htmlFor="kb-qa-input" className="sr-only">
            向个人情报库提问
          </label>
          <input
            id="kb-qa-input"
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="例如：最近关于生产级 Agent 和 RAG 有哪些可落地的工程实践？"
            className="flex-1 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3.5 py-2 text-sm text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-teal-700/40"
          />
          <button
            type="submit"
            disabled={asking}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 px-4 py-2 text-xs font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
          >
            {asking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            基于情报库回答
          </button>
        </form>

        {qaError && (
          <p className="text-xs text-red-700 dark:text-red-400">{qaError}</p>
        )}

        {qaResult && (
          <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-[#FAFAF8] dark:bg-neutral-900/60 p-4 space-y-3">
            <div className="text-sm leading-relaxed text-neutral-800 dark:text-neutral-200 whitespace-pre-line">
              {qaResult.answer}
            </div>
            {qaResult.citations.length > 0 && (
              <div className="pt-3 border-t border-neutral-200 dark:border-neutral-800 space-y-1.5">
                <div className="text-xs font-semibold text-neutral-600 dark:text-neutral-400">
                  引用来源
                </div>
                <ul className="space-y-1 text-xs">
                  {qaResult.citations.map((c) => (
                    <li key={c.itemId} className="text-neutral-600 dark:text-neutral-400">
                      <span className="font-mono text-teal-800 dark:text-teal-300 mr-1.5">
                        [{c.index}]
                      </span>
                      <a
                        href={c.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover:underline text-neutral-800 dark:text-neutral-200"
                      >
                        {c.title}
                      </a>
                      <span className="ml-2 text-neutral-400">· {c.sourceName}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Search Results */}
      {hits !== null && (
        <section className="space-y-3">
          <h3 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200 tabular-nums">
            检索结果（{hits.length} 条）
          </h3>
          {hits.length === 0 ? (
            <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-8 text-center text-sm text-neutral-500">
              未找到匹配条目，请尝试缩短关键词或切换为「混合检索」。
            </div>
          ) : (
            <div className="space-y-3">
              {hits.map((h) => (
                <div key={h.item.id} className="space-y-1">
                  <div className="text-xs text-neutral-500 dark:text-neutral-400 px-1 tabular-nums">
                    综合相关度 {h.combinedScore.toFixed(2)} · 词法 {h.keywordScore.toFixed(2)} · 语义{' '}
                    {h.semanticScore.toFixed(2)}
                  </div>
                  <ItemCard
                    item={h.item}
                    onOpen={onOpenItem}
                    onToggleRead={onToggleRead}
                    onToggleSave={onToggleSave}
                    onHide={onHide}
                  />
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
};

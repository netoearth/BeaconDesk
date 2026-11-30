import React from 'react';
import { RefreshCw, SlidersHorizontal } from 'lucide-react';
import type { IntelItem } from '../core/types';
import { ItemCard } from './ItemCard';

export type InboxTab = 'inbox' | 'must_read' | 'saved' | 'all';

interface InboxViewProps {
  items: IntelItem[];
  loading: boolean;
  error: string | null;
  activeTab: InboxTab;
  onTabChange: (tab: InboxTab) => void;
  sortMode: 'score' | 'latest';
  onSortChange: (sort: 'score' | 'latest') => void;
  selectedCategory: string;
  onCategoryChange: (cat: string) => void;
  categories: string[];
  selectedItemId: string | null;
  onOpenItem: (item: IntelItem) => void;
  onToggleRead: (item: IntelItem) => void;
  onToggleSave: (item: IntelItem) => void;
  onHide: (item: IntelItem) => void;
  onRetry: () => void;
  onGoToSources: () => void;
}

export const InboxView: React.FC<InboxViewProps> = ({
  items,
  loading,
  error,
  activeTab,
  onTabChange,
  sortMode,
  onSortChange,
  selectedCategory,
  onCategoryChange,
  categories,
  selectedItemId,
  onOpenItem,
  onToggleRead,
  onToggleSave,
  onHide,
  onRetry,
  onGoToSources,
}) => {
  const tabs: { id: InboxTab; label: string }[] = [
    { id: 'inbox', label: '全部未读' },
    { id: 'must_read', label: '今日必读' },
    { id: 'saved', label: '稍后阅读' },
    { id: 'all', label: '全部条目' },
  ];

  return (
    <div className="space-y-5">
      {/* Filter Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-neutral-200 dark:border-neutral-800">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-neutral-100 dark:bg-neutral-900 overflow-x-auto">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === tab.id
                  ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 shadow-sm'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <label htmlFor="inbox-category-filter" className="sr-only">
            按分类筛选
          </label>
          <select
            id="inbox-category-filter"
            value={selectedCategory}
            onChange={(e) => onCategoryChange(e.target.value)}
            className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1.5 text-xs text-neutral-700 dark:text-neutral-200 focus:outline-none focus:ring-2 focus:ring-teal-700/30"
          >
            <option value="all">全部分类</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => onSortChange(sortMode === 'score' ? 'latest' : 'score')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 whitespace-nowrap shrink-0"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            {sortMode === 'score' ? '推荐分优先' : '最新发布'}
          </button>
        </div>
      </div>

      {/* Loading Skeletons */}
      {loading && (
        <div className="space-y-3" aria-label="加载中">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-3 animate-pulse"
            >
              <div className="h-3 w-48 rounded bg-neutral-200 dark:bg-neutral-800" />
              <div className="h-5 w-3/4 rounded bg-neutral-200 dark:bg-neutral-800" />
              <div className="h-4 w-full rounded bg-neutral-100 dark:bg-neutral-800/70" />
            </div>
          ))}
        </div>
      )}

      {/* Error State */}
      {!loading && error && (
        <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 p-6 text-center space-y-3">
          <p className="text-sm font-medium text-red-800 dark:text-red-300">{error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-4 py-2 text-xs font-medium text-white hover:bg-red-800"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> 重新加载
          </button>
        </div>
      )}

      {/* Empty State */}
      {!loading && !error && items.length === 0 && (
        <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-10 text-center space-y-3">
          <h3 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
            {activeTab === 'inbox'
              ? '当前没有未读条目'
              : activeTab === 'saved'
                ? '稍后阅读列表为空'
                : '当前筛选条件下暂无条目'}
          </h3>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 max-w-md mx-auto">
            你可以切换顶部视图查看历史条目，或前往「信息源」触发同步抓取新内容。
          </p>
          <div className="pt-2 flex items-center justify-center gap-3">
            {selectedCategory !== 'all' && (
              <button
                type="button"
                onClick={() => onCategoryChange('all')}
                className="rounded-lg border border-neutral-200 dark:border-neutral-700 px-4 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800"
              >
                查看全部分类
              </button>
            )}
            <button
              type="button"
              onClick={onGoToSources}
              className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
            >
              管理与同步信息源
            </button>
          </div>
        </div>
      )}

      {/* Feed List */}
      {!loading && !error && items.length > 0 && (
        <div className="space-y-3" data-testid="inbox-list">
          {items.map((item) => (
            <ItemCard
              key={item.id}
              item={item}
              isSelected={item.id === selectedItemId}
              onOpen={onOpenItem}
              onToggleRead={onToggleRead}
              onToggleSave={onToggleSave}
              onHide={onHide}
            />
          ))}
        </div>
      )}
    </div>
  );
};

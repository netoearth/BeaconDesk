import React, { useMemo, useState } from 'react';
import { Calendar, ChevronDown, ChevronRight, Loader2, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { formatDateGroupLabel, isExactDateFilter, toLocalDateKey } from '../core/dateBuckets';
import type { DateBucketFilter, DateBucketSummary, EditorialProfile, IntelItem } from '../core/types';
import { ItemCard } from './ItemCard';

export type InboxTab = 'inbox' | 'must_read' | 'saved' | 'all';

interface InboxViewProps {
  items: IntelItem[];
  totalCount: number;
  hasMore: boolean;
  loadingMore: boolean;
  dateBuckets: DateBucketSummary | null;
  dateFilter: DateBucketFilter;
  onDateFilterChange: (dateFilter: DateBucketFilter) => void;
  onLoadMore: () => void;
  loading: boolean;
  error: string | null;
  activeTab: InboxTab;
  onTabChange: (tab: InboxTab) => void;
  sortMode: 'score' | 'latest';
  onSortChange: (sort: 'score' | 'latest') => void;
  selectedCategory: string;
  onCategoryChange: (cat: string) => void;
  categories: string[];
  profiles?: EditorialProfile[];
  selectedProfileId?: string;
  onProfileChange?: (profileId: string) => void;
  hideFiltered?: boolean;
  onHideFilteredChange?: (hide: boolean) => void;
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
  totalCount,
  hasMore,
  loadingMore,
  dateBuckets,
  dateFilter,
  onDateFilterChange,
  onLoadMore,
  loading,
  error,
  activeTab,
  onTabChange,
  sortMode,
  onSortChange,
  selectedCategory,
  onCategoryChange,
  categories,
  profiles = [],
  selectedProfileId = 'all',
  onProfileChange,
  hideFiltered = false,
  onHideFilteredChange,
  selectedItemId,
  onOpenItem,
  onToggleRead,
  onToggleSave,
  onHide,
  onRetry,
  onGoToSources,
}) => {
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [expandAllGroups, setExpandAllGroups] = useState(false);

  const tabs: { id: InboxTab; label: string }[] = [
    { id: 'inbox', label: '全部未读' },
    { id: 'must_read', label: '今日必读' },
    { id: 'saved', label: '稍后阅读' },
    { id: 'all', label: '全部条目' },
  ];

  const todayKey = dateBuckets?.todayKey || toLocalDateKey(new Date().toISOString());
  const yesterdayKey =
    dateBuckets?.yesterdayKey || toLocalDateKey(new Date(Date.now() - 86_400_000).toISOString());

  // Group items by calendar date for multi-day views so older articles stay cleanly collapsed
  const dateGroups = useMemo(() => {
    const map = new Map<string, IntelItem[]>();
    for (const it of items) {
      const key = toLocalDateKey(it.publishedAt);
      const arr = map.get(key) || [];
      arr.push(it);
      map.set(key, arr);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [items]);

  const shouldUseDateGrouping =
    activeTab !== 'must_read' &&
    dateFilter !== 'today' &&
    dateFilter !== 'yesterday' &&
    !isExactDateFilter(dateFilter) &&
    dateGroups.length > 1;

  const isGroupExpanded = (dateKey: string, idx: number): boolean => {
    if (expandAllGroups) return true;
    if (expandedGroups[dateKey] !== undefined) return expandedGroups[dateKey];
    // Expand today or the newest date group by default; collapse older dates automatically
    return idx === 0 || dateKey === todayKey;
  };

  const toggleGroup = (dateKey: string, currentExpanded: boolean) => {
    setExpandedGroups((prev) => ({ ...prev, [dateKey]: !currentExpanded }));
  };

  const quickBuckets: Array<{ id: DateBucketFilter; label: string; count?: number }> = [
    { id: 'all', label: '全部日期', count: dateBuckets?.all },
    { id: 'today', label: '今日', count: dateBuckets?.today },
    { id: 'yesterday', label: '昨日', count: dateBuckets?.yesterday },
    { id: 'week', label: '近 7 天', count: dateBuckets?.week },
    { id: 'older', label: '更早归档', count: dateBuckets?.older },
  ];

  return (
    <div className="space-y-4">
      {/* Primary Filter Toolbar */}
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

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {profiles.length > 0 && onProfileChange && (
            <>
              <label htmlFor="inbox-profile-filter" className="sr-only">
                按处理模板筛选
              </label>
              <select
                id="inbox-profile-filter"
                value={selectedProfileId}
                onChange={(e) => onProfileChange(e.target.value)}
                className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1.5 text-xs text-neutral-700 dark:text-neutral-200 focus:outline-none focus:ring-2 focus:ring-teal-700/30"
              >
                <option value="all">全部模板</option>
                {profiles
                  .filter((p) => p.enabled)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </>
          )}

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

          {onHideFilteredChange && (
            <button
              type="button"
              onClick={() => onHideFilteredChange(!hideFiltered)}
              aria-pressed={hideFiltered}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                hideFiltered
                  ? 'border-teal-700 bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300'
                  : 'border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800'
              }`}
            >
              {hideFiltered ? '已隐藏低分噪音' : '隐藏低分噪音'}
            </button>
          )}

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

      {/* Date Archive Bar (keeps Inbox fast by slicing and grouping older days) */}
      {activeTab !== 'must_read' && (
        <div
          aria-label="按日期分类"
          className="flex flex-wrap items-center justify-between gap-2.5 text-xs"
        >
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {quickBuckets.map((b) => {
              const active = dateFilter === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onDateFilterChange(b.id)}
                  className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                    active
                      ? 'bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300'
                      : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800/70'
                  }`}
                >
                  {b.label}
                  {typeof b.count === 'number' ? ` (${b.count})` : ''}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {dateBuckets && dateBuckets.days.length > 0 && (
              <div className="inline-flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-neutral-400" aria-hidden="true" />
                <label htmlFor="inbox-exact-date-select" className="sr-only">
                  按日历日期归档筛选
                </label>
                <select
                  id="inbox-exact-date-select"
                  value={isExactDateFilter(dateFilter) ? dateFilter : ''}
                  onChange={(e) => onDateFilterChange(e.target.value || 'all')}
                  className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1 text-xs text-neutral-700 dark:text-neutral-200 tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-700/30"
                >
                  <option value="">按具体日期归档…</option>
                  {dateBuckets.days.map((d) => (
                    <option key={d.date} value={d.date}>
                      {formatDateGroupLabel(d.date, todayKey, yesterdayKey)}（{d.total} 条）
                    </option>
                  ))}
                </select>
              </div>
            )}

            {shouldUseDateGrouping && (
              <button
                type="button"
                onClick={() => setExpandAllGroups((v) => !v)}
                className="text-xs text-neutral-500 dark:text-neutral-400 hover:text-teal-700 dark:hover:text-teal-300 whitespace-nowrap px-1.5 py-1"
              >
                {expandAllGroups ? '仅展开最新日期' : '展开全部日期'}
              </button>
            )}
          </div>
        </div>
      )}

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
            {dateFilter !== 'all'
              ? '当前日期范围内暂无匹配条目'
              : activeTab === 'inbox'
                ? '当前没有未读条目'
                : activeTab === 'saved'
                  ? '稍后阅读列表为空'
                  : '当前筛选条件下暂无条目'}
          </h3>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 max-w-md mx-auto">
            你可以切换上方日期归档或「全部条目」查看历史情报，或前往「信息源」触发同步抓取新内容。
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            {dateFilter !== 'all' && (
              <button
                type="button"
                onClick={() => onDateFilterChange('all')}
                className="rounded-lg border border-neutral-200 dark:border-neutral-700 px-4 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800"
              >
                查看全部日期
              </button>
            )}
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

      {/* Feed List: Date-Grouped when showing multi-day backlog, Flat when single-day/must_read */}
      {!loading && !error && items.length > 0 && (
        <div className="space-y-4" data-testid="inbox-list">
          {shouldUseDateGrouping ? (
            dateGroups.map(([dateKey, groupItems], idx) => {
              const expanded = isGroupExpanded(dateKey, idx);
              const unreadInGroup = groupItems.filter((g) => !g.read).length;
              return (
                <section key={dateKey} className="space-y-2.5" data-testid={`date-group-${dateKey}`}>
                  <button
                    type="button"
                    onClick={() => toggleGroup(dateKey, expanded)}
                    aria-expanded={expanded}
                    className="w-full flex items-center justify-between gap-3 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] px-3.5 py-2 text-left hover:border-neutral-300 dark:hover:border-neutral-700 transition-colors"
                  >
                    <span className="inline-flex items-center gap-2 text-xs font-semibold text-neutral-800 dark:text-neutral-200 tabular-nums">
                      {expanded ? (
                        <ChevronDown className="h-3.5 w-3.5 text-neutral-400" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-neutral-400" aria-hidden="true" />
                      )}
                      {formatDateGroupLabel(dateKey, todayKey, yesterdayKey)}
                    </span>
                    <span className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                      {groupItems.length} 条{unreadInGroup > 0 ? ` · 未读 ${unreadInGroup}` : ''}
                      {!expanded ? ' · 点击展开' : ''}
                    </span>
                  </button>

                  {expanded && (
                    <div className="space-y-3">
                      {groupItems.map((item) => (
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
                </section>
              );
            })
          ) : (
            <div className="space-y-3">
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

          {/* Pagination Control */}
          {(hasMore || totalCount > items.length) && (
            <div className="pt-2 flex items-center justify-center">
              <button
                type="button"
                onClick={onLoadMore}
                disabled={loadingMore}
                className="inline-flex items-center gap-2 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#181B1F] px-5 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 disabled:opacity-50 tabular-nums"
              >
                {loadingMore ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    加载更多历史情报...
                  </>
                ) : (
                  `加载更多（已显示 ${items.length} / ${totalCount} 条）`
                )}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

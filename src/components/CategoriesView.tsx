import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Edit3, Loader2, Plus, Sparkles, Trash2, X } from 'lucide-react';
import type {
  AutoOrganizeResult,
  CategoryStats,
  EditorialProfile,
  IntelItem,
  IntelSource,
  InterestProfile,
} from '../core/types';
import { apiRequest } from '../utils/api';
import { ItemCard } from './ItemCard';
import { ProfilesManager } from './ProfilesManager';

interface CategoriesViewProps {
  sources: IntelSource[];
  categories: string[];
  categoryStats: Record<string, CategoryStats>;
  profile: InterestProfile;
  profiles?: EditorialProfile[];
  onRefresh: () => Promise<void>;
  onUpdateTrackedTopics: (topics: string[]) => Promise<void>;
  onOpenItem: (item: IntelItem) => void;
  onToggleRead: (item: IntelItem) => void;
  onToggleSave: (item: IntelItem) => void;
  onHide: (item: IntelItem) => void;
}

const CAT_PAGE_SIZE = 30;

export const CategoriesView: React.FC<CategoriesViewProps> = ({
  sources,
  categories,
  categoryStats,
  profile,
  profiles = [],
  onRefresh,
  onUpdateTrackedTopics,
  onOpenItem,
  onToggleRead,
  onToggleSave,
  onHide,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'categories' | 'profiles'>('categories');
  const [selectedCategory, setSelectedCategory] = useState<string>(categories[0] || 'AI/大模型');
  const [selectedTopic, setSelectedTopic] = useState<string | null>(null);
  const [newTopic, setNewTopic] = useState('');

  // Paginated category/topic items state
  const [categoryItems, setCategoryItems] = useState<IntelItem[]>([]);
  const [categoryItemsTotal, setCategoryItemsTotal] = useState(0);
  const [categoryHasMore, setCategoryHasMore] = useState(false);
  const [loadingCategoryItems, setLoadingCategoryItems] = useState(false);
  const [loadingMoreCategoryItems, setLoadingMoreCategoryItems] = useState(false);
  const categoryItemsLenRef = useRef(0);

  // Category CRUD State
  const [newCategoryName, setNewCategoryName] = useState('');
  const [addingCategory, setAddingCategory] = useState(false);
  const [editingCategory, setEditingCategory] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deletingCategory, setDeletingCategory] = useState<string | null>(null);
  const [categoryMsg, setCategoryMsg] = useState<string | null>(null);
  const [categoryError, setCategoryError] = useState<string | null>(null);

  // AI Auto-Organize State
  const [allowNewCategories, setAllowNewCategories] = useState(true);
  const [autoUpdateTopics, setAutoUpdateTopics] = useState(true);
  const [organizing, setOrganizing] = useState(false);
  const [organizeResult, setOrganizeResult] = useState<AutoOrganizeResult | null>(null);

  const effectiveSelectedCategory = categories.includes(selectedCategory)
    ? selectedCategory
    : categories[0] || '其他';

  useEffect(() => {
    categoryItemsLenRef.current = categoryItems.length;
  }, [categoryItems.length]);

  const loadCategoryItems = useCallback(
    async (append = false) => {
      if (append) {
        setLoadingMoreCategoryItems(true);
      } else {
        setLoadingCategoryItems(true);
      }
      try {
        const offset = append ? categoryItemsLenRef.current : 0;
        const params = new URLSearchParams({
          view: 'all',
          sort: 'score',
          limit: String(CAT_PAGE_SIZE),
          offset: String(offset),
        });
        if (selectedTopic) {
          params.set('topic', selectedTopic);
        } else {
          params.set('category', effectiveSelectedCategory);
        }
        const res = await apiRequest<{
          items: IntelItem[];
          total?: number;
          hasMore?: boolean;
        }>(`/api/items?${params.toString()}`);

        if (append) {
          setCategoryItems((prev) => {
            const seen = new Set(prev.map((p) => p.id));
            const next = [...prev];
            for (const it of res.items) {
              if (!seen.has(it.id)) {
                next.push(it);
                seen.add(it.id);
              }
            }
            return next;
          });
        } else {
          setCategoryItems(res.items);
        }
        setCategoryItemsTotal(typeof res.total === 'number' ? res.total : res.items.length);
        setCategoryHasMore(Boolean(res.hasMore));
      } catch {
        if (!append) {
          setCategoryItems([]);
          setCategoryItemsTotal(0);
          setCategoryHasMore(false);
        }
      } finally {
        if (append) {
          setLoadingMoreCategoryItems(false);
        } else {
          setLoadingCategoryItems(false);
        }
      }
    },
    [selectedTopic, effectiveSelectedCategory]
  );

  useEffect(() => {
    void loadCategoryItems(false);
  }, [loadCategoryItems]);

  const catCards = categories.map((cat) => {
    const stat = categoryStats[cat];
    if (stat) {
      return { name: cat, total: stat.total, unread: stat.unread, sourceCount: stat.sourceCount };
    }
    const matchingSources = sources.filter((s) => s.category === cat);
    return {
      name: cat,
      total: 0,
      unread: 0,
      sourceCount: matchingSources.length,
    };
  });

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    setCategoryError(null);
    setCategoryMsg(null);
    setAddingCategory(true);
    try {
      const res = await apiRequest<{ categories: string[]; created: boolean; name: string }>(
        '/api/categories',
        {
          method: 'POST',
          body: JSON.stringify({ name: trimmed }),
        }
      );
      setNewCategoryName('');
      setSelectedCategory(res.name);
      setSelectedTopic(null);
      setCategoryMsg(res.created ? `已新增类别「${res.name}」` : `类别「${res.name}」已存在`);
      await onRefresh();
    } catch (err) {
      setCategoryError(err instanceof Error ? err.message : '新增类别失败');
    } finally {
      setAddingCategory(false);
    }
  };

  const handleSaveRename = async (oldName: string) => {
    const nextName = renameValue.trim();
    if (!nextName || nextName === oldName) {
      setEditingCategory(null);
      return;
    }
    setCategoryError(null);
    setCategoryMsg(null);
    try {
      await apiRequest<{ categories: string[] }>('/api/categories', {
        method: 'PATCH',
        body: JSON.stringify({ oldName, newName: nextName }),
      });
      setEditingCategory(null);
      if (selectedCategory === oldName) setSelectedCategory(nextName);
      setCategoryMsg(`已将类别「${oldName}」重命名为「${nextName}」并同步更新相关源与条目`);
      await onRefresh();
    } catch (err) {
      setCategoryError(err instanceof Error ? err.message : '重命名类别失败');
    }
  };

  const handleConfirmDeleteCategory = async (name: string) => {
    setCategoryError(null);
    setCategoryMsg(null);
    try {
      await apiRequest<{ categories: string[] }>('/api/categories/delete', {
        method: 'POST',
        body: JSON.stringify({ name, fallbackCategory: '其他' }),
      });
      setDeletingCategory(null);
      if (selectedCategory === name) setSelectedCategory('其他');
      setCategoryMsg(`已删除类别「${name}」，原关联信息源与条目已归入「其他」`);
      await onRefresh();
    } catch (err) {
      setCategoryError(err instanceof Error ? err.message : '删除类别失败');
    }
  };

  const handleAutoOrganize = async () => {
    setOrganizing(true);
    setCategoryError(null);
    setCategoryMsg(null);
    try {
      const res = await apiRequest<{ result: AutoOrganizeResult }>('/api/categories/auto-organize', {
        method: 'POST',
        body: JSON.stringify({
          allowNewCategories,
          autoUpdateTopics,
        }),
      });
      setOrganizeResult(res.result);
      await onRefresh();
      await loadCategoryItems(false);
    } catch (err) {
      setCategoryError(err instanceof Error ? err.message : 'AI 自动整理失败');
    } finally {
      setOrganizing(false);
    }
  };

  const handleAddTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTopic.trim();
    if (!trimmed || profile.trackedTopics.includes(trimmed)) return;
    await onUpdateTrackedTopics([...profile.trackedTopics, trimmed]);
    setNewTopic('');
  };

  const handleRemoveTopic = async (topic: string) => {
    await onUpdateTrackedTopics(profile.trackedTopics.filter((t) => t !== topic));
    if (selectedTopic === topic) setSelectedTopic(null);
  };

  return (
    <div className="space-y-6">
      {/* Segmented Sub-navigation: Categories vs Editorial Profiles */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-neutral-200 dark:border-neutral-800">
        <div
          role="tablist"
          aria-label="分类与处理模板切换"
          className="inline-flex items-center gap-1 p-1 rounded-lg bg-neutral-100 dark:bg-neutral-900"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'categories'}
            onClick={() => setActiveSubTab('categories')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeSubTab === 'categories'
                ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 shadow-sm'
                : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-200'
            }`}
          >
            分类与追踪主题（{categories.length}）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'profiles'}
            onClick={() => setActiveSubTab('profiles')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeSubTab === 'profiles'
                ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 shadow-sm'
                : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-200'
            }`}
          >
            AI 处理模板 Profiles（{profiles.length}）
          </button>
        </div>
        <span className="text-xs text-neutral-500 dark:text-neutral-400">
          {activeSubTab === 'profiles'
            ? '按场景自定义 0–10 评分标尺、筛选阈值与简报配额'
            : '管理情报类别与长期追踪关键词'}
        </span>
      </div>

      {activeSubTab === 'profiles' ? (
        <ProfilesManager profiles={profiles} categories={categories} onRefresh={onRefresh} />
      ) : (
        <>
          {/* AI Automated Categorization & Topic Discovery Banner */}
          <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              AI 智能分类与主题自动化
            </h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              调用大模型自动对订阅源和情报归类、发现合适的新类别并提炼长期追踪主题（未配置密钥时自动降级本地规则）。
            </p>
          </div>

          <button
            type="button"
            onClick={handleAutoOrganize}
            disabled={organizing}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {organizing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {organizing ? 'AI 正在分析整理...' : 'AI 自动整理分类与主题'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-5 text-xs text-neutral-700 dark:text-neutral-300">
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={allowNewCategories}
              onChange={(e) => setAllowNewCategories(e.target.checked)}
              className="h-3.5 w-3.5 accent-teal-700"
            />
            允许 AI 在现有分类不贴切时自动增加新类别
          </label>
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={autoUpdateTopics}
              onChange={(e) => setAutoUpdateTopics(e.target.checked)}
              className="h-3.5 w-3.5 accent-teal-700"
            />
            自动提炼高频关键词加入长期追踪主题
          </label>
        </div>

        {organizeResult && (
          <div
            role="status"
            className="rounded-lg border border-teal-200 dark:border-teal-900 bg-teal-50/60 dark:bg-teal-950/30 px-3.5 py-2.5 text-xs text-teal-900 dark:text-teal-200 space-y-1"
          >
            <div className="font-medium">{organizeResult.summary}</div>
            <div className="text-[11px] opacity-80">
              执行引擎：{organizeResult.usedAi ? `LLM (${organizeResult.modelUsed})` : '本地启发式规则引擎'}
              {typeof organizeResult.batchesProcessed === 'number' && organizeResult.batchesProcessed > 1
                ? ` · 分 ${organizeResult.batchesProcessed} 批处理`
                : ''}
            </div>
          </div>
        )}
      </section>

      {/* Category CRUD Section */}
      <section className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
            情报类别管理（{categories.length}）
          </h2>
          <form onSubmit={handleAddCategory} className="flex items-center gap-2">
            <label htmlFor="new-category-input" className="sr-only">
              新增类别名称
            </label>
            <input
              id="new-category-input"
              type="text"
              value={newCategoryName}
              onChange={(e) => setNewCategoryName(e.target.value)}
              placeholder="新增类别，如 具身智能"
              className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-1.5 text-xs text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-teal-700/40"
            />
            <button
              type="submit"
              disabled={addingCategory || !newCategoryName.trim()}
              className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-800 dark:text-neutral-100 hover:bg-neutral-50 dark:hover:bg-neutral-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> 新增类别
            </button>
          </form>
        </div>

        {(categoryMsg || categoryError) && (
          <div
            role={categoryError ? 'alert' : 'status'}
            className={`rounded-lg border px-3.5 py-2 text-xs ${
              categoryError
                ? 'border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] text-neutral-700 dark:text-neutral-200'
            }`}
          >
            {categoryError || categoryMsg}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {catCards.map((c) => {
            const active = !selectedTopic && effectiveSelectedCategory === c.name;
            const isEditing = editingCategory === c.name;
            const isConfirmDelete = deletingCategory === c.name;
            return (
              <div
                key={c.name}
                data-testid={`category-card-${c.name}`}
                className={`rounded-xl border p-4 transition-colors space-y-2 ${
                  active
                    ? 'border-teal-700 bg-teal-50/40 dark:bg-teal-950/30'
                    : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F]'
                }`}
              >
                {isEditing ? (
                  <div className="flex items-center gap-1.5">
                    <label htmlFor={`rename-cat-${c.name}`} className="sr-only">
                      重命名类别 {c.name}
                    </label>
                    <input
                      id={`rename-cat-${c.name}`}
                      type="text"
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      className="w-full rounded border border-teal-600 bg-white dark:bg-neutral-900 px-2 py-1 text-xs text-neutral-900 dark:text-neutral-100"
                    />
                    <button
                      type="button"
                      onClick={() => handleSaveRename(c.name)}
                      aria-label={`确认重命名「${c.name}」`}
                      className="rounded bg-teal-700 p-1 text-white hover:bg-teal-800"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingCategory(null)}
                      aria-label="取消重命名"
                      className="rounded border border-neutral-300 dark:border-neutral-700 p-1 text-neutral-600 dark:text-neutral-300"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTopic(null);
                        setSelectedCategory(c.name);
                      }}
                      className="text-left min-w-0 flex-1"
                    >
                      <div className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 truncate">
                        {c.name}
                      </div>
                      <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                        未读 {c.unread} · 条目 {c.total} · 源 {c.sourceCount}
                      </div>
                    </button>

                    {c.name !== '其他' && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingCategory(c.name);
                            setRenameValue(c.name);
                            setDeletingCategory(null);
                          }}
                          aria-label={`重命名类别「${c.name}」`}
                          className="rounded p-1 text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                        >
                          <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeletingCategory(isConfirmDelete ? null : c.name);
                            setEditingCategory(null);
                          }}
                          aria-label={`删除类别「${c.name}」`}
                          className="rounded p-1 text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {isConfirmDelete && (
                  <div className="pt-2 border-t border-neutral-100 dark:border-neutral-800 flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-red-700 dark:text-red-400">删后归入「其他」？</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleConfirmDeleteCategory(c.name)}
                        className="rounded bg-red-700 px-2 py-0.5 text-white font-medium hover:bg-red-800"
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingCategory(null)}
                        className="rounded border border-neutral-300 dark:border-neutral-700 px-2 py-0.5 text-neutral-600 dark:text-neutral-300"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Tracked Topics Manager */}
      <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              长期追踪主题（{profile.trackedTopics.length}）
            </h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              命中追踪主题的情报将在排序公式中获得额外匹配加权，点击下方主题即可筛选。
            </p>
          </div>
          <form onSubmit={handleAddTopic} className="flex items-center gap-2">
            <label htmlFor="new-tracked-topic" className="sr-only">
              新增追踪主题
            </label>
            <input
              id="new-tracked-topic"
              type="text"
              value={newTopic}
              onChange={(e) => setNewTopic(e.target.value)}
              placeholder="新增主题，如 MCP"
              className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-1.5 text-xs text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-teal-700/40"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> 添加追踪
            </button>
          </form>
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          {profile.trackedTopics.map((topic) => {
            const active = selectedTopic === topic;
            return (
              <div
                key={topic}
                className={`inline-flex items-center rounded-lg border text-xs ${
                  active
                    ? 'border-teal-700 bg-teal-700 text-white'
                    : 'border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 text-neutral-700 dark:text-neutral-300'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedTopic(active ? null : topic)}
                  className="px-3 py-1.5 font-medium whitespace-nowrap"
                >
                  {topic}
                </button>
                <button
                  type="button"
                  onClick={() => handleRemoveTopic(topic)}
                  aria-label={`移除追踪主题「${topic}」`}
                  className="pr-2.5 pl-1 py-1.5 opacity-70 hover:opacity-100"
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Filtered Items */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
            {selectedTopic ? `主题追踪：${selectedTopic}` : `分类：${effectiveSelectedCategory}`}
            <span className="ml-2 text-xs font-normal text-neutral-500 tabular-nums">
              （{categoryItemsTotal} 条{categoryItems.length < categoryItemsTotal ? `，已加载 ${categoryItems.length}` : ''}）
            </span>
          </h3>
          {selectedTopic && (
            <button
              type="button"
              onClick={() => setSelectedTopic(null)}
              className="text-xs text-teal-700 dark:text-teal-400 hover:underline"
            >
              返回分类视图
            </button>
          )}
        </div>

        {loadingCategoryItems && categoryItems.length === 0 ? (
          <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-8 text-center text-sm text-neutral-500 flex items-center justify-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            正在加载分类条目...
          </div>
        ) : categoryItems.length === 0 ? (
          <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-8 text-center text-sm text-neutral-500">
            该分类或主题下暂无条目。
          </div>
        ) : (
          <div className="space-y-3">
            {categoryItems.map((item) => (
              <ItemCard
                key={item.id}
                item={item}
                onOpen={onOpenItem}
                onToggleRead={(it) => {
                  onToggleRead(it);
                  setCategoryItems((prev) =>
                    prev.map((curr) => (curr.id === it.id ? { ...curr, read: !curr.read } : curr))
                  );
                }}
                onToggleSave={(it) => {
                  onToggleSave(it);
                  setCategoryItems((prev) =>
                    prev.map((curr) => (curr.id === it.id ? { ...curr, saved: !curr.saved } : curr))
                  );
                }}
                onHide={(it) => {
                  onHide(it);
                  setCategoryItems((prev) => prev.filter((curr) => curr.id !== it.id));
                  setCategoryItemsTotal((t) => Math.max(0, t - 1));
                }}
              />
            ))}

            {categoryHasMore && (
              <div className="pt-1 flex justify-center">
                <button
                  type="button"
                  onClick={() => loadCategoryItems(true)}
                  disabled={loadingMoreCategoryItems}
                  className="inline-flex items-center gap-2 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#181B1F] px-5 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 disabled:opacity-60 transition-colors"
                >
                  {loadingMoreCategoryItems && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  加载更多条目（剩余 {Math.max(0, categoryItemsTotal - categoryItems.length)} 条）
                </button>
              </div>
            )}
          </div>
        )}
      </section>
        </>
      )}
    </div>
  );
};

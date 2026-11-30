import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { IntelItem, InterestProfile } from '../core/types';
import { ItemCard } from './ItemCard';

interface CategoriesViewProps {
  items: IntelItem[];
  profile: InterestProfile;
  onUpdateTrackedTopics: (topics: string[]) => Promise<void>;
  onOpenItem: (item: IntelItem) => void;
  onToggleRead: (item: IntelItem) => void;
  onToggleSave: (item: IntelItem) => void;
  onHide: (item: IntelItem) => void;
}

const PRESET_CATEGORIES = [
  'AI/大模型',
  'IT/编程',
  '财经/投资',
  '网络安全',
  '产品/设计',
  '科技产业',
  '国际/政策',
  '其他',
];

export const CategoriesView: React.FC<CategoriesViewProps> = ({
  items,
  profile,
  onUpdateTrackedTopics,
  onOpenItem,
  onToggleRead,
  onToggleSave,
  onHide,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>('AI/大模型');
  const [selectedTopic, setSelectedTopic] = useState<string | null>(null);
  const [newTopic, setNewTopic] = useState('');

  const catCounts = PRESET_CATEGORIES.map((cat) => {
    const matching = items.filter((i) => !i.hidden && i.primaryCategory === cat);
    const unread = matching.filter((i) => !i.read).length;
    return { name: cat, total: matching.length, unread };
  }).filter((c) => c.total > 0 || ['AI/大模型', 'IT/编程', '财经/投资', '网络安全'].includes(c.name));

  const filteredItems = items.filter((i) => {
    if (i.hidden) return false;
    if (selectedTopic) {
      const tl = selectedTopic.toLowerCase();
      return (
        i.topics.some((t) => t.toLowerCase().includes(tl)) ||
        i.title.toLowerCase().includes(tl) ||
        i.summary.toLowerCase().includes(tl)
      );
    }
    return i.primaryCategory === selectedCategory;
  });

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
      {/* Category Grid */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
          分类聚合
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {catCounts.map((c) => {
            const active = !selectedTopic && selectedCategory === c.name;
            return (
              <button
                key={c.name}
                type="button"
                onClick={() => {
                  setSelectedTopic(null);
                  setSelectedCategory(c.name);
                }}
                className={`text-left rounded-xl border p-4 transition-colors ${
                  active
                    ? 'border-teal-700 bg-teal-50/40 dark:bg-teal-950/30'
                    : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] hover:border-neutral-300 dark:hover:border-neutral-700'
                }`}
              >
                <div className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                  {c.name}
                </div>
                <div className="mt-1.5 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                  未读 {c.unread} · 共 {c.total} 条
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Tracked Topics Manager */}
      <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              长期追踪主题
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
            {selectedTopic ? `主题追踪：${selectedTopic}` : `分类：${selectedCategory}`}
            <span className="ml-2 text-xs font-normal text-neutral-500 tabular-nums">
              （{filteredItems.length} 条）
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

        {filteredItems.length === 0 ? (
          <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-8 text-center text-sm text-neutral-500">
            该分类或主题下暂无条目。
          </div>
        ) : (
          <div className="space-y-3">
            {filteredItems.map((item) => (
              <ItemCard
                key={item.id}
                item={item}
                onOpen={onOpenItem}
                onToggleRead={onToggleRead}
                onToggleSave={onToggleSave}
                onHide={onHide}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

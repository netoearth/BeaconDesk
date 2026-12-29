import React, { useState } from 'react';
import { Check, Edit3, Loader2, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type { EditorialProfile, SourceType } from '../core/types';
import { apiRequest } from '../utils/api';

interface ProfilesManagerProps {
  profiles: EditorialProfile[];
  categories: string[];
  onRefresh: () => Promise<void>;
}

const ALL_SOURCE_TYPES: Array<{ id: SourceType; label: string }> = [
  { id: 'rss', label: 'RSS' },
  { id: 'news_site', label: '新闻站' },
  { id: 'github', label: 'GitHub' },
  { id: 'reddit', label: 'Reddit' },
  { id: 'youtube', label: 'YouTube' },
  { id: 'x', label: 'X' },
  { id: 'telegram', label: 'Telegram' },
  { id: 'email', label: 'Email' },
  { id: 'feedly', label: 'Feedly' },
];

interface DraftProfile {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  matchCategories: string;
  matchKeywords: string;
  matchSourceTypes: SourceType[];
  minScoreThreshold: number;
  digestQuota: number;
  scoringRubric: string;
  enrichmentGuidance: string;
  outputSections: string;
}

function toDraft(p: EditorialProfile): DraftProfile {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    enabled: p.enabled,
    matchCategories: p.matchCategories.join(', '),
    matchKeywords: p.matchKeywords.join(', '),
    matchSourceTypes: [...(p.matchSourceTypes ?? [])],
    minScoreThreshold: p.minScoreThreshold,
    digestQuota: p.digestQuota,
    scoringRubric: p.scoringRubric,
    enrichmentGuidance: p.enrichmentGuidance,
    outputSections: p.outputSections.join(', '),
  };
}

function emptyDraft(): DraftProfile {
  return {
    id: '',
    name: '',
    description: '',
    enabled: true,
    matchCategories: '',
    matchKeywords: '',
    matchSourceTypes: [],
    minScoreThreshold: 6.5,
    digestQuota: 5,
    scoringRubric: '优先筛选一手发布、数据详实或具备长期复利价值的洞察；过滤重复搬运与标题党。',
    enrichmentGuidance: '提炼核心事实、背景影响及可执行的观察结论。',
    outputSections: '核心事实, 关键影响, 后续跟踪',
  };
}

function splitList(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export const ProfilesManager: React.FC<ProfilesManagerProps> = ({
  profiles,
  categories,
  onRefresh,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<DraftProfile>(emptyDraft());
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const startEdit = (p: EditorialProfile) => {
    setCreating(false);
    setConfirmDeleteId(null);
    setEditingId(p.id);
    setDraft(toDraft(p));
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const startCreate = () => {
    setEditingId(null);
    setConfirmDeleteId(null);
    setCreating(true);
    setDraft(emptyDraft());
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setCreating(false);
    setErrorMsg(null);
  };

  const toggleSourceType = (st: SourceType) => {
    setDraft((prev) => ({
      ...prev,
      matchSourceTypes: prev.matchSourceTypes.includes(st)
        ? prev.matchSourceTypes.filter((x) => x !== st)
        : [...prev.matchSourceTypes, st],
    }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim()) {
      setErrorMsg('请填写处理模板名称');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const payload: Partial<EditorialProfile> = {
        id: draft.id.trim() || `custom-${Date.now().toString(36)}`,
        name: draft.name.trim(),
        description: draft.description.trim(),
        enabled: draft.enabled,
        matchCategories: splitList(draft.matchCategories),
        matchKeywords: splitList(draft.matchKeywords),
        matchSourceTypes: draft.matchSourceTypes,
        minScoreThreshold: Number(draft.minScoreThreshold),
        digestQuota: Number(draft.digestQuota),
        scoringRubric: draft.scoringRubric.trim(),
        enrichmentGuidance: draft.enrichmentGuidance.trim(),
        outputSections: splitList(draft.outputSections),
      };
      await apiRequest<{ profiles: EditorialProfile[] }>('/api/profiles', {
        method: 'POST',
        body: JSON.stringify({ profile: payload }),
      });
      setStatusMsg(creating ? `已创建自定义模板「${payload.name}」` : `已保存模板「${payload.name}」`);
      setEditingId(null);
      setCreating(false);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存处理模板失败');
    } finally {
      setSaving(false);
    }
  };

  const handleQuickToggle = async (p: EditorialProfile) => {
    setErrorMsg(null);
    try {
      await apiRequest<{ profiles: EditorialProfile[] }>('/api/profiles', {
        method: 'POST',
        body: JSON.stringify({ profile: { ...p, enabled: !p.enabled } }),
      });
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '更新状态失败');
    }
  };

  const handleDelete = async (id: string, name: string) => {
    setErrorMsg(null);
    try {
      await apiRequest<{ profiles: EditorialProfile[] }>(`/api/profiles/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      setConfirmDeleteId(null);
      setStatusMsg(`已删除自定义模板「${name}」`);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '删除模板失败');
    }
  };

  const handleResetDefaults = async () => {
    setResetting(true);
    setErrorMsg(null);
    try {
      await apiRequest<{ profiles: EditorialProfile[] }>('/api/profiles/reset', {
        method: 'POST',
      });
      setEditingId(null);
      setCreating(false);
      setStatusMsg('已恢复默认内置 Editorial Profiles');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '恢复默认失败');
    } finally {
      setResetting(false);
    }
  };

  const renderForm = () => (
    <form
      onSubmit={handleSave}
      data-testid="profile-editor-form"
      className="rounded-xl border border-teal-700/40 dark:border-teal-500/40 bg-white dark:bg-[#181B1F] p-5 space-y-4"
    >
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-neutral-100 dark:border-neutral-800">
        <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
          {creating ? '新建自定义 AI 处理模板' : `编辑模板：${draft.name}`}
        </h3>
        <button
          type="button"
          onClick={cancelEdit}
          aria-label="取消编辑"
          className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 text-xs">
        <div className="space-y-1">
          <label htmlFor="profile-name" className="block font-medium text-neutral-700 dark:text-neutral-300">
            模板名称
          </label>
          <input
            id="profile-name"
            type="text"
            required
            value={draft.name}
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
            placeholder="例如：硬核芯片与具身智能"
            className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-neutral-900 dark:text-neutral-100"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="profile-desc" className="block font-medium text-neutral-700 dark:text-neutral-300">
            适用场景说明
          </label>
          <input
            id="profile-desc"
            type="text"
            value={draft.description}
            onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
            placeholder="一句话描述该模板面向哪类情报"
            className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-neutral-900 dark:text-neutral-100"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="profile-cats" className="block font-medium text-neutral-700 dark:text-neutral-300">
            匹配分类（逗号分隔，现有：{categories.slice(0, 5).join(' / ')}）
          </label>
          <input
            id="profile-cats"
            type="text"
            value={draft.matchCategories}
            onChange={(e) => setDraft((d) => ({ ...d, matchCategories: e.target.value }))}
            placeholder="AI/大模型, 科技产业"
            className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-neutral-900 dark:text-neutral-100"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="profile-kws" className="block font-medium text-neutral-700 dark:text-neutral-300">
            路由关键词（逗号分隔）
          </label>
          <input
            id="profile-kws"
            type="text"
            value={draft.matchKeywords}
            onChange={(e) => setDraft((d) => ({ ...d, matchKeywords: e.target.value }))}
            placeholder="benchmark, release, 开源, 论文"
            className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-neutral-900 dark:text-neutral-100"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="profile-threshold" className="block font-medium text-neutral-700 dark:text-neutral-300">
            Stage-1 准入阈值（0–10 分，低于此分自动过滤噪音）
          </label>
          <div className="flex items-center gap-3">
            <input
              id="profile-threshold"
              type="number"
              min={0}
              max={10}
              step={0.5}
              value={draft.minScoreThreshold}
              onChange={(e) => setDraft((d) => ({ ...d, minScoreThreshold: Number(e.target.value) }))}
              className="w-24 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 font-mono tabular-nums text-neutral-900 dark:text-neutral-100"
            />
            <span className="text-neutral-500 dark:text-neutral-400">推荐 6.0–7.5，仅高分条目进入精炼</span>
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="profile-quota" className="block font-medium text-neutral-700 dark:text-neutral-300">
            每日简报配额上限（条/日）
          </label>
          <div className="flex items-center gap-3">
            <input
              id="profile-quota"
              type="number"
              min={1}
              max={20}
              step={1}
              value={draft.digestQuota}
              onChange={(e) => setDraft((d) => ({ ...d, digestQuota: Number(e.target.value) }))}
              className="w-24 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 font-mono tabular-nums text-neutral-900 dark:text-neutral-100"
            />
            <span className="text-neutral-500 dark:text-neutral-400">防止单一高产源霸榜每日简报</span>
          </div>
        </div>
      </div>

      <div className="space-y-1.5 text-xs">
        <div className="font-medium text-neutral-700 dark:text-neutral-300">
          限定来源类型（留空表示不限来源类型）
        </div>
        <div className="flex flex-wrap gap-2">
          {ALL_SOURCE_TYPES.map((st) => {
            const checked = draft.matchSourceTypes.includes(st.id);
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => toggleSourceType(st.id)}
                className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  checked
                    ? 'border-teal-700 bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300'
                    : 'border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-400 hover:bg-neutral-50 dark:hover:bg-neutral-800'
                }`}
              >
                {st.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-3 text-xs">
        <div className="space-y-1">
          <label htmlFor="profile-rubric" className="block font-medium text-neutral-700 dark:text-neutral-300">
            Stage-1 评分准则（Scoring Rubric）
          </label>
          <textarea
            id="profile-rubric"
            rows={2}
            value={draft.scoringRubric}
            onChange={(e) => setDraft((d) => ({ ...d, scoringRubric: e.target.value }))}
            className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-neutral-900 dark:text-neutral-100"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="profile-guidance" className="block font-medium text-neutral-700 dark:text-neutral-300">
            Stage-2 深度提炼指引（Enrichment Guidance）
          </label>
          <textarea
            id="profile-guidance"
            rows={2}
            value={draft.enrichmentGuidance}
            onChange={(e) => setDraft((d) => ({ ...d, enrichmentGuidance: e.target.value }))}
            className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-neutral-900 dark:text-neutral-100"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="profile-sections" className="block font-medium text-neutral-700 dark:text-neutral-300">
            输出要点维度（逗号分隔）
          </label>
          <input
            id="profile-sections"
            type="text"
            value={draft.outputSections}
            onChange={(e) => setDraft((d) => ({ ...d, outputSections: e.target.value }))}
            className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-neutral-900 dark:text-neutral-100"
          />
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 pt-2">
        <button
          type="button"
          onClick={cancelEdit}
          className="rounded-lg border border-neutral-200 dark:border-neutral-700 px-3.5 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 whitespace-nowrap"
        >
          取消
        </button>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Check className="h-3.5 w-3.5" aria-hidden="true" />}
          保存模板
        </button>
      </div>
    </form>
  );

  return (
    <div className="space-y-5" data-testid="profiles-manager">
      <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
            AI 场景化处理模板（Editorial Profiles）
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
            不同领域内容自动路由到专属评分标准、准入阈值与简报配额，告别“一刀切”提示词。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleResetDefaults}
            disabled={resetting}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {resetting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
            恢复默认
          </button>
          <button
            type="button"
            onClick={startCreate}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            新建模板
          </button>
        </div>
      </section>

      {(statusMsg || errorMsg) && (
        <div
          role={errorMsg ? 'alert' : 'status'}
          className={`rounded-lg border px-4 py-2.5 text-xs ${
            errorMsg
              ? 'border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-red-700 dark:text-red-300'
              : 'border-teal-200 dark:border-teal-900 bg-teal-50/60 dark:bg-teal-950/30 text-teal-900 dark:text-teal-200'
          }`}
        >
          {errorMsg || statusMsg}
        </div>
      )}

      {creating && renderForm()}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {profiles.map((p) => {
          const isEditing = editingId === p.id;
          if (isEditing) {
            return (
              <div key={p.id} className="md:col-span-2">
                {renderForm()}
              </div>
            );
          }

          return (
            <article
              key={p.id}
              data-testid={`profile-card-${p.id}`}
              className={`rounded-xl border p-5 space-y-3 transition-colors ${
                p.enabled
                  ? 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F]'
                  : 'border-neutral-200/70 dark:border-neutral-800/70 bg-neutral-50/70 dark:bg-neutral-900/40 opacity-75'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                    <span className="font-mono">{p.id}</span>
                    <span aria-hidden="true">·</span>
                    <span>{p.isBuiltIn ? '内置模板' : '自定义模板'}</span>
                    <span aria-hidden="true">·</span>
                    <span>阈值 ≥ {p.minScoreThreshold.toFixed(1)}/10</span>
                    <span aria-hidden="true">·</span>
                    <span>简报配额 {p.digestQuota} 条</span>
                  </div>
                  <h3 className="mt-1 text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                    {p.name}
                  </h3>
                  {p.description && (
                    <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                      {p.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleQuickToggle(p)}
                    className={`rounded-lg border px-2 py-1 text-[11px] font-medium whitespace-nowrap ${
                      p.enabled
                        ? 'border-teal-200 dark:border-teal-800 bg-teal-50/60 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300'
                        : 'border-neutral-200 dark:border-neutral-700 text-neutral-500 dark:text-neutral-400'
                    }`}
                  >
                    {p.enabled ? '已启用' : '已停用'}
                  </button>
                  <button
                    type="button"
                    onClick={() => startEdit(p)}
                    aria-label={`编辑模板「${p.name}」`}
                    className="rounded-lg p-1.5 text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  >
                    <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  {!p.isBuiltIn && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(confirmDeleteId === p.id ? null : p.id)}
                      aria-label={`删除模板「${p.name}」`}
                      className="rounded-lg p-1.5 text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-1.5 text-xs text-neutral-600 dark:text-neutral-300 pt-2 border-t border-neutral-100 dark:border-neutral-800/80">
                <div>
                  <span className="text-neutral-400 dark:text-neutral-500">路由分类：</span>
                  {p.matchCategories.length > 0 ? p.matchCategories.join(' · ') : '通用兜底'}
                </div>
                {p.matchSourceTypes && p.matchSourceTypes.length > 0 && (
                  <div>
                    <span className="text-neutral-400 dark:text-neutral-500">来源类型：</span>
                    {p.matchSourceTypes.join(' · ')}
                  </div>
                )}
                <div className="line-clamp-2">
                  <span className="text-neutral-400 dark:text-neutral-500">评分准则：</span>
                  {p.scoringRubric}
                </div>
                <div className="line-clamp-2">
                  <span className="text-neutral-400 dark:text-neutral-500">提炼维度：</span>
                  {p.outputSections.join(' / ')}
                </div>
              </div>

              {confirmDeleteId === p.id && (
                <div className="pt-2 border-t border-neutral-100 dark:border-neutral-800 flex items-center justify-between gap-2 text-xs">
                  <span className="text-red-700 dark:text-red-400">确认删除该自定义模板？</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleDelete(p.id, p.name)}
                      className="rounded bg-red-700 px-2.5 py-1 text-white font-medium hover:bg-red-800"
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="rounded border border-neutral-300 dark:border-neutral-700 px-2.5 py-1 text-neutral-600 dark:text-neutral-300"
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
};

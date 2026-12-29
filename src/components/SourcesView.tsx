import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Edit3,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AutoOrganizeResult,
  ConnectorCredentialsStatus,
  IntelSource,
  SourceType,
  SyncProgressSnapshot,
} from '../core/types';
import type { SyncReport } from '../server/pipeline';
import { apiRequest } from '../utils/api';
import { formatRelativeTime, formatSourceTypeLabel } from '../utils/format';

interface SourcesViewProps {
  sources: IntelSource[];
  categories: string[];
  credentialsStatus: ConnectorCredentialsStatus | null;
  syncingAll: boolean;
  syncProgress: SyncProgressSnapshot | null;
  cancellingSync: boolean;
  onSyncAll: () => Promise<void>;
  onCancelSync: () => Promise<void>;
  onRefresh: () => Promise<void>;
}

const PRESET_SOURCES: Array<{
  key: string;
  name: string;
  type: SourceType;
  category: string;
  config: Record<string, unknown>;
}> = [
  { key: 'ruanyifeng', name: '阮一峰的网络日志', type: 'rss', category: 'IT/编程', config: { url: 'https://www.ruanyifeng.com/blog/atom.xml' } },
  { key: 'sspai', name: '少数派 sspai', type: 'rss', category: '产品/设计', config: { url: 'https://sspai.com/feed' } },
  { key: 'infoq', name: 'InfoQ 中文站', type: 'rss', category: 'IT/编程', config: { url: 'https://www.infoq.cn/feed' } },
  { key: 'simon', name: 'Simon Willison AI Blog', type: 'rss', category: 'AI/大模型', config: { url: 'https://simonwillison.net/atom/everything/' } },
  { key: 'arxiv-ai', name: 'arXiv cs.AI 论文更新', type: 'rss', category: 'AI/大模型', config: { url: 'https://rss.arxiv.org/rss/cs.AI' } },
  { key: 'gh-trending', name: 'GitHub Trending（每日热门）', type: 'github', category: 'IT/编程', config: { mode: 'trending', since: 'daily' } },
  { key: 'gh-openai-py', name: 'GitHub: openai/openai-python Releases', type: 'github', category: 'AI/大模型', config: { mode: 'releases', repo: 'openai/openai-python' } },
  { key: 'reddit-localllama', name: 'Reddit: r/LocalLLaMA', type: 'reddit', category: 'AI/大模型', config: { subreddit: 'LocalLLaMA', sort: 'hot', includeComments: true } },
  { key: 'reddit-ml', name: 'Reddit: r/MachineLearning', type: 'reddit', category: 'AI/大模型', config: { subreddit: 'MachineLearning', sort: 'top', includeComments: true } },
];

type SourceFilterTab = 'all' | 'healthy' | 'failing' | 'paused';

export const SourcesView: React.FC<SourcesViewProps> = ({
  sources,
  categories,
  credentialsStatus,
  syncingAll,
  syncProgress,
  cancellingSync,
  onSyncAll,
  onCancelSync,
  onRefresh,
}) => {
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [validatingBatch, setValidatingBatch] = useState(false);
  const [deletingBatch, setDeletingBatch] = useState(false);
  const [lastReportMsg, setLastReportMsg] = useState<string | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingSource, setEditingSource] = useState<IntelSource | null>(null);
  const [showCredsModal, setShowCredsModal] = useState(false);
  const [showOpmlModal, setShowOpmlModal] = useState(false);
  const [showPresets, setShowPresets] = useState(false);

  // Filter & Selection State
  const [filterTab, setFilterTab] = useState<SourceFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmBatchMode, setConfirmBatchMode] = useState<'selected' | 'invalid' | null>(null);

  // OPML Import Modal State
  const opmlInputRef = useRef<HTMLInputElement | null>(null);
  const [opmlText, setOpmlText] = useState('');
  const [opmlAutoCategorize, setOpmlAutoCategorize] = useState(true);
  const [importingOpml, setImportingOpml] = useState(false);
  const [opmlError, setOpmlError] = useState<string | null>(null);

  // Add / Edit Source Form State
  const [formType, setFormType] = useState<SourceType>('rss');
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState('IT/编程');
  const [formUrl, setFormUrl] = useState('');
  const [formChannelId, setFormChannelId] = useState('');
  const [formImapHost, setFormImapHost] = useState('imap.gmail.com');
  const [formImapFolder, setFormImapFolder] = useState('INBOX');
  const [formTelegramChannel, setFormTelegramChannel] = useState('');
  const [formTelegramMode, setFormTelegramMode] = useState<'public_preview' | 'bot_api'>('public_preview');
  const [formFeedlyStream, setFormFeedlyStream] = useState('user/global.all');
  const [formGithubMode, setFormGithubMode] = useState<'releases' | 'trending' | 'user_events'>('releases');
  const [formGithubRepo, setFormGithubRepo] = useState('');
  const [formGithubLang, setFormGithubLang] = useState('');
  const [formGithubSince, setFormGithubSince] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [formGithubUser, setFormGithubUser] = useState('');
  const [formRedditSub, setFormRedditSub] = useState('');
  const [formRedditSort, setFormRedditSort] = useState<'hot' | 'top' | 'new' | 'rising'>('hot');
  const [formRedditComments, setFormRedditComments] = useState(true);
  const [formSchedule, setFormSchedule] = useState('*/15 * * * *');
  const [formQuality, setFormQuality] = useState(0.85);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Preview fetch state
  const [previewing, setPreviewing] = useState(false);
  const [previewResult, setPreviewResult] = useState<{
    ok: boolean;
    entriesCount: number;
    sampleTitles: string[];
    note?: string;
    error?: string;
  } | null>(null);

  // Credentials Vault Form State
  const [credEmailUser, setCredEmailUser] = useState(credentialsStatus?.emailUser || '');
  const [credEmailPass, setCredEmailPass] = useState('');
  const [credXBearer, setCredXBearer] = useState('');
  const [credFeedlyToken, setCredFeedlyToken] = useState('');
  const [credTgBotToken, setCredTgBotToken] = useState('');
  const [credYtApiKey, setCredYtApiKey] = useState('');
  const [credGithubToken, setCredGithubToken] = useState('');
  const [savingCreds, setSavingCreds] = useState(false);

  const openCreateModal = () => {
    setEditingSource(null);
    setFormType('rss');
    setFormName('');
    setFormCategory('IT/编程');
    setFormUrl('');
    setFormChannelId('');
    setFormImapHost('imap.gmail.com');
    setFormImapFolder('INBOX');
    setFormTelegramChannel('');
    setFormTelegramMode('public_preview');
    setFormFeedlyStream('user/global.all');
    setFormGithubMode('releases');
    setFormGithubRepo('');
    setFormGithubLang('');
    setFormGithubSince('daily');
    setFormGithubUser('');
    setFormRedditSub('');
    setFormRedditSort('hot');
    setFormRedditComments(true);
    setFormSchedule('*/15 * * * *');
    setFormQuality(0.85);
    setFormError(null);
    setPreviewResult(null);
    setShowAddModal(true);
  };

  const openEditModal = (s: IntelSource) => {
    setEditingSource(s);
    setFormType(s.type);
    setFormName(s.name);
    setFormCategory(s.category);
    setFormUrl(String(s.config.url || ''));
    setFormChannelId(String(s.config.channel_id || ''));
    setFormImapHost(String(s.config.host || 'imap.gmail.com'));
    const folders = Array.isArray(s.config.folders) ? (s.config.folders as string[]) : ['INBOX'];
    setFormImapFolder(folders[0] || 'INBOX');
    setFormTelegramChannel(String(s.config.channel || s.config.username || ''));
    setFormTelegramMode(s.config.mode === 'bot_api' ? 'bot_api' : 'public_preview');
    setFormFeedlyStream(String(s.config.streamId || 'user/global.all'));
    setFormGithubMode(
      s.config.mode === 'trending' || s.config.mode === 'user_events' ? s.config.mode : 'releases'
    );
    setFormGithubRepo(String(s.config.repo || ''));
    setFormGithubLang(String(s.config.language || ''));
    setFormGithubSince(
      s.config.since === 'weekly' || s.config.since === 'monthly' ? s.config.since : 'daily'
    );
    setFormGithubUser(String(s.config.username || ''));
    setFormRedditSub(String(s.config.subreddit || ''));
    setFormRedditSort(
      s.config.sort === 'top' || s.config.sort === 'new' || s.config.sort === 'rising'
        ? s.config.sort
        : 'hot'
    );
    setFormRedditComments(s.config.includeComments !== false);
    setFormSchedule(s.schedule || '*/15 * * * *');
    setFormQuality(s.qualityRating || 0.85);
    setFormError(null);
    setPreviewResult(null);
    setShowAddModal(true);
  };

  const buildCurrentConfig = (): Record<string, unknown> => {
    if (formType === 'rss' || formType === 'news_site') {
      return { url: formUrl.trim() };
    }
    if (formType === 'youtube') {
      return { channel_id: formChannelId.trim(), include_shorts: false };
    }
    if (formType === 'email') {
      return { host: formImapHost.trim(), port: 993, folders: [formImapFolder.trim() || 'INBOX'] };
    }
    if (formType === 'telegram') {
      return { channel: formTelegramChannel.trim(), mode: formTelegramMode };
    }
    if (formType === 'feedly') {
      return { streamId: formFeedlyStream.trim() || 'user/global.all', unreadOnly: true };
    }
    if (formType === 'x') {
      return { username: formTelegramChannel.trim().replace(/^@/, '') };
    }
    if (formType === 'github') {
      if (formGithubMode === 'trending') {
        return {
          mode: 'trending',
          ...(formGithubLang.trim() ? { language: formGithubLang.trim().toLowerCase() } : {}),
          since: formGithubSince,
        };
      }
      if (formGithubMode === 'user_events') {
        return { mode: 'user_events', username: formGithubUser.trim().replace(/^@/, '') };
      }
      return { mode: 'releases', repo: formGithubRepo.trim() };
    }
    if (formType === 'reddit') {
      return {
        subreddit: formRedditSub.trim().replace(/^\/?r\//i, ''),
        sort: formRedditSort,
        includeComments: formRedditComments,
      };
    }
    return {};
  };

  const handlePreviewFetch = async () => {
    setPreviewing(true);
    setPreviewResult(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        entriesCount: number;
        sampleTitles: string[];
        note?: string;
        error?: string;
      }>('/api/sources/preview', {
        method: 'POST',
        body: JSON.stringify({ type: formType, config: buildCurrentConfig() }),
      });
      setPreviewResult(res);
    } catch (err) {
      setPreviewResult({
        ok: false,
        entriesCount: 0,
        sampleTitles: [],
        error: err instanceof Error ? err.message : '测试抓取失败',
      });
    } finally {
      setPreviewing(false);
    }
  };

  const handleSyncOne = async (source: IntelSource) => {
    setSyncingId(source.id);
    setLastReportMsg(null);
    try {
      const res = await apiRequest<{ report: SyncReport }>(`/api/sources/${source.id}/sync`, {
        method: 'POST',
      });
      const r = res.report;
      if (r.status === 'failed') {
        setLastReportMsg(`${r.sourceName} 同步失败（已隔离，不影响其他源）：${r.error}`);
      } else if (r.note) {
        setLastReportMsg(`${r.sourceName}：拉取 ${r.itemsFetched} 条，新增 ${r.itemsNew} 条（${r.note}）`);
      } else {
        setLastReportMsg(
          `${r.sourceName} 同步完成：拉取 ${r.itemsFetched} 条，新增 ${r.itemsNew} 条，去重合并 ${r.itemsDeduped} 条（耗时 ${r.durationMs}ms）`
        );
      }
      await onRefresh();
    } catch (err) {
      setLastReportMsg(err instanceof Error ? err.message : '同步请求失败');
    } finally {
      setSyncingId(null);
    }
  };

  const handleSyncAll = async () => {
    setLastReportMsg(null);
    await onSyncAll();
  };

  const handleToggleEnabled = async (source: IntelSource) => {
    await apiRequest(`/api/sources/${source.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: !source.enabled }),
    });
    await onRefresh();
  };

  const handleDelete = async (source: IntelSource) => {
    await apiRequest(`/api/sources/${source.id}`, { method: 'DELETE' });
    await onRefresh();
  };

  const handleSubmitSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    const config = buildCurrentConfig();

    try {
      if (editingSource) {
        await apiRequest(`/api/sources/${editingSource.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: formName.trim(),
            category: formCategory,
            config,
            schedule: formSchedule,
            qualityRating: formQuality,
          }),
        });
        setLastReportMsg(`已更新订阅源「${formName.trim()}」`);
      } else {
        await apiRequest('/api/sources', {
          method: 'POST',
          body: JSON.stringify({
            type: formType,
            name: formName.trim(),
            category: formCategory,
            config,
            schedule: formSchedule,
            qualityRating: formQuality,
            enabled: true,
          }),
        });
        setLastReportMsg(`已新增订阅源「${formName.trim()}」，可点击「立即同步」拉取内容`);
      }
      setShowAddModal(false);
      await onRefresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '保存信息源失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickAddPreset = async (preset: (typeof PRESET_SOURCES)[number]) => {
    try {
      await apiRequest('/api/sources', {
        method: 'POST',
        body: JSON.stringify({
          type: preset.type,
          name: preset.name,
          category: preset.category,
          config: preset.config,
          schedule: '*/15 * * * *',
          enabled: true,
        }),
      });
      setLastReportMsg(`已添加「${preset.name}」，请点击「立即同步」抓取最新内容`);
      await onRefresh();
    } catch (err) {
      setLastReportMsg(err instanceof Error ? err.message : '添加失败');
    }
  };

  const isSourceFailing = (s: IntelSource) => s.consecutiveFailures > 0 || Boolean(s.lastError);

  const failingSources = useMemo(() => sources.filter(isSourceFailing), [sources]);
  const healthySources = useMemo(
    () => sources.filter((s) => s.enabled && !isSourceFailing(s)),
    [sources]
  );
  const pausedSources = useMemo(() => sources.filter((s) => !s.enabled), [sources]);

  const filteredSources = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sources.filter((s) => {
      if (filterTab === 'failing' && !isSourceFailing(s)) return false;
      if (filterTab === 'healthy' && (!s.enabled || isSourceFailing(s))) return false;
      if (filterTab === 'paused' && s.enabled) return false;
      if (q) {
        const target = String(
          s.config.url ||
            s.config.channel ||
            s.config.channel_id ||
            s.config.repo ||
            s.config.subreddit ||
            s.config.username ||
            ''
        ).toLowerCase();
        if (
          !s.name.toLowerCase().includes(q) &&
          !s.category.toLowerCase().includes(q) &&
          !target.includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [sources, filterTab, searchQuery]);

  const toggleSelectSource = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setConfirmBatchMode(null);
  };

  const handleSelectAllFiltered = () => {
    const filteredIds = filteredSources.map((s) => s.id);
    const allSelected = filteredIds.length > 0 && filteredIds.every((id) => selectedIds.has(id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const id of filteredIds) next.delete(id);
      } else {
        for (const id of filteredIds) next.add(id);
      }
      return next;
    });
    setConfirmBatchMode(null);
  };

  const handleValidateBatch = async () => {
    setValidatingBatch(true);
    setLastReportMsg(null);
    setConfirmBatchMode(null);
    try {
      const ids = selectedIds.size > 0 ? [...selectedIds] : undefined;
      const res = await apiRequest<{
        checked: number;
        valid: number;
        invalid: number;
        invalidIds: string[];
      }>('/api/sources/validate-batch', {
        method: 'POST',
        body: JSON.stringify({ sourceIds: ids, probeNetwork: true, limit: 80 }),
      });
      if (res.invalidIds.length > 0) {
        setSelectedIds(new Set(res.invalidIds));
        setFilterTab('failing');
      }
      setLastReportMsg(
        `连通性检测完成：共检测 ${res.checked} 个信息源，正常 ${res.valid} 个，异常/失效 ${res.invalid} 个${
          res.invalid > 0 ? '（已自动筛选并勾选异常源，可一键批量清理）' : ''
        }。`
      );
      await onRefresh();
    } catch (err) {
      setLastReportMsg(err instanceof Error ? err.message : '批量检测失败');
    } finally {
      setValidatingBatch(false);
    }
  };

  const handleConfirmBatchDelete = async () => {
    if (!confirmBatchMode) return;
    setDeletingBatch(true);
    try {
      const payload =
        confirmBatchMode === 'invalid'
          ? { mode: 'invalid' }
          : { mode: 'selected', ids: [...selectedIds] };
      const res = await apiRequest<{ deletedCount: number; remainingCount: number }>(
        '/api/sources/batch-delete',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );
      setSelectedIds(new Set());
      setConfirmBatchMode(null);
      if (filterTab === 'failing') setFilterTab('all');
      setLastReportMsg(`批量清理完成：已删除 ${res.deletedCount} 个信息源，当前剩余 ${res.remainingCount} 个。`);
      await onRefresh();
    } catch (err) {
      setLastReportMsg(err instanceof Error ? err.message : '批量删除失败');
    } finally {
      setDeletingBatch(false);
    }
  };

  const submitOpmlImport = async (xmlContent: string) => {
    setOpmlError(null);
    setImportingOpml(true);
    try {
      const res = await apiRequest<{
        added: number;
        skipped: number;
        existingDuplicates: number;
        internalDuplicates: number;
        invalidCount: number;
        totalParsed: number;
        uniqueValidCount: number;
        newCategoriesCreated?: string[];
        aiOrganizeResult?: AutoOrganizeResult | null;
      }>('/api/sources/import-opml', {
        method: 'POST',
        body: JSON.stringify({
          opmlXml: xmlContent,
          autoCategorize: opmlAutoCategorize,
        }),
      });
      const details = [
        `解析出 ${res.totalParsed} 个源`,
        `去重后有效 ${res.uniqueValidCount} 个`,
        `成功新增 ${res.added} 个`,
        res.existingDuplicates > 0 ? `已存在重复跳过 ${res.existingDuplicates} 个` : '',
        res.internalDuplicates > 0 ? `文件内重复去重 ${res.internalDuplicates} 个` : '',
        res.invalidCount > 0 ? `过滤无效/内网地址 ${res.invalidCount} 个` : '',
        res.newCategoriesCreated && res.newCategoriesCreated.length > 0
          ? `新增类别：${res.newCategoriesCreated.join('、')}`
          : '',
        res.aiOrganizeResult ? res.aiOrganizeResult.summary : '',
      ]
        .filter(Boolean)
        .join('；');
      setLastReportMsg(`OPML 导入完成：${details}`);
      setOpmlText('');
      setShowOpmlModal(false);
      await onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OPML 导入失败';
      setOpmlError(msg);
      setLastReportMsg(msg);
    } finally {
      setImportingOpml(false);
    }
  };

  const handleImportOpmlFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setOpmlText(text);
      await submitOpmlImport(text);
    } finally {
      e.target.value = '';
    }
  };

  const handleSaveCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCreds(true);
    try {
      await apiRequest('/api/credentials', {
        method: 'PATCH',
        body: JSON.stringify({
          ...(credEmailUser.trim() ? { emailUser: credEmailUser.trim() } : {}),
          ...(credEmailPass.trim() ? { emailPassword: credEmailPass.trim() } : {}),
          ...(credXBearer.trim() ? { xBearerToken: credXBearer.trim() } : {}),
          ...(credFeedlyToken.trim() ? { feedlyToken: credFeedlyToken.trim() } : {}),
          ...(credTgBotToken.trim() ? { telegramBotToken: credTgBotToken.trim() } : {}),
          ...(credYtApiKey.trim() ? { youtubeApiKey: credYtApiKey.trim() } : {}),
          ...(credGithubToken.trim() ? { githubToken: credGithubToken.trim() } : {}),
        }),
      });
      setCredEmailPass('');
      setCredXBearer('');
      setCredFeedlyToken('');
      setCredTgBotToken('');
      setCredYtApiKey('');
      setCredGithubToken('');
      setShowCredsModal(false);
      setLastReportMsg('平台凭据已加密保存至本地服务端，现在可同步对应订阅源。');
      await onRefresh();
    } finally {
      setSavingCreds(false);
    }
  };

  const renderSourceTarget = (s: IntelSource): string => {
    if (s.type === 'rss' || s.type === 'news_site') return String(s.config.url || '');
    if (s.type === 'youtube') return `Channel: ${String(s.config.channel_id || '')}`;
    if (s.type === 'email') return `${String(s.config.host || '')} (${(s.config.folders as string[] | undefined)?.[0] || 'INBOX'})`;
    if (s.type === 'telegram') return s.config.mode === 'bot_api' ? 'Telegram Bot API' : `@${String(s.config.channel || '')}`;
    if (s.type === 'x') return `@${String(s.config.username || '')}`;
    if (s.type === 'feedly') return String(s.config.streamId || 'user/global.all');
    if (s.type === 'github') {
      const mode = String(s.config.mode || 'releases');
      if (mode === 'trending') {
        return `GitHub Trending${s.config.language ? ` (${String(s.config.language)})` : ''} · ${String(s.config.since || 'daily')}`;
      }
      if (mode === 'user_events') return `GitHub @${String(s.config.username || '')}`;
      return `github.com/${String(s.config.repo || '')}/releases`;
    }
    if (s.type === 'reddit') {
      return `r/${String(s.config.subreddit || '')} (${String(s.config.sort || 'hot')})${
        s.config.includeComments !== false ? ' · 含热评' : ''
      }`;
    }
    return '';
  };

  return (
    <div className="space-y-5">
      {/* Header Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
            情报抓取来源管理（{sources.length}）
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
            支持 RSS/Atom/JSON Feed、新闻网站、GitHub（Releases / Trending）、Reddit（含热评）、YouTube、Telegram、Email IMAP、Feedly、X 与 OPML 批量导入。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={() => setShowCredsModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 whitespace-nowrap"
          >
            <KeyRound className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400" aria-hidden="true" />
            平台凭据配置
          </button>

          <button
            type="button"
            onClick={() => setShowPresets((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 whitespace-nowrap"
          >
            精选中文/技术源
          </button>

          <button
            type="button"
            onClick={() => {
              setOpmlError(null);
              setShowOpmlModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" /> 导入 OPML
          </button>

          <a
            href="/api/sources/export-opml"
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> 导出 OPML
          </a>

          {syncingAll ? (
            <button
              type="button"
              onClick={() => void onCancelSync()}
              disabled={cancellingSync}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 whitespace-nowrap"
            >
              <Square className="h-3 w-3 fill-current" aria-hidden="true" />
              {cancellingSync
                ? '中断中...'
                : `中断同步 (${syncProgress?.completed ?? 0}/${syncProgress?.total ?? 0})`}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSyncAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              同步全部
            </button>
          )}

          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 transition-colors whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" /> 新增信息源
          </button>
        </div>
      </div>

      {/* Quick Preset Sources Panel */}
      {showPresets && (
        <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
              一键订阅常用公开情报源（RSS / GitHub / Reddit）
            </h3>
            <button
              type="button"
              onClick={() => setShowPresets(false)}
              className="text-xs text-neutral-400 hover:text-neutral-700"
            >
              收起
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {PRESET_SOURCES.map((p) => {
              const exists = sources.some((s) => {
                if (s.type !== p.type) return false;
                if (p.type === 'rss') {
                  return (
                    String(s.config?.url || '').toLowerCase() ===
                    String(p.config.url || '').toLowerCase()
                  );
                }
                if (p.type === 'github') {
                  return (
                    String(s.config?.mode || '') === String(p.config.mode || '') &&
                    String(s.config?.repo || '').toLowerCase() ===
                      String(p.config.repo || '').toLowerCase()
                  );
                }
                if (p.type === 'reddit') {
                  return (
                    String(s.config?.subreddit || '').toLowerCase() ===
                    String(p.config.subreddit || '').toLowerCase()
                  );
                }
                return s.name === p.name;
              });
              return (
                <div
                  key={p.key}
                  className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-[#FAFAF8] dark:bg-neutral-900/60 p-3 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-neutral-900 dark:text-neutral-100 truncate">
                      {p.name}
                    </div>
                    <div className="text-[11px] text-neutral-500 truncate">
                      {formatSourceTypeLabel(p.type)} · {p.category}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={exists}
                    onClick={() => handleQuickAddPreset(p)}
                    className="rounded-md border border-teal-700/40 px-2.5 py-1 text-[11px] font-medium text-teal-800 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/50 disabled:opacity-40 shrink-0"
                  >
                    {exists ? '已添加' : '添加'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {lastReportMsg && (
        <div
          role="status"
          className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] px-4 py-3 text-xs text-neutral-700 dark:text-neutral-200"
        >
          {lastReportMsg}
        </div>
      )}

      {/* Filter & Batch Cleanup Toolbar */}
      <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-3.5 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-neutral-100 dark:bg-neutral-900 overflow-x-auto">
            {(
              [
                { id: 'all', label: `全部 (${sources.length})` },
                { id: 'healthy', label: `正常 (${healthySources.length})` },
                { id: 'failing', label: `异常/失效 (${failingSources.length})` },
                { id: 'paused', label: `已暂停 (${pausedSources.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterTab(tab.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  filterTab === tab.id
                    ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 shadow-sm'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="search"
              aria-label="搜索订阅信息源"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="按名称、分类或网址筛选..."
              className="w-48 sm:w-56 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-1.5 text-xs text-neutral-900 dark:text-neutral-100"
            />

            <button
              type="button"
              onClick={handleValidateBatch}
              disabled={validatingBatch || sources.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 disabled:opacity-50 whitespace-nowrap"
            >
              {validatingBatch ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400" aria-hidden="true" />
              )}
              {validatingBatch ? '检测中...' : '批量检测有效性'}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-neutral-100 dark:border-neutral-800 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleSelectAllFiltered}
              disabled={filteredSources.length === 0}
              className="rounded-md border border-neutral-200 dark:border-neutral-700 px-2.5 py-1 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 disabled:opacity-40"
            >
              {filteredSources.length > 0 && filteredSources.every((s) => selectedIds.has(s.id))
                ? '取消全选当前'
                : `全选当前 (${filteredSources.length})`}
            </button>

            {failingSources.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectedIds(new Set(failingSources.map((s) => s.id)));
                  setFilterTab('failing');
                }}
                className="rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 px-2.5 py-1 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/50"
              >
                全选异常源 ({failingSources.length})
              </button>
            )}

            {selectedIds.size > 0 && (
              <span className="text-neutral-500 dark:text-neutral-400 tabular-nums">
                已选中 {selectedIds.size} 项
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {selectedIds.size > 0 && confirmBatchMode !== 'selected' && (
              <button
                type="button"
                onClick={() => setConfirmBatchMode('selected')}
                className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900 bg-red-50/80 dark:bg-red-950/30 px-2.5 py-1 font-medium text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/50"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                批量删除选中 ({selectedIds.size})
              </button>
            )}

            {failingSources.length > 0 && confirmBatchMode !== 'invalid' && (
              <button
                type="button"
                onClick={() => setConfirmBatchMode('invalid')}
                className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900 px-2.5 py-1 font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                一键清理失效源 ({failingSources.length})
              </button>
            )}

            {confirmBatchMode && (
              <div className="inline-flex items-center gap-2 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/50 px-3 py-1">
                <span className="text-red-800 dark:text-red-200 font-medium">
                  {confirmBatchMode === 'invalid'
                    ? `确认清理全部 ${failingSources.length} 个异常/失效源及其关联条目？`
                    : `确认删除选中的 ${selectedIds.size} 个信息源？`}
                </span>
                <button
                  type="button"
                  disabled={deletingBatch}
                  onClick={handleConfirmBatchDelete}
                  className="rounded bg-red-700 px-2.5 py-0.5 text-white font-medium hover:bg-red-800 disabled:opacity-50"
                >
                  {deletingBatch ? '删除中...' : '确认删除'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmBatchMode(null)}
                  className="rounded border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2 py-0.5 text-neutral-700 dark:text-neutral-300"
                >
                  取消
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Sources Table / List */}
      <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] divide-y divide-neutral-100 dark:divide-neutral-800 overflow-hidden">
        {filteredSources.length === 0 ? (
          <div className="p-8 text-center text-sm text-neutral-500">
            当前筛选条件下暂无订阅信息源。
          </div>
        ) : (
          filteredSources.map((s) => {
            const isFailing = isSourceFailing(s);
            const isSyncing = syncingId === s.id;
            const targetDesc = renderSourceTarget(s);
            const checked = selectedIds.has(s.id);
            return (
              <div
                key={s.id}
                data-testid="source-row"
                className={`p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 transition-colors ${
                  checked
                    ? 'bg-teal-50/40 dark:bg-teal-950/20'
                    : 'hover:bg-neutral-50/70 dark:hover:bg-neutral-900/40'
                }`}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSelectSource(s.id)}
                    aria-label={`选择信息源「${s.name}」`}
                    className="mt-1 h-4 w-4 rounded border-neutral-300 text-teal-700 accent-teal-700 shrink-0"
                  />
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                        {s.name}
                      </span>
                      <span className="text-xs text-neutral-500 dark:text-neutral-400">
                        {formatSourceTypeLabel(s.type)} · {s.category}
                      </span>
                      <span className="text-xs font-mono text-neutral-500 dark:text-neutral-400 tabular-nums">
                        {s.schedule}
                      </span>
                    </div>

                    {targetDesc && (
                      <p className="text-[11px] font-mono text-neutral-400 dark:text-neutral-500 truncate max-w-2xl">
                        {targetDesc}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400">
                      <span className="inline-flex items-center gap-1">
                        {isFailing ? (
                          <>
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
                            <span className="text-amber-700 dark:text-amber-400 font-medium">
                              源异常（连续失败 {s.consecutiveFailures} 次）
                            </span>
                          </>
                        ) : s.enabled ? (
                          <>
                            <CheckCircle2 className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400" aria-hidden="true" />
                            <span className="text-teal-800 dark:text-teal-300">正常启用</span>
                          </>
                        ) : (
                          <span>已暂停</span>
                        )}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">上次同步：{formatRelativeTime(s.lastSyncAt)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        未读 {s.unreadCount ?? 0} / 总 {s.itemCount ?? 0} 条
                      </span>
                    </div>

                    {s.lastError && (
                      <p className="text-xs text-red-700 dark:text-red-400 truncate max-w-2xl">
                        最近错误：{s.lastError}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  <button
                    type="button"
                    onClick={() => handleSyncOne(s)}
                    disabled={isSyncing}
                    aria-label={`立即同步「${s.name}」`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    {isSyncing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    立即同步
                  </button>

                  <button
                    type="button"
                    onClick={() => openEditModal(s)}
                    aria-label={`编辑「${s.name}」`}
                    className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 dark:border-neutral-700 px-2.5 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap"
                  >
                    <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                    编辑
                  </button>

                  <button
                    type="button"
                    onClick={() => handleToggleEnabled(s)}
                    aria-label={s.enabled ? `暂停「${s.name}」` : `启用「${s.name}」`}
                    className="rounded-lg border border-neutral-200 dark:border-neutral-700 px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap"
                  >
                    {s.enabled ? '暂停' : '启用'}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDelete(s)}
                    aria-label={`删除「${s.name}」`}
                    className="rounded-lg p-1.5 text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Add / Edit Source Modal */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={editingSource ? `编辑信息源：${editingSource.name}` : '新增订阅信息源'}
        >
          <div className="w-full max-w-lg rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
                {editingSource ? `编辑信息源：${editingSource.name}` : '新增订阅信息源'}
              </h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                aria-label="关闭信息源弹窗"
                className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSubmitSource} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="src-type" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                    连接器类型
                  </label>
                  <select
                    id="src-type"
                    disabled={Boolean(editingSource)}
                    value={formType}
                    onChange={(e) => setFormType(e.target.value as SourceType)}
                    className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100 disabled:opacity-60"
                  >
                    <option value="rss">RSS / Atom / JSON Feed</option>
                    <option value="news_site">新闻网站 / 博客（自动发现 RSS）</option>
                    <option value="github">GitHub（Releases / Trending / 用户动态）</option>
                    <option value="reddit">Reddit 板块（含高赞评论）</option>
                    <option value="youtube">YouTube 频道</option>
                    <option value="telegram">Telegram 频道</option>
                    <option value="email">Email (IMAP)</option>
                    <option value="feedly">Feedly Stream</option>
                    <option value="x">X / Twitter</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="src-category" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                    默认源分类
                  </label>
                  <select
                    id="src-category"
                    value={formCategory}
                    onChange={(e) => setFormCategory(e.target.value)}
                    className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100"
                  >
                    {(categories.length > 0 ? categories : ['IT/编程', 'AI/大模型', '其他']).map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="src-name" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  信息源名称
                </label>
                <input
                  id="src-name"
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="例如：阮一峰博客 / 少数派 / MIT Tech Review"
                  className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100"
                />
              </div>

              {(formType === 'rss' || formType === 'news_site') && (
                <div>
                  <label htmlFor="src-url" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                    {formType === 'news_site'
                      ? '网站或 RSS 地址（输入首页将自动探测站内 RSS 或抽取文章链接）'
                      : 'Feed URL（仅支持公开 http/https 地址，自动拦截内网 SSRF）'}
                  </label>
                  <input
                    id="src-url"
                    type="url"
                    required
                    value={formUrl}
                    onChange={(e) => setFormUrl(e.target.value)}
                    placeholder="https://hnrss.org/frontpage"
                    className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
                  />
                </div>
              )}

              {formType === 'youtube' && (
                <div>
                  <label htmlFor="src-yt-id" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                    YouTube Channel ID、@handle 或频道链接
                  </label>
                  <input
                    id="src-yt-id"
                    type="text"
                    required
                    value={formChannelId}
                    onChange={(e) => setFormChannelId(e.target.value)}
                    placeholder="UCSHZKyawb77ixDdsGog4iWA 或 @lexfridman"
                    className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
                  />
                </div>
              )}

              {formType === 'telegram' && (
                <div className="space-y-3">
                  <div>
                    <label htmlFor="src-tg-mode" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                      接入方式
                    </label>
                    <select
                      id="src-tg-mode"
                      value={formTelegramMode}
                      onChange={(e) =>
                        setFormTelegramMode(e.target.value as 'public_preview' | 'bot_api')
                      }
                      className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100"
                    >
                      <option value="public_preview">公开频道预览 (t.me/s/频道名)</option>
                      <option value="bot_api">Telegram Bot API（需在平台凭据中配置 Bot Token）</option>
                    </select>
                  </div>
                  {formTelegramMode === 'public_preview' && (
                    <div>
                      <label htmlFor="src-handle" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                        公开频道名（不含 @）
                      </label>
                      <input
                        id="src-handle"
                        type="text"
                        required
                        value={formTelegramChannel}
                        onChange={(e) => setFormTelegramChannel(e.target.value)}
                        placeholder="tldr_sec_updates"
                        className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
                      />
                    </div>
                  )}
                </div>
              )}

              {formType === 'x' && (
                <div>
                  <label htmlFor="src-x-handle" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                    X 用户名（需在「平台凭据配置」中填写 X Bearer Token）
                  </label>
                  <input
                    id="src-x-handle"
                    type="text"
                    required
                    value={formTelegramChannel}
                    onChange={(e) => setFormTelegramChannel(e.target.value)}
                    placeholder="karpathy"
                    className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
                  />
                </div>
              )}

              {formType === 'feedly' && (
                <div>
                  <label htmlFor="src-feedly-stream" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                    Feedly Stream ID（需在「平台凭据配置」中填写 Access Token）
                  </label>
                  <input
                    id="src-feedly-stream"
                    type="text"
                    required
                    value={formFeedlyStream}
                    onChange={(e) => setFormFeedlyStream(e.target.value)}
                    placeholder="user/global.all"
                    className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
                  />
                </div>
              )}

              {formType === 'email' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="src-imap-host" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                      IMAP 服务器（如 imap.qq.com / imap.gmail.com）
                    </label>
                    <input
                      id="src-imap-host"
                      type="text"
                      required
                      value={formImapHost}
                      onChange={(e) => setFormImapHost(e.target.value)}
                      className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
                    />
                  </div>
                  <div>
                    <label htmlFor="src-imap-folder" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                      文件夹 / 标签
                    </label>
                    <input
                      id="src-imap-folder"
                      type="text"
                      value={formImapFolder}
                      onChange={(e) => setFormImapFolder(e.target.value)}
                      className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
                    />
                  </div>
                </div>
              )}

              {formType === 'github' && (
                <div className="space-y-3">
                  <div>
                    <label htmlFor="src-gh-mode" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                      GitHub 抓取模式
                    </label>
                    <select
                      id="src-gh-mode"
                      value={formGithubMode}
                      onChange={(e) =>
                        setFormGithubMode(e.target.value as 'releases' | 'trending' | 'user_events')
                      }
                      className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100"
                    >
                      <option value="releases">仓库版本发布（Releases）</option>
                      <option value="trending">GitHub Trending 热门榜单</option>
                      <option value="user_events">开发者公开动态（User Events）</option>
                    </select>
                  </div>

                  {formGithubMode === 'releases' && (
                    <div>
                      <label htmlFor="src-gh-repo" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                        仓库名称（owner/repo，可选在平台凭据中配置 GitHub Token 提升配额）
                      </label>
                      <input
                        id="src-gh-repo"
                        type="text"
                        required
                        value={formGithubRepo}
                        onChange={(e) => setFormGithubRepo(e.target.value)}
                        placeholder="openai/openai-python"
                        className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
                      />
                    </div>
                  )}

                  {formGithubMode === 'trending' && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="src-gh-lang" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                          编程语言（留空为全部语言）
                        </label>
                        <input
                          id="src-gh-lang"
                          type="text"
                          value={formGithubLang}
                          onChange={(e) => setFormGithubLang(e.target.value)}
                          placeholder="python / typescript / rust"
                          className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
                        />
                      </div>
                      <div>
                        <label htmlFor="src-gh-since" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                          时间范围
                        </label>
                        <select
                          id="src-gh-since"
                          value={formGithubSince}
                          onChange={(e) =>
                            setFormGithubSince(e.target.value as 'daily' | 'weekly' | 'monthly')
                          }
                          className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100"
                        >
                          <option value="daily">今日热门 (daily)</option>
                          <option value="weekly">本周热门 (weekly)</option>
                          <option value="monthly">本月热门 (monthly)</option>
                        </select>
                      </div>
                    </div>
                  )}

                  {formGithubMode === 'user_events' && (
                    <div>
                      <label htmlFor="src-gh-user" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                        GitHub 用户名
                      </label>
                      <input
                        id="src-gh-user"
                        type="text"
                        required
                        value={formGithubUser}
                        onChange={(e) => setFormGithubUser(e.target.value)}
                        placeholder="karpathy"
                        className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
                      />
                    </div>
                  )}
                </div>
              )}

              {formType === 'reddit' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="src-reddit-sub" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                        Subreddit 板块名（不含 r/）
                      </label>
                      <input
                        id="src-reddit-sub"
                        type="text"
                        required
                        value={formRedditSub}
                        onChange={(e) => setFormRedditSub(e.target.value)}
                        placeholder="LocalLLaMA"
                        className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
                      />
                    </div>
                    <div>
                      <label htmlFor="src-reddit-sort" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                        排序方式
                      </label>
                      <select
                        id="src-reddit-sort"
                        value={formRedditSort}
                        onChange={(e) =>
                          setFormRedditSort(e.target.value as 'hot' | 'top' | 'new' | 'rising')
                        }
                        className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100"
                      >
                        <option value="hot">热门 (hot)</option>
                        <option value="top">高赞 (top)</option>
                        <option value="new">最新 (new)</option>
                        <option value="rising">飙升 (rising)</option>
                      </select>
                    </div>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-neutral-700 dark:text-neutral-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formRedditComments}
                      onChange={(e) => setFormRedditComments(e.target.checked)}
                      className="h-3.5 w-3.5 accent-teal-700"
                    />
                    同时抓取热门帖子的高赞社区讨论（Top Comments）用于 AI 综合分析
                  </label>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="src-schedule" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                    同步频率（Cron）
                  </label>
                  <select
                    id="src-schedule"
                    value={formSchedule}
                    onChange={(e) => setFormSchedule(e.target.value)}
                    className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100"
                  >
                    <option value="*/5 * * * *">每 5 分钟</option>
                    <option value="*/15 * * * *">每 15 分钟（推荐）</option>
                    <option value="*/30 * * * *">每 30 分钟</option>
                    <option value="0 * * * *">每小时</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="src-quality" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                    信源质量权重 ({formQuality.toFixed(2)})
                  </label>
                  <input
                    id="src-quality"
                    type="range"
                    min={0.3}
                    max={1}
                    step={0.05}
                    value={formQuality}
                    onChange={(e) => setFormQuality(Number(e.target.value))}
                    className="w-full accent-teal-700 mt-2"
                  />
                </div>
              </div>

              {/* Test Fetch Preview */}
              <div className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-[#FAFAF8] dark:bg-neutral-900/60 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-neutral-600 dark:text-neutral-400">
                    保存前可先测试抓取（验证连通性与解析条数）
                  </span>
                  <button
                    type="button"
                    onClick={handlePreviewFetch}
                    disabled={previewing}
                    className="inline-flex items-center gap-1 rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 py-1 text-xs font-medium text-neutral-800 dark:text-neutral-200 hover:bg-neutral-100 disabled:opacity-50"
                  >
                    {previewing && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                    测试抓取
                  </button>
                </div>
                {previewResult && (
                  <div
                    className={`text-xs ${
                      previewResult.ok
                        ? 'text-teal-800 dark:text-teal-300'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {previewResult.ok ? (
                      <div className="space-y-1">
                        <div>
                          抓取成功：解析到 {previewResult.entriesCount} 条内容
                          {previewResult.note ? `（${previewResult.note}）` : ''}
                        </div>
                        {previewResult.sampleTitles.length > 0 && (
                          <ul className="list-disc pl-4 text-[11px] text-neutral-600 dark:text-neutral-400 space-y-0.5">
                            {previewResult.sampleTitles.map((t, i) => (
                              <li key={i} className="truncate">
                                {t}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ) : (
                      <div>测试失败：{previewResult.error}</div>
                    )}
                  </div>
                )}
              </div>

              {formError && (
                <p
                  role="alert"
                  className="text-xs text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg px-3 py-2"
                >
                  {formError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-lg border border-neutral-200 dark:border-neutral-700 px-4 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {submitting ? '校验并保存...' : editingSource ? '保存修改' : '保存并启用'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Platform Credentials Modal */}
      {showCredsModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="平台凭据配置"
        >
          <div className="w-full max-w-lg rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
                  平台凭据配置（加密存储于本地服务端）
                </h3>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                  配置 Email IMAP、X、Feedly、Telegram Bot 或 YouTube Data API 密钥；留空则保留现有凭据。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCredsModal(false)}
                aria-label="关闭凭据弹窗"
                className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSaveCredentials} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="cred-email-user" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                    Email IMAP 账号
                  </label>
                  <input
                    id="cred-email-user"
                    type="text"
                    value={credEmailUser}
                    onChange={(e) => setCredEmailUser(e.target.value)}
                    placeholder="you@gmail.com"
                    className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-xs font-mono text-neutral-900 dark:text-neutral-100"
                  />
                </div>
                <div>
                  <label htmlFor="cred-email-pass" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                    IMAP 授权码 / App Password {credentialsStatus?.hasEmailPassword ? '（已配置）' : ''}
                  </label>
                  <input
                    id="cred-email-pass"
                    type="password"
                    value={credEmailPass}
                    onChange={(e) => setCredEmailPass(e.target.value)}
                    placeholder={credentialsStatus?.hasEmailPassword ? '已保存，留空不修改' : '输入邮箱授权码'}
                    className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-xs font-mono text-neutral-900 dark:text-neutral-100"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="cred-x-token" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  X / Twitter API v2 Bearer Token {credentialsStatus?.hasXBearerToken ? '（已配置）' : ''}
                </label>
                <input
                  id="cred-x-token"
                  type="password"
                  value={credXBearer}
                  onChange={(e) => setCredXBearer(e.target.value)}
                  placeholder={credentialsStatus?.hasXBearerToken ? '已保存，留空不修改' : 'AAAA...'}
                  className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-xs font-mono text-neutral-900 dark:text-neutral-100"
                />
              </div>

              <div>
                <label htmlFor="cred-feedly-token" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  Feedly Developer Access Token {credentialsStatus?.hasFeedlyToken ? '（已配置）' : ''}
                </label>
                <input
                  id="cred-feedly-token"
                  type="password"
                  value={credFeedlyToken}
                  onChange={(e) => setCredFeedlyToken(e.target.value)}
                  placeholder={credentialsStatus?.hasFeedlyToken ? '已保存，留空不修改' : 'Feedly Access Token'}
                  className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-xs font-mono text-neutral-900 dark:text-neutral-100"
                />
              </div>

              <div>
                <label htmlFor="cred-tg-bot" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  Telegram Bot Token {credentialsStatus?.hasTelegramBotToken ? '（已配置）' : ''}
                </label>
                <input
                  id="cred-tg-bot"
                  type="password"
                  value={credTgBotToken}
                  onChange={(e) => setCredTgBotToken(e.target.value)}
                  placeholder={credentialsStatus?.hasTelegramBotToken ? '已保存，留空不修改' : '123456:ABC...'}
                  className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-xs font-mono text-neutral-900 dark:text-neutral-100"
                />
              </div>

              <div>
                <label htmlFor="cred-yt-key" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  YouTube Data API v3 Key（可选，频道 RSS 无需密钥）{credentialsStatus?.hasYoutubeApiKey ? '（已配置）' : ''}
                </label>
                <input
                  id="cred-yt-key"
                  type="password"
                  value={credYtApiKey}
                  onChange={(e) => setCredYtApiKey(e.target.value)}
                  placeholder={credentialsStatus?.hasYoutubeApiKey ? '已保存，留空不修改' : 'AIza...'}
                  className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-xs font-mono text-neutral-900 dark:text-neutral-100"
                />
              </div>

              <div>
                <label htmlFor="cred-gh-token" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  GitHub Personal Access Token（可选，提高 Releases / API 配额）{credentialsStatus?.hasGithubToken ? '（已配置）' : ''}
                </label>
                <input
                  id="cred-gh-token"
                  type="password"
                  value={credGithubToken}
                  onChange={(e) => setCredGithubToken(e.target.value)}
                  placeholder={credentialsStatus?.hasGithubToken ? '已保存，留空不修改' : 'ghp_... / github_pat_...'}
                  className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-xs font-mono text-neutral-900 dark:text-neutral-100"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCredsModal(false)}
                  className="rounded-lg border border-neutral-200 dark:border-neutral-700 px-4 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingCreds}
                  className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {savingCreds ? '加密保存中...' : '加密保存凭据'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* OPML Batch Import Modal */}
      {showOpmlModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="OPML 批量导入与去重"
        >
          <div className="w-full max-w-lg rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
                  OPML 批量导入（全量去重）
                </h3>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                  支持上千条 RSS 订阅全量导入，自动对文件内及库中已有 URL 去重并过滤内网非法地址。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOpmlModal(false)}
                aria-label="关闭 OPML 导入弹窗"
                className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-3">
              <input
                ref={opmlInputRef}
                type="file"
                accept=".opml,.xml"
                onChange={handleImportOpmlFile}
                className="hidden"
              />
              <button
                type="button"
                disabled={importingOpml}
                onClick={() => opmlInputRef.current?.click()}
                className="w-full flex items-center justify-center gap-2 rounded-lg border-2 border-dashed border-neutral-300 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900/60 py-4 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:border-teal-700 transition-colors disabled:opacity-50"
              >
                {importingOpml ? (
                  <Loader2 className="h-4 w-4 animate-spin text-teal-700" aria-hidden="true" />
                ) : (
                  <Upload className="h-4 w-4 text-teal-700" aria-hidden="true" />
                )}
                {importingOpml ? '正在解析去重并导入...' : '选择本地 .opml / .xml 文件立即导入'}
              </button>

              <div>
                <label htmlFor="opml-paste-box" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  或直接粘贴 OPML XML 内容
                </label>
                <textarea
                  id="opml-paste-box"
                  rows={5}
                  value={opmlText}
                  onChange={(e) => setOpmlText(e.target.value)}
                  placeholder="<opml version='2.0'><body>...</body></opml>"
                  className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 p-2.5 text-xs font-mono text-neutral-900 dark:text-neutral-100"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-neutral-700 dark:text-neutral-300">
                <input
                  type="checkbox"
                  checked={opmlAutoCategorize}
                  onChange={(e) => setOpmlAutoCategorize(e.target.checked)}
                  className="h-3.5 w-3.5 accent-teal-700"
                />
                导入后自动整理分类（必要时自动新建类别）与提炼追踪主题
              </label>

              {opmlError && (
                <p role="alert" className="text-xs text-red-700 dark:text-red-400">
                  {opmlError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowOpmlModal(false)}
                  className="rounded-lg border border-neutral-200 dark:border-neutral-700 px-4 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={importingOpml || !opmlText.trim()}
                  onClick={() => submitOpmlImport(opmlText)}
                  className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {importingOpml ? '导入中...' : '解析并导入文本'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

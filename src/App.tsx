import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bookmark,
  Command,
  FolderKanban,
  Inbox,
  Lock,
  Moon,
  Newspaper,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Square,
  Sun,
} from 'lucide-react';
import type { FeedbackSignal } from './core/ranking';
import { DEFAULT_CATEGORIES } from './core/llmConfig';
import type {
  AppSettings,
  CategoryStats,
  ConnectorCredentialsStatus,
  DailyDigest,
  DateBucketFilter,
  DateBucketSummary,
  EditorialProfile,
  IntelItem,
  IntelSource,
  InterestProfile,
  JobRecord,
  LlmConfigPublic,
  McpConfigPublic,
  NotificationConfig,
  ProxyConfigPublic,
  RankingWeights,
  SyncProgressSnapshot,
  UsageStats,
} from './core/types';
import type { SchedulerStatus } from './server/scheduler';
import { CategoriesView } from './components/CategoriesView';
import { CommandPalette, type NavSection } from './components/CommandPalette';
import { DigestView } from './components/DigestView';
import { InboxView, type InboxTab } from './components/InboxView';
import { OnboardingModal } from './components/OnboardingModal';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { ReaderDrawer } from './components/ReaderDrawer';
import { SearchAndQAView } from './components/SearchAndQAView';
import { SettingsView } from './components/SettingsView';
import { StatusView } from './components/StatusView';
import { SourcesView } from './components/SourcesView';
import { SyncProgressBanner } from './components/SyncProgressBanner';
import { apiRequest, setInMemoryAuthToken } from './utils/api';

const SECTION_TITLES: Record<NavSection, string> = {
  inbox: '今日 Inbox',
  categories: '分类与追踪主题',
  sources: '订阅信息源',
  search: '搜索与情报问答',
  digest: '每日简报',
  status: '运行状态',
  settings: '系统设置',
};

const PAGE_SIZE = 30;

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('beacon_theme') === 'dark' ? 'dark' : 'light';
    }
    return 'light';
  });

  // Auth gate state (only shown if password lock is enabled and unauthenticated)
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(true);
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);

  // Navigation & View state
  const [section, setSection] = useState<NavSection>('inbox');
  const [inboxTab, setInboxTab] = useState<InboxTab>('inbox');
  const [sortMode, setSortMode] = useState<'score' | 'latest'>('score');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedProfileId, setSelectedProfileId] = useState<string>('all');
  const [hideFiltered, setHideFiltered] = useState<boolean>(false);
  const [dateFilter, setDateFilter] = useState<DateBucketFilter>('all');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [readerItem, setReaderItem] = useState<IntelItem | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);

  // Data state
  const [items, setItems] = useState<IntelItem[]>([]);
  const [itemsTotal, setItemsTotal] = useState(0);
  const [hasMoreItems, setHasMoreItems] = useState(false);
  const [loadingMoreItems, setLoadingMoreItems] = useState(false);
  const [dateBuckets, setDateBuckets] = useState<DateBucketSummary | null>(null);
  const [sources, setSources] = useState<IntelSource[]>([]);
  const [digests, setDigests] = useState<DailyDigest[]>([]);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [interestProfile, setInterestProfile] = useState<InterestProfile | null>(null);
  const [rankingWeights, setRankingWeights] = useState<RankingWeights | null>(null);
  const [llmConfig, setLlmConfig] = useState<LlmConfigPublic | null>(null);
  const [notificationConfig, setNotificationConfig] = useState<NotificationConfig | null>(null);
  const [proxyConfig, setProxyConfig] = useState<ProxyConfigPublic | null>(null);
  const [mcpConfig, setMcpConfig] = useState<McpConfigPublic | null>(null);
  const [editorialProfiles, setEditorialProfiles] = useState<EditorialProfile[]>([]);
  const [credentialsStatus, setCredentialsStatus] = useState<ConnectorCredentialsStatus | null>(null);
  const [schedulerStatus, setSchedulerStatus] = useState<SchedulerStatus | null>(null);
  const [managedCategories, setManagedCategories] = useState<string[]>(DEFAULT_CATEGORIES);
  const [categoryStats, setCategoryStats] = useState<Record<string, CategoryStats>>({});

  const [loadingItems, setLoadingItems] = useState(true);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [cancellingSync, setCancellingSync] = useState(false);
  const [syncProgress, setSyncProgress] = useState<SyncProgressSnapshot | null>(null);
  const [syncBannerVisible, setSyncBannerVisible] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const gPressedAt = useRef<number>(0);
  const lastLiveRefreshAt = useRef<number>(0);
  const loadedItemsCountRef = useRef<number>(0);

  // Apply light/dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('beacon_theme', theme);
  }, [theme]);

  useEffect(() => {
    loadedItemsCountRef.current = items.length;
  }, [items.length]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  const loadInboxItems = useCallback(
    async (append = false) => {
      if (append) {
        setLoadingMoreItems(true);
      } else {
        setLoadingItems(true);
      }
      setItemsError(null);
      try {
        const offset = append ? loadedItemsCountRef.current : 0;
        const params = new URLSearchParams({
          view: inboxTab,
          sort: sortMode,
          category: selectedCategory,
          profileId: selectedProfileId,
          hideFiltered: hideFiltered ? '1' : '0',
          date: dateFilter,
          tzOffset: String(new Date().getTimezoneOffset()),
          limit: String(PAGE_SIZE),
          offset: String(offset),
        });
        const res = await apiRequest<{
          items: IntelItem[];
          total?: number;
          hasMore?: boolean;
          dateBuckets?: DateBucketSummary;
        }>(`/api/items?${params.toString()}`);

        if (append) {
          setItems((prev) => {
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
          setItems(res.items);
        }
        setItemsTotal(typeof res.total === 'number' ? res.total : res.items.length);
        setHasMoreItems(Boolean(res.hasMore));
        if (res.dateBuckets) {
          setDateBuckets(res.dateBuckets);
        }
      } catch (err) {
        setItemsError(err instanceof Error ? err.message : '加载情报流失败');
      } finally {
        if (append) {
          setLoadingMoreItems(false);
        } else {
          setLoadingItems(false);
        }
      }
    },
    [inboxTab, sortMode, selectedCategory, selectedProfileId, hideFiltered, dateFilter]
  );

  const loadWorkspaceMeta = useCallback(async () => {
    try {
      const [srcRes, catRes, digRes, jobRes, statRes, setRes] = await Promise.all([
        apiRequest<{ sources: IntelSource[] }>('/api/sources'),
        apiRequest<{ categories: Record<string, CategoryStats>; list?: string[] }>('/api/categories'),
        apiRequest<{ digests: DailyDigest[] }>('/api/digests'),
        apiRequest<{ jobs: JobRecord[] }>('/api/jobs'),
        apiRequest<{ stats: UsageStats }>('/api/stats'),
        apiRequest<{
          appSettings: AppSettings;
          interestProfile: InterestProfile;
          rankingWeights: RankingWeights;
          llmConfig: LlmConfigPublic;
          notificationConfig: NotificationConfig;
          proxyConfig: ProxyConfigPublic;
          credentialsStatus: ConnectorCredentialsStatus;
          scheduler: SchedulerStatus;
          profiles?: EditorialProfile[];
          mcpConfig?: McpConfigPublic;
        }>('/api/settings'),
      ]);
      setSources(srcRes.sources);
      if (Array.isArray(catRes.list) && catRes.list.length > 0) {
        setManagedCategories(catRes.list);
      }
      setCategoryStats(catRes.categories || {});
      setDigests(digRes.digests);
      setJobs(jobRes.jobs);
      setStats(statRes.stats);
      setAppSettings(setRes.appSettings);
      setInterestProfile(setRes.interestProfile);
      setRankingWeights(setRes.rankingWeights);
      setLlmConfig(setRes.llmConfig);
      setNotificationConfig(setRes.notificationConfig);
      setProxyConfig(setRes.proxyConfig);
      setCredentialsStatus(setRes.credentialsStatus);
      setSchedulerStatus(setRes.scheduler);
      if (Array.isArray(setRes.profiles)) {
        setEditorialProfiles(setRes.profiles);
      }
      if (setRes.mcpConfig) {
        setMcpConfig(setRes.mcpConfig);
      }
    } catch {
      // Handled per-view if auth or server unavailable
    }
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadInboxItems(false), loadWorkspaceMeta()]);
  }, [loadInboxItems, loadWorkspaceMeta]);

  // Initial auth & data load + resume any active sync run status
  useEffect(() => {
    apiRequest<{ passwordEnabled: boolean; authenticated: boolean }>('/api/auth/status')
      .then((res) => {
        setAuthenticated(res.authenticated);
        setAuthChecked(true);
        if (res.authenticated) {
          refreshAll();
          apiRequest<{ progress: SyncProgressSnapshot }>('/api/sources/sync-all/status')
            .then((st) => {
              if (st.progress?.status === 'running') {
                setSyncProgress(st.progress);
                setSyncBannerVisible(true);
                setSyncingAll(true);
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {
        setAuthChecked(true);
        refreshAll();
      });
  }, [refreshAll]);

  // Re-fetch inbox items when filter/sort changes
  useEffect(() => {
    if (authenticated && authChecked) {
      loadInboxItems();
    }
  }, [authenticated, authChecked, loadInboxItems]);

  const handleItemUpdated = useCallback(
    (updated: IntelItem) => {
      setItems((prev) => {
        const mapped = prev.map((it) => (it.id === updated.id ? updated : it));
        let filtered = mapped;
        if (updated.hidden) {
          filtered = mapped.filter((it) => it.id !== updated.id);
        } else if (inboxTab === 'inbox' && updated.read) {
          filtered = mapped.filter((it) => it.id !== updated.id);
        } else if (inboxTab === 'saved' && !updated.saved) {
          filtered = mapped.filter((it) => it.id !== updated.id);
        }
        if (filtered.length < prev.length) {
          setItemsTotal((t) => Math.max(0, t - (prev.length - filtered.length)));
        }
        return filtered;
      });
      setReaderItem((curr) => (curr?.id === updated.id ? updated : curr));
      loadWorkspaceMeta();
    },
    [inboxTab, loadWorkspaceMeta]
  );

  const handleToggleRead = useCallback(
    async (item: IntelItem) => {
      const res = await apiRequest<{ item: IntelItem }>(`/api/items/${item.id}/state`, {
        method: 'PATCH',
        body: JSON.stringify({ read: !item.read }),
      });
      handleItemUpdated(res.item);
    },
    [handleItemUpdated]
  );

  const handleToggleSave = useCallback(
    async (item: IntelItem) => {
      const res = await apiRequest<{ item: IntelItem }>(`/api/items/${item.id}/state`, {
        method: 'PATCH',
        body: JSON.stringify({ saved: !item.saved }),
      });
      handleItemUpdated(res.item);
      showToast(res.item.saved ? '已添加到稍后阅读' : '已移出稍后阅读');
    },
    [handleItemUpdated, showToast]
  );

  const handleHideItem = useCallback(
    async (item: IntelItem) => {
      const res = await apiRequest<{ item: IntelItem }>(`/api/items/${item.id}/state`, {
        method: 'PATCH',
        body: JSON.stringify({ hidden: true }),
      });
      handleItemUpdated(res.item);
      showToast('已隐藏该条目');
    },
    [handleItemUpdated, showToast]
  );

  const handleFeedback = useCallback(
    async (item: IntelItem, signal: FeedbackSignal) => {
      const res = await apiRequest<{ item: IntelItem; profile: InterestProfile }>('/api/feedback', {
        method: 'POST',
        body: JSON.stringify({ itemId: item.id, signal }),
      });
      handleItemUpdated(res.item);
      setInterestProfile(res.profile);
      showToast('已记录反馈并更新排序权重');
    },
    [handleItemUpdated, showToast]
  );

  // Live polling while concurrent sync is running
  useEffect(() => {
    if (!syncingAll) return;
    let active = true;
    const poll = async () => {
      try {
        const res = await apiRequest<{ progress: SyncProgressSnapshot }>('/api/sources/sync-all/status');
        if (!active || !res.progress) return;
        setSyncProgress(res.progress);

        const now = Date.now();
        if (res.progress.status === 'running') {
          if (now - lastLiveRefreshAt.current > 1800 && res.progress.itemsNew > 0) {
            lastLiveRefreshAt.current = now;
            void refreshAll();
          }
          return;
        }

        setSyncingAll(false);
        setCancellingSync(false);
        await refreshAll();
        if (res.progress.status === 'cancelled') {
          showToast(
            `已中断同步（已完成 ${res.progress.completed}/${res.progress.total} 个源，新增 ${res.progress.itemsNew} 条）`
          );
        } else {
          showToast(
            `并发同步完成：新增 ${res.progress.itemsNew} 条，去重合并 ${res.progress.itemsDeduped} 条${
              res.progress.failed > 0 ? `，${res.progress.failed} 个源异常` : ''
            }`
          );
        }
      } catch {
        // Retry next tick
      }
    };

    const timer = setInterval(() => {
      void poll();
    }, 300);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [syncingAll, refreshAll, showToast]);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [section]);

  const handleSyncAll = useCallback(async () => {
    setSyncingAll(true);
    setCancellingSync(false);
    setSyncBannerVisible(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    lastLiveRefreshAt.current = Date.now();
    try {
      const res = await apiRequest<{ started: boolean; progress: SyncProgressSnapshot }>(
        '/api/sources/sync-all',
        {
          method: 'POST',
          body: JSON.stringify({ async: true }),
        }
      );
      setSyncProgress(res.progress);
      if (res.progress.status !== 'running') {
        setSyncingAll(false);
        await refreshAll();
        showToast(
          res.progress.total === 0
            ? '当前没有启用的订阅源'
            : `并发同步完成：新增 ${res.progress.itemsNew} 条，去重合并 ${res.progress.itemsDeduped} 条`
        );
      }
    } catch (err) {
      setSyncingAll(false);
      showToast(err instanceof Error ? err.message : '启动并发同步失败');
    }
  }, [refreshAll, showToast]);

  const handleCancelSync = useCallback(async () => {
    setCancellingSync(true);
    try {
      const res = await apiRequest<{ ok: boolean; progress: SyncProgressSnapshot }>(
        '/api/sources/sync-all/cancel',
        { method: 'POST' }
      );
      setSyncProgress(res.progress);
      setSyncingAll(false);
      setCancellingSync(false);
      await refreshAll();
      showToast('已中断同步任务');
    } catch (err) {
      setCancellingSync(false);
      showToast(err instanceof Error ? err.message : '中断请求失败');
    }
  }, [refreshAll, showToast]);

  const handleGenerateDigest = useCallback(async () => {
    await apiRequest('/api/digests/generate', { method: 'POST' });
    await refreshAll();
    setSection('digest');
    showToast('已生成最新每日简报');
  }, [refreshAll, showToast]);

  // Global keyboard shortcuts (J/K, Enter, M, S, H, /, Cmd+K, G+I)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
        return;
      }

      if (inInput || cmdOpen || readerItem) return;

      const key = e.key.toLowerCase();
      if (key === '/') {
        e.preventDefault();
        setSection('search');
        return;
      }
      if (key === 'g') {
        gPressedAt.current = Date.now();
        return;
      }
      if (key === 'i' && Date.now() - gPressedAt.current < 800) {
        e.preventDefault();
        setSection('inbox');
        return;
      }

      if (section !== 'inbox' || items.length === 0) return;

      const currentIdx = items.findIndex((it) => it.id === selectedItemId);
      if (key === 'j') {
        e.preventDefault();
        const nextIdx = currentIdx < 0 ? 0 : Math.min(items.length - 1, currentIdx + 1);
        setSelectedItemId(items[nextIdx].id);
      } else if (key === 'k') {
        e.preventDefault();
        const prevIdx = currentIdx <= 0 ? 0 : currentIdx - 1;
        setSelectedItemId(items[prevIdx].id);
      } else if (e.key === 'Enter' && currentIdx >= 0) {
        e.preventDefault();
        setReaderItem(items[currentIdx]);
      } else if (key === 'm' && currentIdx >= 0) {
        e.preventDefault();
        handleToggleRead(items[currentIdx]);
      } else if (key === 's' && currentIdx >= 0) {
        e.preventDefault();
        handleToggleSave(items[currentIdx]);
      } else if (key === 'h' && currentIdx >= 0) {
        e.preventDefault();
        handleHideItem(items[currentIdx]);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    cmdOpen,
    readerItem,
    section,
    items,
    selectedItemId,
    handleToggleRead,
    handleToggleSave,
    handleHideItem,
  ]);

  const categoriesList = useMemo(() => {
    const set = new Set<string>(managedCategories.length > 0 ? managedCategories : DEFAULT_CATEGORIES);
    for (const cat of Object.keys(categoryStats)) {
      if (cat) set.add(cat);
    }
    for (const s of sources) {
      if (s.category) set.add(s.category);
    }
    return [...set];
  }, [managedCategories, categoryStats, sources]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    try {
      const res = await apiRequest<{ ok: boolean; token: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ password: loginPassword }),
      });
      setInMemoryAuthToken(res.token);
      setAuthenticated(true);
      setLoginPassword('');
      await refreshAll();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : '登录失败');
    }
  };

  if (authChecked && !authenticated) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAFAF8] dark:bg-[#111315] p-4">
        <div className="w-full max-w-sm rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-6 shadow-sm space-y-5">
          <div className="flex items-center gap-2.5">
            <Lock className="h-5 w-5 text-teal-700 dark:text-teal-400" aria-hidden="true" />
            <div>
              <h1 className="text-base font-bold text-neutral-900 dark:text-neutral-100">
                BeaconDesk · 灯塔情报台
              </h1>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                请输入工作区访问密码解锁
              </p>
            </div>
          </div>

          <form onSubmit={handleLoginSubmit} className="space-y-3">
            <div>
              <label htmlFor="workspace-login-pw" className="sr-only">
                访问密码
              </label>
              <input
                id="workspace-login-pw"
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="输入访问密码"
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3.5 py-2 text-sm text-neutral-900 dark:text-neutral-100"
              />
            </div>
            {loginError && (
              <p role="alert" className="text-xs text-red-700 dark:text-red-400">
                {loginError}
              </p>
            )}
            <button
              type="submit"
              className="w-full rounded-lg bg-teal-700 py-2 text-sm font-medium text-white hover:bg-teal-800 transition-colors"
            >
              解锁进入
            </button>
          </form>
        </div>
      </div>
    );
  }

  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: React.FC<{ className?: string }>;
    badge?: number;
  }> = [
    { id: 'inbox', label: '今日 Inbox', icon: Inbox, badge: stats?.unreadCount },
    { id: 'categories', label: '分类与主题', icon: FolderKanban },
    { id: 'sources', label: '信息源', icon: Radio, badge: stats?.failingSources || undefined },
    { id: 'search', label: '搜索与问答', icon: Search },
    { id: 'digest', label: '每日简报', icon: Newspaper },
    { id: 'status', label: '运行状态', icon: Activity },
    { id: 'settings', label: '系统设置', icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-[#FAFAF8] dark:bg-[#111315] text-neutral-900 dark:text-neutral-100 flex flex-col lg:flex-row">
      {/* Desktop Sidebar (240px) */}
      <aside className="hidden lg:flex lg:w-60 lg:flex-col lg:fixed lg:inset-y-0 border-r border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#14171A] px-3 py-4 justify-between">
        <div className="space-y-6">
          {/* Brand Wordmark */}
          <div className="px-2.5 flex items-center justify-between">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                setSection('inbox');
              }}
              className="text-base font-bold tracking-tight text-neutral-900 dark:text-neutral-100 whitespace-nowrap"
            >
              BeaconDesk
            </a>
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              aria-label={theme === 'light' ? '切换为深色主题' : '切换为浅色主题'}
              className="rounded-lg p-1.5 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 hover:text-neutral-900 dark:hover:text-neutral-100"
            >
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>
          </div>

          {/* Primary Nav */}
          <nav aria-label="主导航" className="space-y-1">
            {navItems.map((nav) => {
              const Icon = nav.icon;
              const active = section === nav.id;
              return (
                <button
                  key={nav.id}
                  type="button"
                  onClick={() => setSection(nav.id)}
                  className={`w-full flex items-center justify-between rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300'
                      : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800/70 hover:text-neutral-900 dark:hover:text-neutral-100'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {nav.label}
                  </span>
                  {typeof nav.badge === 'number' && nav.badge > 0 && (
                    <span className="font-mono text-xs tabular-nums text-neutral-500 dark:text-neutral-400">
                      {nav.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Saved Shortcut + Tracked Topics */}
          <div className="px-2.5 pt-3 border-t border-neutral-100 dark:border-neutral-800 space-y-2.5">
            <button
              type="button"
              onClick={() => {
                setSection('inbox');
                setInboxTab('saved');
              }}
              className="w-full flex items-center justify-between text-xs text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 py-1"
            >
              <span className="flex items-center gap-2">
                <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
                稍后阅读收藏
              </span>
              <span className="font-mono tabular-nums">{stats?.savedCount ?? 0}</span>
            </button>

            {interestProfile && interestProfile.trackedTopics.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <div className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500">
                  追踪主题
                </div>
                <div className="space-y-1">
                  {interestProfile.trackedTopics.slice(0, 5).map((topic) => (
                    <button
                      key={topic}
                      type="button"
                      onClick={() => setSection('categories')}
                      className="block w-full text-left text-xs text-neutral-600 dark:text-neutral-400 hover:text-teal-700 dark:hover:text-teal-300 truncate py-0.5"
                    >
                      {topic}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Bottom PWA Install & Onboarding Shortcut */}
        <div className="space-y-2 px-1 pt-3 border-t border-neutral-100 dark:border-neutral-800">
          <PWAInstallButton />
          {appSettings && !appSettings.onboardingCompleted && (
            <button
              type="button"
              onClick={() => setOnboardingOpen(true)}
              className="w-full rounded-lg px-3 py-1.5 text-xs text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/40 text-left font-medium"
            >
              完成偏好引导设置
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-60 flex flex-col min-h-screen pb-16 lg:pb-0">
        {/* Top Workspace Bar */}
        <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 border-b border-neutral-200 dark:border-neutral-800 bg-[#FAFAF8]/95 dark:bg-[#111315]/95 backdrop-blur flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="lg:hidden text-sm font-bold text-neutral-900 dark:text-neutral-100 whitespace-nowrap shrink-0">
              BeaconDesk
            </span>
            <span className="lg:hidden text-neutral-300 dark:text-neutral-700" aria-hidden="true">
              /
            </span>
            <h1 className="text-sm sm:text-base font-semibold text-neutral-900 dark:text-neutral-100 truncate">
              {SECTION_TITLES[section]}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              aria-label="打开命令面板"
              className="inline-flex items-center gap-2 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2.5 sm:px-3 py-1.5 text-xs text-neutral-500 dark:text-neutral-400 hover:border-neutral-300 dark:hover:border-neutral-600 whitespace-nowrap"
            >
              <Command className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">命令与快捷键</span>
              <kbd className="hidden sm:inline font-mono text-[11px] text-neutral-400">⌘K</kbd>
            </button>

            {syncingAll ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setSyncBannerVisible(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white tabular-nums whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>
                    {syncProgress && syncProgress.total > 0
                      ? `同步中 ${syncProgress.completed}/${syncProgress.total}`
                      : '同步中'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handleCancelSync}
                  disabled={cancellingSync}
                  aria-label="中断同步"
                  className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                  <span>{cancellingSync ? '中断中' : '中断'}</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleSyncAll}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 sm:px-3.5 py-1.5 text-xs font-medium text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="sm:hidden">同步</span>
                <span className="hidden sm:inline">同步全部</span>
              </button>
            )}
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-6">
          {syncBannerVisible && syncProgress && syncProgress.status !== 'idle' && (
            <SyncProgressBanner
              progress={syncProgress}
              cancelling={cancellingSync}
              onCancel={handleCancelSync}
              onDismiss={() => setSyncBannerVisible(false)}
            />
          )}
          {section === 'inbox' && (
            <InboxView
              items={items}
              totalCount={itemsTotal}
              hasMore={hasMoreItems}
              loadingMore={loadingMoreItems}
              dateBuckets={dateBuckets}
              dateFilter={dateFilter}
              onDateFilterChange={setDateFilter}
              onLoadMore={() => loadInboxItems(true)}
              loading={loadingItems}
              error={itemsError}
              activeTab={inboxTab}
              onTabChange={setInboxTab}
              sortMode={sortMode}
              onSortChange={setSortMode}
              selectedCategory={selectedCategory}
              onCategoryChange={setSelectedCategory}
              categories={categoriesList}
              profiles={editorialProfiles}
              selectedProfileId={selectedProfileId}
              onProfileChange={setSelectedProfileId}
              hideFiltered={hideFiltered}
              onHideFilteredChange={setHideFiltered}
              selectedItemId={selectedItemId}
              onOpenItem={(it) => {
                setSelectedItemId(it.id);
                setReaderItem(it);
              }}
              onToggleRead={handleToggleRead}
              onToggleSave={handleToggleSave}
              onHide={handleHideItem}
              onRetry={() => loadInboxItems(false)}
              onGoToSources={() => setSection('sources')}
            />
          )}

          {section === 'categories' && interestProfile && (
            <CategoriesView
              sources={sources}
              categories={categoriesList}
              categoryStats={categoryStats}
              profile={interestProfile}
              profiles={editorialProfiles}
              onRefresh={refreshAll}
              onUpdateTrackedTopics={async (trackedTopics) => {
                const res = await apiRequest<{ interestProfile: InterestProfile }>('/api/settings', {
                  method: 'PATCH',
                  body: JSON.stringify({ interestProfile: { trackedTopics } }),
                });
                setInterestProfile(res.interestProfile);
                await refreshAll();
              }}
              onOpenItem={(it) => setReaderItem(it)}
              onToggleRead={handleToggleRead}
              onToggleSave={handleToggleSave}
              onHide={handleHideItem}
            />
          )}

          {section === 'sources' && (
            <SourcesView
              sources={sources}
              categories={categoriesList}
              credentialsStatus={credentialsStatus}
              syncingAll={syncingAll}
              syncProgress={syncProgress}
              cancellingSync={cancellingSync}
              onSyncAll={handleSyncAll}
              onCancelSync={handleCancelSync}
              onRefresh={refreshAll}
            />
          )}

          {section === 'search' && (
            <SearchAndQAView
              onOpenItem={(it) => setReaderItem(it)}
              onToggleRead={handleToggleRead}
              onToggleSave={handleToggleSave}
              onHide={handleHideItem}
            />
          )}

          {section === 'digest' && (
            <DigestView
              digests={digests}
              onRefresh={refreshAll}
              onOpenItemById={(itemId) => {
                const found = items.find((it) => it.id === itemId);
                if (found) {
                  setReaderItem(found);
                  return;
                }
                apiRequest<{ item: IntelItem }>(`/api/items/${itemId}`)
                  .then((res) => setReaderItem(res.item))
                  .catch(() => showToast('未找到该条目'));
              }}
            />
          )}

          {section === 'status' && (
            <StatusView
              stats={stats}
              jobs={jobs}
              llmConfig={llmConfig}
              scheduler={schedulerStatus}
              onRefresh={refreshAll}
              onGoToSettings={() => setSection('settings')}
            />
          )}

          {section === 'settings' &&
            appSettings &&
            interestProfile &&
            rankingWeights &&
            llmConfig &&
            notificationConfig &&
            proxyConfig && (
              <SettingsView
                appSettings={appSettings}
                interestProfile={interestProfile}
                rankingWeights={rankingWeights}
                llmConfig={llmConfig}
                notificationConfig={notificationConfig}
                proxyConfig={proxyConfig}
                mcpConfig={mcpConfig}
                theme={theme}
                onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
                onRefreshAll={refreshAll}
                onOpenOnboarding={() => setOnboardingOpen(true)}
                onGoToSources={() => setSection('sources')}
              />
            )}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (<= 56px height, <15% viewport cap) */}
      <nav
        aria-label="移动端底部导航"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-14 border-t border-neutral-200 dark:border-neutral-800 bg-white/95 dark:bg-[#14171A]/95 backdrop-blur grid grid-cols-6"
      >
        {(
          [
            { id: 'inbox', label: '今日', icon: Inbox },
            { id: 'categories', label: '分类', icon: FolderKanban },
            { id: 'sources', label: '信息源', icon: Radio },
            { id: 'search', label: '搜索', icon: Search },
            { id: 'digest', label: '简报', icon: Newspaper },
            { id: 'settings', label: '设置', icon: Settings },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = section === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSection(tab.id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                active
                  ? 'text-teal-700 dark:text-teal-400'
                  : 'text-neutral-500 dark:text-neutral-400'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Toast Feedback */}
      {toastMsg && (
        <div
          role="status"
          className="fixed bottom-18 lg:bottom-5 right-5 z-40 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 px-4 py-2 text-xs font-medium shadow-lg"
        >
          {toastMsg}
        </div>
      )}

      <OfflineIndicator />

      <ReaderDrawer
        item={readerItem}
        onClose={() => setReaderItem(null)}
        onItemUpdated={handleItemUpdated}
        onFeedback={handleFeedback}
        onOpenRelated={(rel) => setReaderItem(rel)}
        onGoToSettings={() => setSection('settings')}
      />

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        onNavigate={(s) => setSection(s)}
        onQuickSyncAll={handleSyncAll}
        onGenerateDigest={handleGenerateDigest}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
      />

      {interestProfile && (
        <OnboardingModal
          open={onboardingOpen}
          profile={interestProfile}
          onComplete={async () => {
            setOnboardingOpen(false);
            await refreshAll();
          }}
          onSkip={() => setOnboardingOpen(false)}
        />
      )}
    </div>
  );
}

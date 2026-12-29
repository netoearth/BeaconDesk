import React, { useState } from 'react';
import {
  Bell,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Plug,
  Radio,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { LLM_PROVIDER_PRESETS } from '../core/llmConfig';
import { DEFAULT_RANKING_WEIGHTS } from '../core/ranking';
import type {
  AppSettings,
  EmbeddingMode,
  InterestProfile,
  LlmConfigPublic,
  LlmProviderId,
  McpConfigPublic,
  NotificationConfig,
  ProxyConfigPublic,
  ProxyProtocol,
  RankingWeights,
} from '../core/types';
import { parseProxyUrl } from '../core/urlAndSanitize';
import { apiRequest, setInMemoryAuthToken } from '../utils/api';

interface SettingsViewProps {
  appSettings: AppSettings;
  interestProfile: InterestProfile;
  rankingWeights: RankingWeights;
  llmConfig: LlmConfigPublic;
  notificationConfig: NotificationConfig;
  proxyConfig: ProxyConfigPublic;
  mcpConfig: McpConfigPublic | null;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onRefreshAll: () => Promise<void>;
  onOpenOnboarding: () => void;
  onGoToSources: () => void;
}

const WEIGHT_LABELS: Record<keyof RankingWeights, string> = {
  recency: '时效性 (Recency)',
  topicMatch: '主题匹配 (Topic Match)',
  sourceQuality: '信源质量 (Source Quality)',
  novelty: '新颖度 (Novelty)',
  engagementPred: '互动预测 (Engagement)',
  userAffinity: '来源亲和度 (User Affinity)',
  duplication: '重复惩罚 (Duplication -)',
  clickbait: '标题党惩罚 (Clickbait -)',
};

const PROVIDER_ORDER: LlmProviderId[] = [
  'deepseek',
  'qwen',
  'kimi',
  'zhipu',
  'siliconflow',
  'openai',
  'gemini',
  'ollama',
  'custom',
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  appSettings,
  interestProfile,
  rankingWeights,
  llmConfig,
  notificationConfig,
  proxyConfig,
  mcpConfig,
  theme,
  onToggleTheme,
  onRefreshAll,
  onOpenOnboarding,
  onGoToSources,
}) => {
  // LLM Provider Config State
  const [provider, setProvider] = useState<LlmProviderId>(llmConfig.provider);
  const [baseUrl, setBaseUrl] = useState(llmConfig.baseUrl);
  const [model, setModel] = useState(llmConfig.model);
  const [fastModel, setFastModel] = useState(llmConfig.fastModel);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [clearApiKey, setClearApiKey] = useState(false);
  const [embeddingMode, setEmbeddingMode] = useState<EmbeddingMode>(llmConfig.embeddingMode);
  const [embeddingModel, setEmbeddingModel] = useState(llmConfig.embeddingModel);
  const [testingLlm, setTestingLlm] = useState(false);
  const [llmTestResult, setLlmTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Notification Config State
  const [notifyEnabled, setNotifyEnabled] = useState(notificationConfig.enabled);
  const [webhookUrl, setWebhookUrl] = useState(notificationConfig.webhookUrl);
  const [telegramChatId, setTelegramChatId] = useState(notificationConfig.telegramChatId);
  const [telegramBotToken, setTelegramBotToken] = useState('');
  const [quietStart, setQuietStart] = useState(notificationConfig.quietHoursStart);
  const [quietEnd, setQuietEnd] = useState(notificationConfig.quietHoursEnd);
  const [notifyTestMsg, setNotifyTestMsg] = useState<string | null>(null);

  // Proxy Config State
  const [proxyEnabled, setProxyEnabled] = useState(proxyConfig.enabled);
  const [proxyProtocol, setProxyProtocol] = useState<ProxyProtocol>(proxyConfig.protocol);
  const [proxyHost, setProxyHost] = useState(proxyConfig.host);
  const [proxyPort, setProxyPort] = useState<number>(proxyConfig.port);
  const [proxyUsername, setProxyUsername] = useState(proxyConfig.username);
  const [proxyPassword, setProxyPassword] = useState('');
  const [clearProxyPassword, setClearProxyPassword] = useState(false);
  const [proxyApplyToSources, setProxyApplyToSources] = useState(proxyConfig.applyToSources);
  const [proxyApplyToLlm, setProxyApplyToLlm] = useState(proxyConfig.applyToLlm);
  const [proxyBypassHosts, setProxyBypassHosts] = useState(proxyConfig.bypassHosts);
  const [proxyQuickUrl, setProxyQuickUrl] = useState(proxyConfig.displayUrl || '');
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Ranking & General Settings State
  const [weights, setWeights] = useState<RankingWeights>(rankingWeights);
  const [digestTime, setDigestTime] = useState(appSettings.digestTime);
  const [budgetUsd, setBudgetUsd] = useState(appSettings.monthlyBudgetUsd);
  const [maxPerSource, setMaxPerSource] = useState(appSettings.maxPerSourcePerDay);
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(appSettings.autoSyncEnabled ?? true);
  const [syncConcurrency, setSyncConcurrency] = useState(appSettings.syncConcurrency ?? 6);
  const [twoStageFunnelEnabled, setTwoStageFunnelEnabled] = useState(
    appSettings.twoStageFunnelEnabled ?? true
  );
  const [digestBilingual, setDigestBilingual] = useState(appSettings.digestBilingual ?? false);
  const [autoFetchFullText, setAutoFetchFullText] = useState(appSettings.autoFetchFullText ?? false);
  const [digestMaxTotal, setDigestMaxTotal] = useState(appSettings.digestMaxTotal ?? 24);
  const [digestMaxPerCategory, setDigestMaxPerCategory] = useState(
    appSettings.digestMaxPerCategory ?? 5
  );
  const [negTopicInput, setNegTopicInput] = useState(interestProfile.negativeTopics.join(', '));
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // MCP Server Config State
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpPlainToken, setMcpPlainToken] = useState<string | null>(null);
  const [mcpMsg, setMcpMsg] = useState<string | null>(null);
  const [mcpCopiedSnippet, setMcpCopiedSnippet] = useState(false);
  const [mcpCopiedToken, setMcpCopiedToken] = useState(false);

  // Optional password lock state
  const [newPassword, setNewPassword] = useState('');
  const [authMsg, setAuthMsg] = useState<string | null>(null);

  const activePreset = LLM_PROVIDER_PRESETS[provider] || LLM_PROVIDER_PRESETS.deepseek;

  const handleProviderChange = (nextId: LlmProviderId) => {
    setProvider(nextId);
    const preset = LLM_PROVIDER_PRESETS[nextId];
    setBaseUrl(preset.defaultBaseUrl);
    setModel(preset.defaultModel);
    setFastModel(preset.defaultFastModel);
    if (nextId === 'gemini') {
      setEmbeddingMode('gemini');
      setEmbeddingModel('gemini-embedding-2');
    } else if (preset.defaultEmbeddingModel) {
      setEmbeddingModel(preset.defaultEmbeddingModel);
    }
    setLlmTestResult(null);
  };

  const handleTestLlm = async () => {
    setTestingLlm(true);
    setLlmTestResult(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        latencyMs: number;
        model: string;
        replyPreview?: string;
        error?: string;
      }>('/api/llm/test', {
        method: 'POST',
        body: JSON.stringify({
          provider,
          baseUrl,
          model,
          apiKey: apiKeyInput.trim() || undefined,
        }),
      });
      if (res.ok) {
        setLlmTestResult({
          ok: true,
          message: `连接成功（${res.latencyMs}ms · 模型 ${res.model}）：${res.replyPreview || 'OK'}`,
        });
      } else {
        setLlmTestResult({
          ok: false,
          message: res.error || '连接失败，请检查 Base URL、模型名与 API Key',
        });
      }
    } catch (err) {
      setLlmTestResult({
        ok: false,
        message: err instanceof Error ? err.message : '测试请求失败',
      });
    } finally {
      setTestingLlm(false);
    }
  };

  const applyProxyPreset = (protocol: ProxyProtocol, host: string, port: number) => {
    setProxyEnabled(true);
    setProxyProtocol(protocol);
    setProxyHost(host);
    setProxyPort(port);
    setProxyQuickUrl(`${protocol}://${host}:${port}`);
    setProxyTestResult(null);
  };

  const handleQuickProxyUrlBlurOrPaste = (raw: string) => {
    setProxyQuickUrl(raw);
    if (!raw.trim()) return;
    const parsed = parseProxyUrl(raw);
    if (parsed.ok) {
      setProxyProtocol(parsed.value.protocol);
      setProxyHost(parsed.value.host);
      setProxyPort(parsed.value.port);
      if (parsed.value.username) setProxyUsername(parsed.value.username);
      if (parsed.value.password) setProxyPassword(parsed.value.password);
    }
  };

  const handleTestProxy = async () => {
    setTestingProxy(true);
    setProxyTestResult(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        latencyMs: number;
        proxyDisplayUrl: string;
        targetUrl: string;
        statusCode?: number;
        error?: string;
      }>('/api/proxy/test', {
        method: 'POST',
        body: JSON.stringify({
          protocol: proxyProtocol,
          host: proxyHost.trim(),
          port: Number(proxyPort),
          username: proxyUsername.trim(),
          password: proxyPassword.trim() || undefined,
        }),
      });
      if (res.ok) {
        setProxyTestResult({
          ok: true,
          message: `代理连通正常（${res.proxyDisplayUrl} · 延迟 ${res.latencyMs}ms · HTTP ${res.statusCode}）`,
        });
      } else {
        setProxyTestResult({
          ok: false,
          message: res.error || '代理连接测试失败，请确认代理客户端运行中且端口正确',
        });
      }
    } catch (err) {
      setProxyTestResult({
        ok: false,
        message: err instanceof Error ? err.message : '代理测试请求失败',
      });
    } finally {
      setTestingProxy(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const negativeTopics = negTopicInput
        .split(/[,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      await apiRequest('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          appSettings: {
            digestTime,
            monthlyBudgetUsd: Number(budgetUsd),
            maxPerSourcePerDay: Number(maxPerSource),
            autoSyncEnabled,
            syncConcurrency: Math.max(1, Math.min(20, Number(syncConcurrency) || 6)),
            twoStageFunnelEnabled,
            digestBilingual,
            autoFetchFullText,
            digestMaxTotal: Math.max(6, Math.min(60, Number(digestMaxTotal) || 24)),
            digestMaxPerCategory: Math.max(1, Math.min(15, Number(digestMaxPerCategory) || 5)),
            llmModelSummary: model,
            llmModelClassify: fastModel || model,
          },
          llmConfig: {
            provider,
            baseUrl,
            model,
            fastModel: fastModel || model,
            embeddingMode,
            embeddingModel,
            ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
            ...(clearApiKey ? { clearApiKey: true } : {}),
          },
          proxyConfig: {
            enabled: proxyEnabled,
            protocol: proxyProtocol,
            host: proxyHost.trim(),
            port: Number(proxyPort),
            username: proxyUsername.trim(),
            ...(proxyPassword.trim() ? { password: proxyPassword.trim() } : {}),
            ...(clearProxyPassword ? { clearPassword: true } : {}),
            applyToSources: proxyApplyToSources,
            applyToLlm: proxyApplyToLlm,
            bypassHosts: proxyBypassHosts.trim(),
          },
          notificationConfig: {
            enabled: notifyEnabled,
            webhookUrl,
            telegramChatId,
            ...(telegramBotToken.trim() ? { telegramBotToken: telegramBotToken.trim() } : {}),
            quietHoursStart: quietStart,
            quietHoursEnd: quietEnd,
          },
          rankingWeights: weights,
          interestProfile: { negativeTopics },
        }),
      });
      setApiKeyInput('');
      setProxyPassword('');
      setClearProxyPassword(false);
      setTelegramBotToken('');
      setClearApiKey(false);
      await onRefreshAll();
      setStatusMsg('全部配置（含 AI 大模型、网络代理、并发抓取与排序权重）已保存并生效。');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleTestNotification = async () => {
    setNotifyTestMsg(null);
    try {
      const res = await apiRequest<{ sent: boolean; channels: string[]; error?: string }>(
        '/api/notifications/test',
        { method: 'POST' }
      );
      if (res.sent) {
        setNotifyTestMsg(`测试推送已发送至：${res.channels.join('、')}`);
      } else {
        setNotifyTestMsg(res.error || '未能发送推送，请先保存有效参数');
      }
    } catch (err) {
      setNotifyTestMsg(err instanceof Error ? err.message : '测试推送失败');
    }
  };

  const handleExportJson = async () => {
    const data = await apiRequest<Record<string, unknown>>('/api/export', { method: 'POST' });
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `beacon-desk-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleResetDemo = async () => {
    await apiRequest('/api/reset-demo', { method: 'POST' });
    await onRefreshAll();
    setStatusMsg('已恢复默认示例数据。');
  };

  const handleEnablePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthMsg(null);
    try {
      const res = await apiRequest<{ ok: boolean; token: string }>('/api/auth/setup', {
        method: 'POST',
        body: JSON.stringify({ password: newPassword }),
      });
      setInMemoryAuthToken(res.token);
      setNewPassword('');
      await onRefreshAll();
      setAuthMsg('已启用单用户访问密码锁（scrypt 加盐哈希存储）。');
    } catch (err) {
      setAuthMsg(err instanceof Error ? err.message : '设置密码失败');
    }
  };

  const handleDisablePassword = async () => {
    setAuthMsg(null);
    try {
      await apiRequest('/api/auth/disable', { method: 'POST' });
      setInMemoryAuthToken(null);
      await onRefreshAll();
      setAuthMsg('已关闭访问密码锁。');
    } catch (err) {
      setAuthMsg(err instanceof Error ? err.message : '关闭失败');
    }
  };

  const handleUpdateMcp = async (patch: {
    enabled?: boolean;
    rotateToken?: boolean;
    clearToken?: boolean;
  }) => {
    setMcpBusy(true);
    setMcpMsg(null);
    try {
      const res = await apiRequest<{ mcpConfig: McpConfigPublic; plainToken?: string }>(
        '/api/mcp/config',
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }
      );
      if (res.plainToken) {
        setMcpPlainToken(res.plainToken);
        setMcpMsg('已生成新的 MCP Bearer Token，请立即复制保存（离开页面后不再展示明文）。');
      } else if (patch.clearToken) {
        setMcpPlainToken(null);
        setMcpMsg('已清除 MCP Token。');
      } else if (typeof patch.enabled === 'boolean') {
        setMcpMsg(patch.enabled ? 'MCP Server 已启用。' : 'MCP Server 已关闭。');
      }
      await onRefreshAll();
    } catch (err) {
      setMcpMsg(err instanceof Error ? err.message : '更新 MCP 配置失败');
    } finally {
      setMcpBusy(false);
    }
  };

  const mcpEndpointUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${mcpConfig?.endpointPath || '/api/mcp'}`
      : 'http://localhost:3000/api/mcp';

  const mcpClientSnippet = JSON.stringify(
    {
      mcpServers: {
        beacondesk: {
          url: mcpEndpointUrl,
          ...(mcpPlainToken || mcpConfig?.hasToken
            ? {
                headers: {
                  Authorization: `Bearer ${mcpPlainToken || '<YOUR_MCP_TOKEN>'}`,
                },
              }
            : {}),
        },
      },
    },
    null,
    2
  );

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
            系统设置与 AI 接口配置
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
            自定义大模型接口（DeepSeek / 通义千问 / Kimi / 智谱 / SiliconFlow / Gemini / Ollama）、订阅源入口、推送与排序权重。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={onGoToSources}
            className="inline-flex items-center gap-1.5 rounded-lg border border-teal-700/40 bg-teal-50/60 dark:bg-teal-950/40 px-3 py-1.5 text-xs font-medium text-teal-800 dark:text-teal-300 hover:bg-teal-100/70 whitespace-nowrap"
          >
            <Radio className="h-3.5 w-3.5" aria-hidden="true" />
            管理抓取来源 & 凭据
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 whitespace-nowrap"
          >
            切换为{theme === 'light' ? '深色' : '浅色'}模式
          </button>
          <button
            type="button"
            onClick={onOpenOnboarding}
            className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 whitespace-nowrap"
          >
            偏好引导
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          role="status"
          className="rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/30 px-4 py-3 text-xs text-teal-900 dark:text-teal-200"
        >
          {statusMsg}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50/80 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-300"
        >
          {errorMsg}
        </div>
      )}

      {/* Main Configuration Form */}
      <form onSubmit={handleSaveSettings} className="space-y-6">
        {/* Custom LLM API Configuration */}
        <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-teal-700 dark:text-teal-400" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                AI 大模型与接口配置（支持 DeepSeek 等国产模型及任意 OpenAI 兼容协议）
              </h3>
            </div>
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              {llmConfig.hasApiKey
                ? llmConfig.maskedApiKey
                  ? `密钥已加密保存 (${llmConfig.maskedApiKey})`
                  : '使用服务端环境变量密钥'
                : activePreset.requiresApiKey
                  ? '尚未配置 API Key（当前为本地规则摘要）'
                  : '本地推理免密钥'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="llm-provider" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                模型服务商 (Provider)
              </label>
              <select
                id="llm-provider"
                value={provider}
                onChange={(e) => handleProviderChange(e.target.value as LlmProviderId)}
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100"
              >
                {PROVIDER_ORDER.map((id) => (
                  <option key={id} value={id}>
                    {LLM_PROVIDER_PRESETS[id].label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1">
                {activePreset.notes}
              </p>
            </div>

            <div>
              <label htmlFor="llm-base-url" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                API Base URL {provider === 'gemini' ? '（Gemini 原生 SDK 留空即可）' : ''}
              </label>
              <input
                id="llm-base-url"
                type="text"
                disabled={provider === 'gemini'}
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.deepseek.com/v1"
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100 disabled:opacity-50"
              />
            </div>

            <div>
              <label htmlFor="llm-model" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                主分析模型（摘要 / 简报 / 知识库问答）
              </label>
              <input
                id="llm-model"
                type="text"
                required
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="deepseek-chat"
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
              />
              {activePreset.suggestedModels.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-1.5">
                  {activePreset.suggestedModels.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setModel(m)}
                      className={`px-2 py-0.5 rounded text-[11px] font-mono border transition-colors ${
                        model === m
                          ? 'border-teal-700 bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300'
                          : 'border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label htmlFor="llm-fast-model" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                轻量分类模型（可选，留空同主模型）
              </label>
              <input
                id="llm-fast-model"
                type="text"
                value={fastModel}
                onChange={(e) => setFastModel(e.target.value)}
                placeholder={model || 'deepseek-chat'}
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div>
              <label htmlFor="llm-api-key" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                API Key（AES-256-GCM 加密保存在本地服务端，绝不回传明文）
              </label>
              <div className="flex gap-1.5">
                <div className="relative flex-1">
                  <input
                    id="llm-api-key"
                    type={showApiKey ? 'text' : 'password'}
                    value={apiKeyInput}
                    onChange={(e) => {
                      setApiKeyInput(e.target.value);
                      setClearApiKey(false);
                    }}
                    placeholder={
                      llmConfig.maskedApiKey
                        ? `已保存 (${llmConfig.maskedApiKey})，留空保留原密钥`
                        : '输入 sk-... 密钥'
                    }
                    className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 pl-3 pr-9 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
                  />
                  <button
                    type="button"
                    onClick={() => setShowApiKey((v) => !v)}
                    aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700"
                  >
                    {showApiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {llmConfig.maskedApiKey && (
                  <button
                    type="button"
                    onClick={() => {
                      setClearApiKey(true);
                      setApiKeyInput('');
                    }}
                    className="rounded-lg border border-neutral-200 dark:border-neutral-700 px-2.5 py-2 text-xs text-neutral-600 dark:text-neutral-300 hover:text-red-600 whitespace-nowrap"
                  >
                    {clearApiKey ? '将清除' : '清除'}
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="llm-embed-mode" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  语义向量 (Embedding)
                </label>
                <select
                  id="llm-embed-mode"
                  value={embeddingMode}
                  onChange={(e) => setEmbeddingMode(e.target.value as EmbeddingMode)}
                  className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-2.5 py-2 text-xs text-neutral-900 dark:text-neutral-100"
                >
                  <option value="local">本地 64 维向量（零成本）</option>
                  <option value="openai_compatible">OpenAI 兼容 /embeddings</option>
                  <option value="gemini">Gemini Embedding</option>
                </select>
              </div>
              <div>
                <label htmlFor="llm-embed-model" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  Embedding 模型名
                </label>
                <input
                  id="llm-embed-model"
                  type="text"
                  disabled={embeddingMode === 'local'}
                  value={embeddingModel}
                  onChange={(e) => setEmbeddingModel(e.target.value)}
                  placeholder="BAAI/bge-m3"
                  className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-2.5 py-2 text-xs font-mono text-neutral-900 dark:text-neutral-100 disabled:opacity-50"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-neutral-100 dark:border-neutral-800">
            <button
              type="button"
              onClick={handleTestLlm}
              disabled={testingLlm}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3.5 py-1.5 text-xs font-medium text-neutral-800 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-50"
            >
              {testingLlm ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400" aria-hidden="true" />
              )}
              测试大模型连通性
            </button>

            {llmTestResult && (
              <div
                className={`flex items-center gap-1.5 text-xs ${
                  llmTestResult.ok
                    ? 'text-teal-800 dark:text-teal-300'
                    : 'text-red-700 dark:text-red-400'
                }`}
              >
                {llmTestResult.ok ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <span>{llmTestResult.message}</span>
              </div>
            )}
          </div>
        </section>

        {/* Network Proxy Server Configuration */}
        <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-teal-700 dark:text-teal-400" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                网络代理服务器配置（HTTP / HTTPS / SOCKS5 / SOCKS4）
              </h3>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-700 dark:text-neutral-300 cursor-pointer">
              <input
                type="checkbox"
                checked={proxyEnabled}
                onChange={(e) => setProxyEnabled(e.target.checked)}
                className="accent-teal-700"
              />
              启用网络代理
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-neutral-500 dark:text-neutral-400 mr-1">常用客户端预设：</span>
            <button
              type="button"
              onClick={() => applyProxyPreset('http', '127.0.0.1', 7890)}
              className="rounded-md border border-neutral-200 dark:border-neutral-700 px-2.5 py-1 text-[11px] font-mono text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800"
            >
              Clash HTTP (7890)
            </button>
            <button
              type="button"
              onClick={() => applyProxyPreset('socks5', '127.0.0.1', 7891)}
              className="rounded-md border border-neutral-200 dark:border-neutral-700 px-2.5 py-1 text-[11px] font-mono text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800"
            >
              Clash SOCKS5 (7891)
            </button>
            <button
              type="button"
              onClick={() => applyProxyPreset('http', '127.0.0.1', 10809)}
              className="rounded-md border border-neutral-200 dark:border-neutral-700 px-2.5 py-1 text-[11px] font-mono text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800"
            >
              v2rayN HTTP (10809)
            </button>
            <button
              type="button"
              onClick={() => applyProxyPreset('socks5', '127.0.0.1', 10808)}
              className="rounded-md border border-neutral-200 dark:border-neutral-700 px-2.5 py-1 text-[11px] font-mono text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800"
            >
              v2rayN SOCKS5 (10808)
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className="sm:col-span-4">
              <label htmlFor="proxy-quick-url" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                快速粘贴代理地址（自动解析协议、主机与端口）
              </label>
              <input
                id="proxy-quick-url"
                type="text"
                value={proxyQuickUrl}
                onChange={(e) => handleQuickProxyUrlBlurOrPaste(e.target.value)}
                placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:10808"
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div>
              <label htmlFor="proxy-protocol" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                代理协议
              </label>
              <select
                id="proxy-protocol"
                value={proxyProtocol}
                onChange={(e) => setProxyProtocol(e.target.value as ProxyProtocol)}
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100"
              >
                <option value="http">HTTP</option>
                <option value="https">HTTPS</option>
                <option value="socks5">SOCKS5</option>
                <option value="socks4">SOCKS4</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="proxy-host" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                代理服务器地址
              </label>
              <input
                id="proxy-host"
                type="text"
                value={proxyHost}
                onChange={(e) => setProxyHost(e.target.value)}
                placeholder="127.0.0.1"
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div>
              <label htmlFor="proxy-port" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                端口
              </label>
              <input
                id="proxy-port"
                type="number"
                min={1}
                max={65535}
                value={proxyPort}
                onChange={(e) => setProxyPort(Number(e.target.value))}
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono tabular-nums text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="proxy-username" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                认证用户名（可选）
              </label>
              <input
                id="proxy-username"
                type="text"
                value={proxyUsername}
                onChange={(e) => setProxyUsername(e.target.value)}
                placeholder="无认证可留空"
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="proxy-password" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                认证密码（可选，加密保存）
              </label>
              <div className="flex gap-1.5">
                <input
                  id="proxy-password"
                  type="password"
                  value={proxyPassword}
                  onChange={(e) => {
                    setProxyPassword(e.target.value);
                    setClearProxyPassword(false);
                  }}
                  placeholder={proxyConfig.hasPassword ? '已加密保存，留空不修改' : '无认证可留空'}
                  className="flex-1 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
                />
                {proxyConfig.hasPassword && (
                  <button
                    type="button"
                    onClick={() => {
                      setClearProxyPassword(true);
                      setProxyPassword('');
                    }}
                    className="rounded-lg border border-neutral-200 dark:border-neutral-700 px-2.5 py-2 text-xs text-neutral-600 dark:text-neutral-300 hover:text-red-600 whitespace-nowrap"
                  >
                    {clearProxyPassword ? '将清除' : '清除'}
                  </button>
                )}
              </div>
            </div>

            <div className="sm:col-span-4">
              <label htmlFor="proxy-bypass" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                直连绕过列表 Bypass（逗号分隔，命中则不走代理）
              </label>
              <input
                id="proxy-bypass"
                type="text"
                value={proxyBypassHosts}
                onChange={(e) => setProxyBypassHosts(e.target.value)}
                placeholder="localhost,127.0.0.1,.local"
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-xs font-mono text-neutral-900 dark:text-neutral-100"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-neutral-700 dark:text-neutral-300">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={proxyApplyToSources}
                onChange={(e) => setProxyApplyToSources(e.target.checked)}
                className="accent-teal-700"
              />
              用于订阅源抓取（RSS / YouTube / 网页 / Telegram / X）
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={proxyApplyToLlm}
                onChange={(e) => setProxyApplyToLlm(e.target.checked)}
                className="accent-teal-700"
              />
              同时用于 AI 大模型 API 请求（OpenAI / 海外接口）
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-neutral-100 dark:border-neutral-800">
            <button
              type="button"
              onClick={handleTestProxy}
              disabled={testingProxy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3.5 py-1.5 text-xs font-medium text-neutral-800 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-50"
            >
              {testingProxy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Globe className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400" aria-hidden="true" />
              )}
              测试代理连通性
            </button>

            {proxyTestResult && (
              <div
                className={`flex items-center gap-1.5 text-xs ${
                  proxyTestResult.ok
                    ? 'text-teal-800 dark:text-teal-300'
                    : 'text-red-700 dark:text-red-400'
                }`}
              >
                {proxyTestResult.ok ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <span>{proxyTestResult.message}</span>
              </div>
            )}
          </div>
        </section>

        {/* Digest, Auto-Sync, Concurrency & Budget */}
        <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              并发抓取、后台自动同步与简报计划
            </h3>
            <label className="inline-flex items-center gap-2 text-xs text-neutral-700 dark:text-neutral-300 cursor-pointer">
              <input
                type="checkbox"
                checked={autoSyncEnabled}
                onChange={(e) => setAutoSyncEnabled(e.target.checked)}
                className="accent-teal-700"
              />
              开启后台定时同步与自动简报
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label htmlFor="set-sync-concurrency" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                并发抓取线程数 (1–20)
              </label>
              <input
                id="set-sync-concurrency"
                type="number"
                min={1}
                max={20}
                value={syncConcurrency}
                onChange={(e) => setSyncConcurrency(Number(e.target.value))}
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm tabular-nums text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div>
              <label htmlFor="set-digest-time" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                每日简报生成时间
              </label>
              <input
                id="set-digest-time"
                type="time"
                value={digestTime}
                onChange={(e) => setDigestTime(e.target.value)}
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm tabular-nums text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div>
              <label htmlFor="set-budget" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                每月 LLM 预算上限 (USD)
              </label>
              <input
                id="set-budget"
                type="number"
                min={1}
                max={200}
                value={budgetUsd}
                onChange={(e) => setBudgetUsd(Number(e.target.value))}
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm tabular-nums text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div>
              <label htmlFor="set-max-source" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                MMR 同源每日优先上限
              </label>
              <input
                id="set-max-source"
                type="number"
                min={1}
                max={20}
                value={maxPerSource}
                onChange={(e) => setMaxPerSource(Number(e.target.value))}
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm tabular-nums text-neutral-900 dark:text-neutral-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-2 border-t border-neutral-100 dark:border-neutral-800">
            <div>
              <label htmlFor="set-digest-max-total" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                每日简报总条目配额 (6–60)
              </label>
              <input
                id="set-digest-max-total"
                type="number"
                min={6}
                max={60}
                value={digestMaxTotal}
                onChange={(e) => setDigestMaxTotal(Number(e.target.value))}
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm tabular-nums text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div>
              <label htmlFor="set-digest-max-cat" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                单分类简报上限 (1–15)
              </label>
              <input
                id="set-digest-max-cat"
                type="number"
                min={1}
                max={15}
                value={digestMaxPerCategory}
                onChange={(e) => setDigestMaxPerCategory(Number(e.target.value))}
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm tabular-nums text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div className="sm:col-span-2 flex flex-col justify-center gap-2 text-xs text-neutral-700 dark:text-neutral-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={twoStageFunnelEnabled}
                  onChange={(e) => setTwoStageFunnelEnabled(e.target.checked)}
                  className="accent-teal-700"
                />
                启用两阶段 AI 漏斗（轻量模型批量初筛 → 仅高分条目深度精炼）
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={digestBilingual}
                  onChange={(e) => setDigestBilingual(e.target.checked)}
                  className="accent-teal-700"
                />
                定时简报默认生成中英双语对照版
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoFetchFullText}
                  onChange={(e) => setAutoFetchFullText(e.target.checked)}
                  className="accent-teal-700"
                />
                同步时自动对过短 RSS 摘要抓取网页原文全文（SSRF 校验保护）
              </label>
            </div>
          </div>

          <div>
            <label htmlFor="set-neg-topics" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
              屏蔽负向主题（逗号分隔）
            </label>
            <input
              id="set-neg-topics"
              type="text"
              value={negTopicInput}
              onChange={(e) => setNegTopicInput(e.target.value)}
              className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm text-neutral-900 dark:text-neutral-100"
            />
          </div>
        </section>

        {/* Push Notifications (Webhook / Telegram) */}
        <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-teal-700 dark:text-teal-400" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                每日简报与高优先级推送（Webhook / Telegram Bot）
              </h3>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-neutral-700 dark:text-neutral-300 cursor-pointer">
              <input
                type="checkbox"
                checked={notifyEnabled}
                onChange={(e) => setNotifyEnabled(e.target.checked)}
                className="accent-teal-700"
              />
              启用推送
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label htmlFor="notify-webhook" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                Webhook URL（支持飞书 / 钉钉 / 企业微信 / Server酱 / 自定义 JSON Webhook）
              </label>
              <input
                id="notify-webhook"
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div>
              <label htmlFor="notify-tg-token" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                Telegram Bot Token {notificationConfig.hasTelegramBotToken ? '（已加密保存）' : ''}
              </label>
              <input
                id="notify-tg-token"
                type="password"
                value={telegramBotToken}
                onChange={(e) => setTelegramBotToken(e.target.value)}
                placeholder={notificationConfig.hasTelegramBotToken ? '已保存，留空不修改' : '123456:ABC-DEF...'}
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div>
              <label htmlFor="notify-tg-chat" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                Telegram Chat ID
              </label>
              <input
                id="notify-tg-chat"
                type="text"
                value={telegramChatId}
                onChange={(e) => setTelegramChatId(e.target.value)}
                placeholder="例如 987654321"
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div>
              <label htmlFor="notify-quiet-start" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                免打扰开始时间
              </label>
              <input
                id="notify-quiet-start"
                type="time"
                value={quietStart}
                onChange={(e) => setQuietStart(e.target.value)}
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm tabular-nums text-neutral-900 dark:text-neutral-100"
              />
            </div>

            <div>
              <label htmlFor="notify-quiet-end" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                免打扰结束时间
              </label>
              <input
                id="notify-quiet-end"
                type="time"
                value={quietEnd}
                onChange={(e) => setQuietEnd(e.target.value)}
                className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm tabular-nums text-neutral-900 dark:text-neutral-100"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={handleTestNotification}
              className="rounded-lg border border-neutral-200 dark:border-neutral-700 px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800"
            >
              发送测试推送（使用最新简报）
            </button>
            {notifyTestMsg && (
              <span className="text-xs text-neutral-600 dark:text-neutral-300">{notifyTestMsg}</span>
            )}
          </div>
        </section>

        {/* Interest Profile Weights Overview */}
        <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-3">
          <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
            实时兴趣画像权重（由浏览、收藏与反馈自动学习）
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            {Object.entries(interestProfile.topicWeights)
              .sort((a, b) => b[1] - a[1])
              .map(([topic, w]) => (
                <div key={topic} className="flex items-center justify-between gap-3">
                  <span className="text-neutral-700 dark:text-neutral-300">{topic}</span>
                  <div className="flex items-center gap-2 w-36">
                    <div className="flex-1 h-1.5 rounded-full bg-neutral-100 dark:bg-neutral-800 overflow-hidden">
                      <div
                        className="h-full bg-teal-700 rounded-full"
                        style={{ width: `${Math.round(w * 100)}%` }}
                      />
                    </div>
                    <span className="font-mono tabular-nums text-neutral-500 w-9 text-right">
                      {w.toFixed(2)}
                    </span>
                  </div>
                </div>
              ))}
          </div>
        </section>

        {/* 8-Factor Ranking Formula Weights */}
        <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              8 因子推荐打分权重
            </h3>
            <button
              type="button"
              onClick={() => setWeights(DEFAULT_RANKING_WEIGHTS)}
              className="text-xs text-teal-700 dark:text-teal-400 hover:underline"
            >
              恢复默认公式权重
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {(Object.keys(WEIGHT_LABELS) as Array<keyof RankingWeights>).map((key) => (
              <div key={key} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor={`weight-${key}`} className="text-neutral-700 dark:text-neutral-300">
                    {WEIGHT_LABELS[key]}
                  </label>
                  <span className="font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
                    {weights[key].toFixed(2)}
                  </span>
                </div>
                <input
                  id={`weight-${key}`}
                  type="range"
                  min={0}
                  max={0.5}
                  step={0.05}
                  value={weights[key]}
                  onChange={(e) =>
                    setWeights((prev) => ({ ...prev, [key]: Number(e.target.value) }))
                  }
                  className="w-full accent-teal-700"
                />
              </div>
            ))}
          </div>
        </section>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-teal-700 px-5 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
          >
            {saving ? '保存并重算中...' : '保存配置并重算排序'}
          </button>
        </div>
      </form>

      {/* Access Password Lock & Data Portability */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-teal-700 dark:text-teal-400" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              工作区访问密码锁（可选）
            </h3>
          </div>
          {appSettings.passwordEnabled ? (
            <div className="space-y-3">
              <p className="text-xs text-teal-800 dark:text-teal-300 flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" /> 已启用密码保护
              </p>
              <button
                type="button"
                onClick={handleDisablePassword}
                className="rounded-lg border border-neutral-200 dark:border-neutral-700 px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800"
              >
                关闭本地密码锁
              </button>
            </div>
          ) : (
            <form onSubmit={handleEnablePassword} className="space-y-2.5">
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                公网部署或共享主机时，可设置单用户访问密码（服务端 scrypt 哈希校验）。
              </p>
              <div className="flex gap-2">
                <label htmlFor="setup-workspace-pass" className="sr-only">
                  设置访问密码
                </label>
                <input
                  id="setup-workspace-pass"
                  type="password"
                  minLength={4}
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="至少 4 位密码"
                  className="flex-1 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-1.5 text-xs text-neutral-900 dark:text-neutral-100"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 px-3 py-1.5 text-xs font-medium whitespace-nowrap"
                >
                  启用锁屏
                </button>
              </div>
            </form>
          )}
          {authMsg && <p className="text-xs text-neutral-600 dark:text-neutral-300">{authMsg}</p>}
        </section>

        <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-3">
          <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
            数据导出与迁移（Lite → Standard）
          </h3>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
            一键导出全部订阅源、条目、已读状态、收藏笔记与兴趣画像 JSON，用于备份或迁移至 PostgreSQL。
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" /> 导出全部个人数据 (JSON)
            </button>

            <button
              type="button"
              onClick={handleResetDemo}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 px-3 py-1.5 text-xs font-medium text-neutral-600 dark:text-neutral-400 hover:text-red-700 hover:border-red-300"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> 重置演示数据
            </button>
          </div>
        </section>
      </div>

      {/* Built-in MCP Server Integration Card */}
      <section className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Plug className="h-4 w-4 text-teal-700 dark:text-teal-400" aria-hidden="true" />
            <div>
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                内置 MCP Server（供 Claude Code / Cursor 等外部 AI 助手调用）
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                标准 JSON-RPC 2.0 MCP 接口，暴露 {mcpConfig?.toolsCount ?? 6} 个情报查询/同步工具与 2 个实时资源。
              </p>
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-700 dark:text-neutral-300 cursor-pointer shrink-0">
            <input
              type="checkbox"
              disabled={mcpBusy}
              checked={mcpConfig?.enabled ?? true}
              onChange={(e) => handleUpdateMcp({ enabled: e.target.checked })}
              className="accent-teal-700"
            />
            {mcpConfig?.enabled ?? true ? 'MCP 服务已启用' : 'MCP 服务已关闭'}
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-[#FAFAF8] dark:bg-neutral-900/60 p-3 space-y-1.5">
            <div className="text-neutral-500 dark:text-neutral-400">MCP Endpoint (Streamable HTTP POST)</div>
            <div className="font-mono text-neutral-900 dark:text-neutral-100 break-all">
              {mcpEndpointUrl}
            </div>
          </div>

          <div className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-[#FAFAF8] dark:bg-neutral-900/60 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-neutral-500 dark:text-neutral-400">Bearer Token 鉴权</span>
              <span className="font-mono text-neutral-700 dark:text-neutral-300">
                {mcpConfig?.hasToken ? mcpConfig.maskedToken : '未设置（跟随工作区登录态）'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={mcpBusy}
                onClick={() => handleUpdateMcp({ rotateToken: true })}
                className="inline-flex items-center gap-1 rounded-md border border-teal-700/40 bg-teal-50/70 dark:bg-teal-950/40 px-2.5 py-1 text-[11px] font-medium text-teal-800 dark:text-teal-300 hover:bg-teal-100/80 disabled:opacity-50 whitespace-nowrap"
              >
                <KeyRound className="h-3 w-3" aria-hidden="true" />
                {mcpConfig?.hasToken ? '轮换 Token' : '生成 MCP Token'}
              </button>
              {mcpConfig?.hasToken && (
                <button
                  type="button"
                  disabled={mcpBusy}
                  onClick={() => handleUpdateMcp({ clearToken: true })}
                  className="rounded-md border border-neutral-200 dark:border-neutral-700 px-2.5 py-1 text-[11px] text-neutral-600 dark:text-neutral-300 hover:text-red-600 whitespace-nowrap"
                >
                  清除 Token
                </button>
              )}
            </div>
          </div>
        </div>

        {mcpPlainToken && (
          <div
            role="status"
            className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 p-3 space-y-2 text-xs"
          >
            <div className="font-medium text-amber-900 dark:text-amber-200">
              新生成的 MCP Token（仅展示这一次，请立即复制）：
            </div>
            <div className="flex items-center justify-between gap-2">
              <code className="font-mono text-neutral-900 dark:text-neutral-100 break-all">
                {mcpPlainToken}
              </code>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(mcpPlainToken);
                  setMcpCopiedToken(true);
                  setTimeout(() => setMcpCopiedToken(false), 2000);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-amber-400 dark:border-amber-700 bg-white dark:bg-neutral-900 px-2.5 py-1 text-[11px] font-medium text-neutral-800 dark:text-neutral-100 shrink-0 whitespace-nowrap"
              >
                <Copy className="h-3 w-3" aria-hidden="true" />
                {mcpCopiedToken ? '已复制' : '复制 Token'}
              </button>
            </div>
          </div>
        )}

        {mcpMsg && (
          <p role="status" className="text-xs text-teal-800 dark:text-teal-300">
            {mcpMsg}
          </p>
        )}

        <div className="text-xs text-neutral-600 dark:text-neutral-400 space-y-1">
          <div>
            可用工具：<span className="font-mono">get_must_read</span> ·{' '}
            <span className="font-mono">search_intelligence</span> ·{' '}
            <span className="font-mono">get_latest_digest</span> ·{' '}
            <span className="font-mono">get_item_detail</span> ·{' '}
            <span className="font-mono">list_profiles_and_sources</span> ·{' '}
            <span className="font-mono">trigger_sync</span>
          </div>
          <div>
            可用资源：<span className="font-mono">beacondesk://digest/latest</span> ·{' '}
            <span className="font-mono">beacondesk://inbox/must-read</span>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-neutral-700 dark:text-neutral-300">
              Claude Code / Cursor 客户端配置示例 (JSON)
            </span>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(mcpClientSnippet);
                setMcpCopiedSnippet(true);
                setTimeout(() => setMcpCopiedSnippet(false), 2000);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-neutral-200 dark:border-neutral-700 px-2.5 py-1 text-[11px] font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 whitespace-nowrap"
            >
              <Copy className="h-3 w-3" aria-hidden="true" />
              {mcpCopiedSnippet ? '已复制配置' : '复制配置 JSON'}
            </button>
          </div>
          <pre className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-[#FAFAF8] dark:bg-neutral-900 p-3 text-[11px] font-mono text-neutral-800 dark:text-neutral-200 overflow-x-auto">
            {mcpClientSnippet}
          </pre>
        </div>
      </section>
    </div>
  );
};

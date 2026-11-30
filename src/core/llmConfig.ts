import { XMLParser } from 'fast-xml-parser';
import type { LlmProviderId } from './types';
import { validateExternalFetchUrl } from './urlAndSanitize';

export interface LlmProviderPreset {
  id: LlmProviderId;
  label: string;
  protocol: 'gemini' | 'openai_compatible';
  defaultBaseUrl: string;
  defaultModel: string;
  defaultFastModel: string;
  suggestedModels: string[];
  defaultEmbeddingModel: string;
  requiresApiKey: boolean;
  notes: string;
}

export const LLM_PROVIDER_PRESETS: Record<LlmProviderId, LlmProviderPreset> = {
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek (深度求索)',
    protocol: 'openai_compatible',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    defaultFastModel: 'deepseek-chat',
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner'],
    defaultEmbeddingModel: '',
    requiresApiKey: true,
    notes: '官方 OpenAI 兼容接口，支持 DeepSeek-V3 (deepseek-chat) 与 DeepSeek-R1 (deepseek-reasoner)',
  },
  qwen: {
    id: 'qwen',
    label: '通义千问 (阿里云百炼)',
    protocol: 'openai_compatible',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    defaultFastModel: 'qwen-turbo',
    suggestedModels: ['qwen-plus', 'qwen-turbo', 'qwen-max', 'qwen3-235b-a22b'],
    defaultEmbeddingModel: 'text-embedding-v3',
    requiresApiKey: true,
    notes: '阿里云百炼 DashScope OpenAI 兼容端点，支持通义千问与 text-embedding-v3',
  },
  kimi: {
    id: 'kimi',
    label: 'Kimi (月之暗面 Moonshot)',
    protocol: 'openai_compatible',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    defaultFastModel: 'moonshot-v1-8k',
    suggestedModels: ['moonshot-v1-8k', 'moonshot-v1-32k', 'kimi-latest'],
    defaultEmbeddingModel: '',
    requiresApiKey: true,
    notes: 'Moonshot AI 官方接口，长上下文与中文摘要表现稳定',
  },
  zhipu: {
    id: 'zhipu',
    label: '智谱 AI (GLM)',
    protocol: 'openai_compatible',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
    defaultFastModel: 'glm-4-flash',
    suggestedModels: ['glm-4-flash', 'glm-4-plus', 'glm-4-air'],
    defaultEmbeddingModel: 'embedding-3',
    requiresApiKey: true,
    notes: '智谱开放平台 v4 接口，glm-4-flash 成本极低，适合高频资讯批处理',
  },
  siliconflow: {
    id: 'siliconflow',
    label: '硅基流动 (SiliconFlow)',
    protocol: 'openai_compatible',
    defaultBaseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    defaultFastModel: 'Qwen/Qwen2.5-7B-Instruct',
    suggestedModels: [
      'deepseek-ai/DeepSeek-V3',
      'deepseek-ai/DeepSeek-R1',
      'Qwen/Qwen2.5-72B-Instruct',
      'Qwen/Qwen2.5-7B-Instruct',
    ],
    defaultEmbeddingModel: 'BAAI/bge-m3',
    requiresApiKey: true,
    notes: '国内聚合推理平台，一站式支持 DeepSeek / Qwen 与 BAAI/bge-m3 向量模型',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    protocol: 'openai_compatible',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    defaultFastModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
    defaultEmbeddingModel: 'text-embedding-3-small',
    requiresApiKey: true,
    notes: 'OpenAI 官方接口',
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    protocol: 'gemini',
    defaultBaseUrl: '',
    defaultModel: 'gemini-4-hydrogen',
    defaultFastModel: 'gemini-4-hydrogen',
    suggestedModels: ['gemini-4-hydrogen', 'gemini-2.5-flash', 'gemini-2.5-pro'],
    defaultEmbeddingModel: 'gemini-embedding-2',
    requiresApiKey: true,
    notes: 'Google GenAI 原生 SDK（可读取服务端 GEMINI_API_KEY 或在此覆盖）',
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama (本地大模型)',
    protocol: 'openai_compatible',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    defaultFastModel: 'qwen2.5:7b',
    suggestedModels: ['qwen2.5:7b', 'deepseek-r1:7b', 'llama3.1:8b'],
    defaultEmbeddingModel: 'nomic-embed-text',
    requiresApiKey: false,
    notes: '本地离线推理（需本机运行 Ollama 并开启 11434 端口），无需外发数据',
  },
  custom: {
    id: 'custom',
    label: '自定义 OpenAI 兼容接口',
    protocol: 'openai_compatible',
    defaultBaseUrl: '',
    defaultModel: '',
    defaultFastModel: '',
    suggestedModels: [],
    defaultEmbeddingModel: '',
    requiresApiKey: true,
    notes: '支持火山方舟、MiniMax、零一万物、OneAPI / NewAPI 等任意兼容 /v1/chat/completions 的服务',
  },
};

export function validateLlmBaseUrl(
  provider: LlmProviderId,
  rawBaseUrl: string
): { ok: true; baseUrl: string } | { ok: false; error: string } {
  if (provider === 'gemini') {
    return { ok: true, baseUrl: '' };
  }
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ok: false, error: '请填写接口 Base URL（例如 https://api.deepseek.com/v1）' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Base URL 格式无效' };
  }

  if (provider === 'ollama') {
    const allowedLocal =
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === 'host.docker.internal';
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Ollama 地址仅支持 http 或 https 协议' };
    }
    if (!allowedLocal) {
      const ext = validateExternalFetchUrl(trimmed);
      if (!ext.ok) return { ok: false, error: ext.reason };
    }
    return { ok: true, baseUrl: trimmed };
  }

  const check = validateExternalFetchUrl(trimmed);
  if (!check.ok) {
    return { ok: false, error: check.reason };
  }
  return { ok: true, baseUrl: trimmed };
}

export function maskSecret(secret: string): string {
  const s = secret.trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

/**
 * Strips <think>...</think> reasoning tags (DeepSeek-R1 / QwQ) and markdown code fences,
 * then parses the JSON object returned by an LLM.
 */
export function extractJsonFromLlmText<T = Record<string, unknown>>(rawText: string): T {
  const cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```json\s*/gi, '')
    .replace(/```\s*/g, '')
    .trim();

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      const slice = cleaned.slice(firstBrace, lastBrace + 1);
      return JSON.parse(slice) as T;
    }
    throw new Error('模型未返回有效的 JSON 结构');
  }
}

export interface OpmlFeedEntry {
  title: string;
  xmlUrl: string;
  htmlUrl?: string;
  category: string;
}

export function parseOpmlFeeds(opmlXml: string): OpmlFeedEntry[] {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    trimValues: true,
  });
  const doc = parser.parse(opmlXml) as Record<string, unknown>;
  const opml = doc.opml as Record<string, unknown> | undefined;
  const body = opml?.body as Record<string, unknown> | undefined;
  if (!body) return [];

  const results: OpmlFeedEntry[] = [];
  const walk = (node: unknown, parentCategory: string) => {
    if (!node) return;
    const list = Array.isArray(node) ? node : [node];
    for (const entry of list) {
      if (typeof entry !== 'object' || entry === null) continue;
      const obj = entry as Record<string, unknown>;
      const title = String(obj['@_title'] || obj['@_text'] || '').trim();
      const xmlUrl = String(obj['@_xmlUrl'] || '').trim();
      const htmlUrl = String(obj['@_htmlUrl'] || '').trim();

      if (xmlUrl && validateExternalFetchUrl(xmlUrl).ok) {
        results.push({
          title: title || new URL(xmlUrl).hostname,
          xmlUrl,
          htmlUrl: htmlUrl || undefined,
          category: parentCategory || 'IT/编程',
        });
      }
      if (obj.outline) {
        walk(obj.outline, title || parentCategory);
      }
    }
  };

  walk(body.outline, 'IT/编程');
  return results;
}

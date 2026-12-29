import type { SourceType } from '../core/types';

export function formatRelativeTime(isoString: string | null): string {
  if (!isoString) return '未同步';
  const ts = Date.parse(isoString);
  if (Number.isNaN(ts)) return isoString;
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  return isoString.slice(0, 10);
}

export function formatSourceTypeLabel(type: SourceType): string {
  const labels: Record<SourceType, string> = {
    rss: 'RSS',
    news_site: '新闻站',
    youtube: 'YouTube',
    email: 'Email',
    feedly: 'Feedly',
    x: 'X',
    telegram: 'Telegram',
    github: 'GitHub',
    reddit: 'Reddit',
  };
  return labels[type] || type;
}

export function safeExternalHref(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return '#';
  } catch {
    return '#';
  }
}

import type { DailyDigest } from '../core/types';
import { validateExternalFetchUrl } from '../core/urlAndSanitize';
import { safeExternalFetch } from './connectors';
import { getAppSettings, getDb, getNotificationConfig, listDigests, listSources } from './db';
import { batchEnrichItems, generateDailyDigest, syncSingleSource } from './pipeline';

export interface SchedulerStatus {
  running: boolean;
  autoSyncEnabled: boolean;
  lastTickAt: string | null;
  lastAutoDigestDate: string | null;
  lastError: string | null;
}

const state: SchedulerStatus = {
  running: false,
  autoSyncEnabled: true,
  lastTickAt: null,
  lastAutoDigestDate: null,
  lastError: null,
};

let timerHandle: ReturnType<typeof setInterval> | null = null;
let ticking = false;
let activeTickPromise: Promise<void> | null = null;
let stopRequested = false;

function parseScheduleIntervalMinutes(schedule: string): number {
  const s = schedule.trim();
  const everyMin = /^\*\/(\d+)\s+\*\s+\*\s+\*\s+\*$/.exec(s);
  if (everyMin) return Math.max(1, Number(everyMin[1]));
  if (s === '0 * * * *') return 60;
  return 15;
}

function isQuietHours(startHHMM: string, endHHMM: string, now: Date): boolean {
  const toMin = (v: string) => {
    const [h, m] = v.split(':').map(Number);
    return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
  };
  const cur = now.getHours() * 60 + now.getMinutes();
  const s = toMin(startHHMM);
  const e = toMin(endHHMM);
  if (s <= e) return cur >= s && cur < e;
  return cur >= s || cur < e;
}

export async function dispatchDigestNotification(digest: DailyDigest, forceTest = false): Promise<{
  sent: boolean;
  channels: string[];
  error?: string;
}> {
  const db = getDb();
  const cfg = getNotificationConfig(db);
  if (!forceTest && !cfg.enabled) {
    return { sent: false, channels: [] };
  }
  if (!forceTest && isQuietHours(cfg.quietHoursStart, cfg.quietHoursEnd, new Date())) {
    return { sent: false, channels: [], error: '当前处于免打扰时段' };
  }

  const channels: string[] = [];
  const errors: string[] = [];

  const trendLines =
    digest.keyTrends && digest.keyTrends.length > 0
      ? ['', '核心趋势：', ...digest.keyTrends.slice(0, 3).map((t) => `• ${t.theme}：${t.summary}`)]
      : [];

  const textSummary = [
    `📡 ${digest.headline}`,
    '',
    digest.overview,
    ...trendLines,
    '',
    '今日必读 Top 3：',
    ...digest.mustRead.slice(0, 3).map((m, i) => `${i + 1}. ${m.title} (${m.sourceName})\n${m.url}`),
  ].join('\n');

  if (cfg.webhookUrl) {
    const urlCheck = validateExternalFetchUrl(cfg.webhookUrl);
    if (!urlCheck.ok) {
      errors.push(`Webhook URL 无效：${urlCheck.reason}`);
    } else {
      try {
        const res = await safeExternalFetch(cfg.webhookUrl, {
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 10_000,
        });
        // safeExternalFetch only sends GET; send POST directly after SSRF check
        void res;
      } catch {
        // ignore GET fallback
      }
      try {
        const postRes = await fetch(urlCheck.url.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            msgtype: 'text',
            text: { content: textSummary },
            title: digest.headline,
            content: textSummary,
          }),
        });
        if (!postRes.ok) {
          errors.push(`Webhook 返回 HTTP ${postRes.status}`);
        } else {
          channels.push('Webhook');
        }
      } catch (err) {
        errors.push(`Webhook 推送失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  if (cfg.telegramBotToken && cfg.telegramChatId) {
    try {
      const tgRes = await fetch(
        `https://api.telegram.org/bot${cfg.telegramBotToken}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: cfg.telegramChatId,
            text: textSummary.slice(0, 4000),
            disable_web_page_preview: true,
          }),
        }
      );
      if (!tgRes.ok) {
        errors.push(`Telegram 推送返回 HTTP ${tgRes.status}`);
      } else {
        channels.push('Telegram');
      }
    } catch (err) {
      errors.push(`Telegram 推送失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (channels.length === 0 && errors.length === 0) {
    return { sent: false, channels: [], error: '尚未填写 Webhook URL 或 Telegram Bot 推送参数' };
  }
  return {
    sent: channels.length > 0,
    channels,
    error: errors.length > 0 ? errors.join('；') : undefined,
  };
}

async function runSchedulerTick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const db = getDb();
    const settings = getAppSettings(db);
    state.autoSyncEnabled = settings.autoSyncEnabled;
    state.lastTickAt = new Date().toISOString();
    if (!settings.autoSyncEnabled) return;

    const nowMs = Date.now();
    const sources = listSources(db).filter((s) => s.enabled);
    const dueSources = sources.filter((s) => {
      const intervalMin = parseScheduleIntervalMinutes(s.schedule);
      const effectiveIntervalMin =
        s.consecutiveFailures >= 3
          ? Math.max(30, intervalMin)
          : s.consecutiveFailures >= 1
            ? Math.max(5, intervalMin)
            : intervalMin;
      const lastSyncMs = s.lastSyncAt ? Date.parse(s.lastSyncAt) : 0;
      return nowMs - lastSyncMs >= effectiveIntervalMin * 60_000;
    });

    if (dueSources.length > 0 && !stopRequested) {
      const concurrency = Math.max(
        1,
        Math.min(12, settings.syncConcurrency ?? 6, dueSources.length)
      );
      let cursor = 0;
      const runWorker = async () => {
        while (!stopRequested) {
          const idx = cursor++;
          if (idx >= dueSources.length) break;
          await syncSingleSource(dueSources[idx].id);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
    }

    // Check daily digest time (HH:MM)
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);
    const [targetH, targetM] = (settings.digestTime || '08:00').split(':').map(Number);
    const dueDigest =
      now.getHours() > (targetH || 8) ||
      (now.getHours() === (targetH || 8) && now.getMinutes() >= (targetM || 0));

    if (dueDigest && state.lastAutoDigestDate !== todayStr) {
      const existingToday = listDigests(db, 1)[0];
      if (!existingToday || !existingToday.generatedAt.startsWith(todayStr)) {
        try {
          await batchEnrichItems(6);
        } catch {
          // Continue digest generation cleanly even if AI enrichment fails or lacks key
        }
        const digest = await generateDailyDigest();
        await dispatchDigestNotification(digest, false);
      }
      state.lastAutoDigestDate = todayStr;
    }
    state.lastError = null;
  } catch (err) {
    state.lastError = err instanceof Error ? err.message : String(err);
  } finally {
    ticking = false;
  }
}

export function startBackgroundScheduler(): void {
  if (timerHandle) return;
  stopRequested = false;
  state.running = true;
  // Run check every 60 seconds (never immediately blocks server boot)
  timerHandle = setInterval(() => {
    activeTickPromise = runSchedulerTick().finally(() => {
      activeTickPromise = null;
    });
  }, 60_000);
  timerHandle.unref?.();
}

export async function stopBackgroundScheduler(): Promise<void> {
  stopRequested = true;
  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }
  state.running = false;
  if (activeTickPromise) {
    await activeTickPromise.catch(() => {});
  }
}

export function getSchedulerStatus(): SchedulerStatus {
  const db = getDb();
  const settings = getAppSettings(db);
  return { ...state, autoSyncEnabled: settings.autoSyncEnabled };
}

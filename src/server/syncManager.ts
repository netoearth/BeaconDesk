import crypto from 'node:crypto';
import type { SyncProgressSnapshot } from '../core/types';
import { getAppSettings, getDb, listSources } from './db';
import { syncAllEnabledSources, type SyncReport } from './pipeline';
import { isProxyActiveFor } from './proxy';

let activeAbortController: AbortController | null = null;
let activeSyncPromise: Promise<SyncReport[]> | null = null;
let startedAtMs = 0;

let latestSnapshot: SyncProgressSnapshot = {
  runId: '',
  status: 'idle',
  startedAt: null,
  finishedAt: null,
  concurrency: 6,
  total: 0,
  completed: 0,
  succeeded: 0,
  failed: 0,
  cancelled: 0,
  itemsFetched: 0,
  itemsNew: 0,
  itemsDeduped: 0,
  activeSources: [],
  recentEvents: [],
  elapsedMs: 0,
  proxyActive: false,
};

export function getSyncProgress(): SyncProgressSnapshot {
  return {
    ...latestSnapshot,
    activeSources: [...latestSnapshot.activeSources],
    recentEvents: [...latestSnapshot.recentEvents],
    elapsedMs:
      latestSnapshot.status === 'running' && startedAtMs > 0
        ? Date.now() - startedAtMs
        : latestSnapshot.elapsedMs,
  };
}

export function startTrackedConcurrentSync(options?: { concurrency?: number }): {
  started: boolean;
  alreadyRunning: boolean;
  progress: SyncProgressSnapshot;
  promise: Promise<SyncReport[]>;
} {
  if (activeSyncPromise && latestSnapshot.status === 'running') {
    return {
      started: false,
      alreadyRunning: true,
      progress: getSyncProgress(),
      promise: activeSyncPromise,
    };
  }

  const db = getDb();
  const settings = getAppSettings(db);
  const enabledSources = listSources(db).filter((s) => s.enabled);
  const concurrency = Math.max(
    1,
    Math.min(20, Math.round(options?.concurrency ?? settings.syncConcurrency ?? 6))
  );

  const runId = `sync-${crypto.randomUUID().slice(0, 8)}`;
  const nowIso = new Date().toISOString();
  startedAtMs = Date.now();
  const abortController = new AbortController();
  activeAbortController = abortController;

  latestSnapshot = {
    runId,
    status: enabledSources.length === 0 ? 'completed' : 'running',
    startedAt: nowIso,
    finishedAt: enabledSources.length === 0 ? nowIso : null,
    concurrency,
    total: enabledSources.length,
    completed: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    itemsFetched: 0,
    itemsNew: 0,
    itemsDeduped: 0,
    activeSources: [],
    recentEvents: [],
    elapsedMs: 0,
    proxyActive: isProxyActiveFor('sources'),
  };

  if (enabledSources.length === 0) {
    const emptyPromise = Promise.resolve<SyncReport[]>([]);
    activeAbortController = null;
    activeSyncPromise = null;
    return {
      started: true,
      alreadyRunning: false,
      progress: getSyncProgress(),
      promise: emptyPromise,
    };
  }

  const runPromise = syncAllEnabledSources({
    concurrency,
    signal: abortController.signal,
    onSourceStart: (src) => {
      if (!latestSnapshot.activeSources.some((a) => a.id === src.id)) {
        latestSnapshot.activeSources.push({ id: src.id, name: src.name });
      }
    },
    onSourceComplete: (rep) => {
      latestSnapshot.activeSources = latestSnapshot.activeSources.filter((a) => a.id !== rep.sourceId);
      latestSnapshot.completed++;
      if (rep.status === 'success') latestSnapshot.succeeded++;
      else if (rep.status === 'failed') latestSnapshot.failed++;
      else latestSnapshot.cancelled++;

      latestSnapshot.itemsFetched += rep.itemsFetched;
      latestSnapshot.itemsNew += rep.itemsNew;
      latestSnapshot.itemsDeduped += rep.itemsDeduped;
      latestSnapshot.recentEvents.unshift({
        sourceId: rep.sourceId,
        sourceName: rep.sourceName,
        status: rep.status,
        itemsFetched: rep.itemsFetched,
        itemsNew: rep.itemsNew,
        itemsDeduped: rep.itemsDeduped,
        durationMs: rep.durationMs,
        error: rep.error,
      });
      if (latestSnapshot.recentEvents.length > 12) {
        latestSnapshot.recentEvents.length = 12;
      }
    },
  })
    .then((reports) => {
      latestSnapshot.activeSources = [];
      latestSnapshot.finishedAt = new Date().toISOString();
      latestSnapshot.elapsedMs = Date.now() - startedAtMs;
      latestSnapshot.status = abortController.signal.aborted ? 'cancelled' : 'completed';
      return reports;
    })
    .catch((err) => {
      latestSnapshot.activeSources = [];
      latestSnapshot.finishedAt = new Date().toISOString();
      latestSnapshot.elapsedMs = Date.now() - startedAtMs;
      latestSnapshot.status = abortController.signal.aborted ? 'cancelled' : 'error';
      throw err;
    })
    .finally(() => {
      if (activeAbortController === abortController) {
        activeAbortController = null;
      }
      if (activeSyncPromise === runPromise) {
        activeSyncPromise = null;
      }
    });

  activeSyncPromise = runPromise;

  return {
    started: true,
    alreadyRunning: false,
    progress: getSyncProgress(),
    promise: runPromise,
  };
}

export async function cancelTrackedConcurrentSync(waitForIdle = false): Promise<SyncProgressSnapshot> {
  if (activeAbortController) {
    activeAbortController.abort();
  }
  if (latestSnapshot.status === 'running') {
    latestSnapshot.status = 'cancelled';
    latestSnapshot.finishedAt = new Date().toISOString();
    latestSnapshot.elapsedMs = startedAtMs > 0 ? Date.now() - startedAtMs : latestSnapshot.elapsedMs;
  }
  if (waitForIdle && activeSyncPromise) {
    await activeSyncPromise.catch(() => {});
  }
  return getSyncProgress();
}

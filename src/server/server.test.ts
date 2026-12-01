import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb } from './db';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beacondesk-test-'));
process.env.BEACON_DATA_DIR = tempDir;
process.env.BEACON_EMBEDDED = '1';

test('Server API: 688-feed OPML import + dedup, batch invalid delete, category CRUD, AI auto-organize, and digest synthesis', async () => {
  const { startServer } = await import('../../server');
  const srv = await startServer({ port: 0, host: '127.0.0.1', isDesktop: true });
  const baseUrl = `http://127.0.0.1:${srv.port}`;

  try {
    // 1. Test 688-feed OPML import without 60-feed truncation + deduplication
    const outlines = Array.from({ length: 685 }, (_, i) => {
      const url = `https://blog-${i + 1}.example.org/feed.xml`;
      return `<outline type="rss" text="Source ${i + 1}" title="Source ${i + 1}" xmlUrl="${url}" />`;
    });
    // Add 2 internal duplicates + 1 invalid SSRF URL => 688 outlines
    const opmlXml = `<?xml version="1.0" encoding="UTF-8"?>
    <opml version="2.0">
      <body>
        <outline text="硬件/机器人">
          ${outlines.join('\n')}
          <outline type="rss" text="Dup 1" xmlUrl="https://blog-1.example.org/feed.xml/" />
          <outline type="rss" text="Dup 2" xmlUrl="https://blog-2.example.org/feed.xml?utm_source=test" />
          <outline type="rss" text="Private SSRF" xmlUrl="http://192.168.1.50/rss.xml" />
        </outline>
      </body>
    </opml>`;

    const importRes = await fetch(`${baseUrl}/api/sources/import-opml`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ opmlXml, autoCategorize: false }),
    });
    assert.equal(importRes.status, 200);
    const importJson = (await importRes.json()) as {
      added: number;
      totalParsed: number;
      uniqueValidCount: number;
      internalDuplicates: number;
      invalidCount: number;
    };
    assert.equal(importJson.totalParsed, 688);
    assert.equal(importJson.uniqueValidCount, 685);
    assert.equal(importJson.internalDuplicates, 2);
    assert.equal(importJson.invalidCount, 1);
    assert.equal(importJson.added, 685);

    // Re-importing same OPML must add 0 and skip 685 existing duplicates
    const reimportRes = await fetch(`${baseUrl}/api/sources/import-opml`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ opmlXml, autoCategorize: false }),
    });
    assert.equal(reimportRes.status, 200);
    const reimportJson = (await reimportRes.json()) as {
      added: number;
      existingDuplicates: number;
    };
    assert.equal(reimportJson.added, 0);
    assert.equal(reimportJson.existingDuplicates, 685);

    // 2. Batch validate & batch delete invalid sources
    const addBadRes = await fetch(`${baseUrl}/api/sources`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'rss',
        name: 'Broken Feed Source',
        category: '其他',
        config: { url: 'https://broken.invalid.example/rss' },
      }),
    });
    assert.equal(addBadRes.status, 201);
    const { source: badSource } = (await addBadRes.json()) as { source: { id: string } };

    // Mark failing via validate-batch (offline container fails DNS/fetch cleanly)
    const valRes = await fetch(`${baseUrl}/api/sources/validate-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceIds: [badSource.id], probeNetwork: true }),
    });
    assert.equal(valRes.status, 200);
    const valJson = (await valRes.json()) as { invalid: number; invalidIds: string[] };
    assert.equal(valJson.invalid, 1);
    assert.deepEqual(valJson.invalidIds, [badSource.id]);

    const delRes = await fetch(`${baseUrl}/api/sources/batch-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'invalid' }),
    });
    assert.equal(delRes.status, 200);
    const delJson = (await delRes.json()) as { deletedCount: number };
    assert.ok(delJson.deletedCount >= 1);

    // 3. Category CRUD: create, rename (with slashes too), delete (moves items/sources to '其他')
    const createCatRes = await fetch(`${baseUrl}/api/categories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '量子计算' }),
    });
    assert.equal(createCatRes.status, 201);

    const renameCatRes = await fetch(`${baseUrl}/api/categories`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldName: '量子计算', newName: '量子/前沿物理' }),
    });
    assert.equal(renameCatRes.status, 200);
    const renameJson = (await renameCatRes.json()) as { categories: string[] };
    assert.ok(renameJson.categories.includes('量子/前沿物理'));
    assert.ok(!renameJson.categories.includes('量子计算'));

    const deleteCatRes = await fetch(`${baseUrl}/api/categories/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '量子/前沿物理', fallbackCategory: '其他' }),
    });
    assert.equal(deleteCatRes.status, 200);
    const deleteCatJson = (await deleteCatRes.json()) as { categories: string[] };
    assert.ok(!deleteCatJson.categories.includes('量子/前沿物理'));

    // 4. AI/Heuristic Auto-Organize categories & tracked topics (auto-creating new categories)
    await fetch(`${baseUrl}/api/sources`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'rss',
        name: 'Biotech Genome Review',
        category: '其他',
        config: { url: 'https://biotech-pharma.example.com/rss' },
      }),
    });

    const orgRes = await fetch(`${baseUrl}/api/categories/auto-organize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowNewCategories: true, autoUpdateTopics: true }),
    });
    assert.equal(orgRes.status, 200);
    const orgJson = (await orgRes.json()) as {
      result: { sourcesUpdated: number; newCategoriesCreated: string[]; newTopicsAdded: string[] };
      categories: string[];
    };
    assert.ok(orgJson.categories.includes('生物医药'));
    assert.ok(orgJson.result.sourcesUpdated >= 1);

    // 5. Enhanced Daily Digest synthesis fields
    const digestRes = await fetch(`${baseUrl}/api/digests/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enrichFirst: false }),
    });
    assert.equal(digestRes.status, 200);
    const { digest } = (await digestRes.json()) as {
      digest: {
        headline: string;
        overview: string;
        keyTrends?: Array<{ theme: string; summary: string }>;
        actionItems?: string[];
        editorNote?: string;
        mustRead: unknown[];
      };
    };
    assert.ok(digest.headline.length > 0);
    assert.ok(digest.mustRead.length > 0);
    assert.ok(Array.isArray(digest.keyTrends) && digest.keyTrends.length > 0);
    assert.ok(Array.isArray(digest.actionItems) && digest.actionItems.length > 0);
    assert.ok(typeof digest.editorNote === 'string' && digest.editorNote.length > 0);

    // 6. Proxy settings persistence (encrypted password, never leaked) & connectivity diagnostics
    const saveProxyRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appSettings: { syncConcurrency: 12 },
        proxyConfig: {
          enabled: true,
          protocol: 'socks5',
          host: '127.0.0.1',
          port: 10808,
          username: 'proxy-user',
          password: 'super-secret-proxy-password',
          applyToSources: true,
          applyToLlm: false,
          bypassHosts: 'localhost,*.cn',
        },
      }),
    });
    assert.equal(saveProxyRes.status, 200);
    const savedSettingsJson = (await saveProxyRes.json()) as {
      appSettings: { syncConcurrency: number };
      proxyConfig: {
        enabled: boolean;
        protocol: string;
        host: string;
        port: number;
        username: string;
        hasPassword: boolean;
        applyToSources: boolean;
        applyToLlm: boolean;
        bypassHosts: string;
        password?: string;
      };
    };
    assert.equal(savedSettingsJson.appSettings.syncConcurrency, 12);
    assert.equal(savedSettingsJson.proxyConfig.enabled, true);
    assert.equal(savedSettingsJson.proxyConfig.protocol, 'socks5');
    assert.equal(savedSettingsJson.proxyConfig.port, 10808);
    assert.equal(savedSettingsJson.proxyConfig.hasPassword, true);
    assert.equal(savedSettingsJson.proxyConfig.password, undefined);

    const getSettingsRes = await fetch(`${baseUrl}/api/settings`);
    assert.equal(getSettingsRes.status, 200);
    const getSettingsJson = (await getSettingsRes.json()) as {
      appSettings: { syncConcurrency: number };
      proxyConfig: { hasPassword: boolean; password?: string; host: string };
    };
    assert.equal(getSettingsJson.appSettings.syncConcurrency, 12);
    assert.equal(getSettingsJson.proxyConfig.host, '127.0.0.1');
    assert.equal(getSettingsJson.proxyConfig.hasPassword, true);
    assert.equal(getSettingsJson.proxyConfig.password, undefined);

    // SSRF target rejection on proxy test
    const ssrfProxyTestRes = await fetch(`${baseUrl}/api/proxy/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocol: 'http',
        host: '127.0.0.1',
        port: 7890,
        testUrl: 'http://127.0.0.1:8080/internal',
      }),
    });
    assert.equal(ssrfProxyTestRes.status, 200);
    const ssrfProxyTestJson = (await ssrfProxyTestRes.json()) as { ok: boolean; error?: string };
    assert.equal(ssrfProxyTestJson.ok, false);
    assert.ok(ssrfProxyTestJson.error && ssrfProxyTestJson.error.includes('测试目标地址无效'));

    // Closed unused port reports friendly unreachable proxy error (HTTP ProxyAgent + SOCKS5 socksDispatcher)
    const deadProxyTestRes = await fetch(`${baseUrl}/api/proxy/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocol: 'http',
        host: '127.0.0.1',
        port: 1,
        testUrl: 'https://example.com',
      }),
    });
    assert.equal(deadProxyTestRes.status, 200);
    const deadProxyTestJson = (await deadProxyTestRes.json()) as { ok: boolean; error?: string };
    assert.equal(deadProxyTestJson.ok, false);
    assert.ok(deadProxyTestJson.error && deadProxyTestJson.error.includes('无法连接代理服务器'));

    const deadSocksTestRes = await fetch(`${baseUrl}/api/proxy/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocol: 'socks5',
        host: '127.0.0.1',
        port: 1,
        testUrl: 'https://example.com',
      }),
    });
    assert.equal(deadSocksTestRes.status, 200);
    const deadSocksTestJson = (await deadSocksTestRes.json()) as { ok: boolean; error?: string };
    assert.equal(deadSocksTestJson.ok, false);
    assert.ok(deadSocksTestJson.error && deadSocksTestJson.error.includes('无法连接代理服务器'));

    // Disable proxy cleanly before sync test
    await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        proxyConfig: {
          enabled: false,
          clearPassword: true,
        },
      }),
    });
    const clearedSettingsRes = await fetch(`${baseUrl}/api/settings`);
    const clearedSettingsJson = (await clearedSettingsRes.json()) as {
      proxyConfig: { enabled: boolean; hasPassword: boolean };
    };
    assert.equal(clearedSettingsJson.proxyConfig.enabled, false);
    assert.equal(clearedSettingsJson.proxyConfig.hasPassword, false);

    // 7. Async concurrent sync start, live status snapshot, and cancellation
    const startSyncRes = await fetch(`${baseUrl}/api/sources/sync-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ async: true, concurrency: 8 }),
    });
    assert.equal(startSyncRes.status, 202);
    const startSyncJson = (await startSyncRes.json()) as {
      started: boolean;
      progress: {
        runId: string;
        status: string;
        concurrency: number;
        total: number;
      };
    };
    assert.ok(startSyncJson.progress.runId.startsWith('sync-'));
    assert.equal(startSyncJson.progress.concurrency, 8);
    assert.ok(startSyncJson.progress.total > 0);

    const statusRes = await fetch(`${baseUrl}/api/sources/sync-all/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as {
      progress: { runId: string; status: string };
    };
    assert.equal(statusJson.progress.runId, startSyncJson.progress.runId);

    const cancelRes = await fetch(`${baseUrl}/api/sources/sync-all/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wait: true }),
    });
    assert.equal(cancelRes.status, 200);
    const cancelJson = (await cancelRes.json()) as {
      progress: { status: string; completed: number; total: number };
    };
    assert.ok(
      cancelJson.progress.status === 'cancelled' || cancelJson.progress.status === 'completed'
    );
  } finally {
    await srv.close();
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

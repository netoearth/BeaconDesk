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

    // 4. AI/Heuristic Auto-Organize categories & tracked topics over 685+ sources (chunked multi-batch)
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
      result: {
        sourcesUpdated: number;
        newCategoriesCreated: string[];
        newTopicsAdded: string[];
        batchesProcessed?: number;
      };
      categories: string[];
    };
    assert.ok(orgJson.categories.includes('生物医药'));
    assert.ok(orgJson.result.sourcesUpdated >= 1);
    assert.ok((orgJson.result.batchesProcessed ?? 1) > 1, 'Expected multi-batch processing for >685 sources');

    // 5. Enhanced Daily Digest synthesis fields (incl. categoryHighlights)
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
        categoryHighlights?: Record<string, string>;
        mustRead: unknown[];
      };
    };
    assert.ok(digest.headline.length > 0);
    assert.ok(digest.mustRead.length > 0);
    assert.ok(Array.isArray(digest.keyTrends) && digest.keyTrends.length > 0);
    assert.ok(Array.isArray(digest.actionItems) && digest.actionItems.length > 0);
    assert.ok(typeof digest.editorNote === 'string' && digest.editorNote.length > 0);
    assert.ok(digest.categoryHighlights && Object.keys(digest.categoryHighlights).length > 0);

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

    // 8. Date-bucketed paginated /api/items, lightweight list projection vs GET /api/items/:id, and concurrent batch enrichment
    const { getDb, insertItem, listSources } = await import('./db');
    const db = getDb();
    const benchSource = listSources(db)[0];
    assert.ok(benchSource, 'Expected seeded or imported sources in DB');
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    const largeCleanBody = '深度技术架构基准测试与实验结论分析。'.repeat(120);
    for (let i = 0; i < 60; i++) {
      const bucketAgeDays = i < 20 ? 0 : i < 35 ? 1 : i < 50 ? 4 : 20;
      const pubIso = new Date(now - bucketAgeDays * dayMs - (i % 10) * 60_000).toISOString();
      insertItem(db, {
        id: `bulk-item-${i}`,
        sourceId: benchSource.id,
        sourceName: benchSource.name,
        sourceType: benchSource.type,
        externalId: `bulk-ext-${i}`,
        url: `https://example.org/bulk/${i}`,
        canonicalUrl: `https://example.org/bulk/${i}`,
        title: `Bulk Benchmark Article #${i}: Agent Systems & Indexing`,
        author: 'Benchmarker',
        publishedAt: pubIso,
        fetchedAt: pubIso,
        language: 'zh',
        contentType: 'article',
        rawContent: `<p>${largeCleanBody}</p>`,
        cleanContent: largeCleanBody,
        summary: `Bulk summary ${i}`,
        keyPoints: ['Point 1', 'Point 2', 'Point 3'],
        categories: [{ name: 'AI/大模型', confidence: 0.9 }],
        primaryCategory: 'AI/大模型',
        topics: ['Agent', 'Benchmark'],
        entities: ['BeaconDesk'],
        whyRecommended: 'Bench test',
        readingTimeMin: 6,
        contentHash: `hash-bulk-${i}`,
        simhash: `00000000000000${i.toString(16).padStart(2, '0')}`,
        clusterId: `cluster-bulk-${i}`,
        qualityScore: 0.85,
        computedScore: 0.82,
        status: 'ready',
        duplicateSources: [],
        read: false,
        saved: false,
        hidden: false,
        rating: null,
        note: '',
        readAt: null,
      });
    }

    const page1Res = await fetch(`${baseUrl}/api/items?view=inbox&limit=25&offset=0&tzOffset=0`);
    assert.equal(page1Res.status, 200);
    const page1 = (await page1Res.json()) as {
      items: Array<{ id: string; cleanContent: string; rawContent: string }>;
      total: number;
      hasMore: boolean;
      dateBuckets: {
        all: number;
        today: number;
        yesterday: number;
        week: number;
        older: number;
        days: Array<{ date: string; total: number }>;
      };
    };
    assert.equal(page1.items.length, 25);
    assert.equal(page1.hasMore, true);
    assert.ok(page1.total >= 60);
    assert.ok(page1.dateBuckets.today >= 20);
    assert.ok(page1.dateBuckets.yesterday >= 15);
    assert.ok(page1.dateBuckets.older >= 10);
    // List payload omits heavy multi-KB cleanContent/rawContent
    assert.equal(page1.items[0].cleanContent, '');
    assert.equal(page1.items[0].rawContent, '');

    const todayFilterRes = await fetch(`${baseUrl}/api/items?view=inbox&date=today&limit=10&offset=0&tzOffset=0`);
    const todayFilterJson = (await todayFilterRes.json()) as { items: unknown[]; total: number; hasMore: boolean };
    assert.equal(todayFilterJson.items.length, 10);
    assert.equal(todayFilterJson.total, 20);
    assert.equal(todayFilterJson.hasMore, true);

    const exactDateKey = new Date(now - 20 * dayMs).toISOString().slice(0, 10);
    const exactFilterRes = await fetch(
      `${baseUrl}/api/items?view=inbox&date=${exactDateKey}&limit=30&offset=0&tzOffset=0`
    );
    const exactFilterJson = (await exactFilterRes.json()) as { items: unknown[]; total: number };
    assert.equal(exactFilterJson.total, 10);
    assert.equal(exactFilterJson.items.length, 10);

    // Full item hydration via /api/items/:id preserves cleanContent & related items
    const fullItemRes = await fetch(`${baseUrl}/api/items/bulk-item-0`);
    assert.equal(fullItemRes.status, 200);
    const fullItemJson = (await fullItemRes.json()) as { item: { cleanContent: string }; related: unknown[] };
    assert.ok(fullItemJson.item.cleanContent.length > 500);
    assert.ok(Array.isArray(fullItemJson.related));

    // Strict batch enrich cleanly short-circuits without API key
    const strictBatchRes = await fetch(`${baseUrl}/api/items/batch-enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 12, concurrency: 4 }),
    });
    assert.equal(strictBatchRes.status, 200);
    const strictBatchJson = (await strictBatchRes.json()) as {
      processed: number;
      succeeded: number;
      failed: number;
      lastError: string | null;
    };
    assert.equal(strictBatchJson.succeeded, 0);
    assert.ok(strictBatchJson.failed >= 1);
    assert.ok(strictBatchJson.lastError && strictBatchJson.lastError.includes('API Key'));

    // Concurrent batch enrich with allowFallback=true processes all 12 items and persists aiScore + aiScoreReason
    const batchRes = await fetch(`${baseUrl}/api/items/batch-enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 12, concurrency: 4, allowFallback: true }),
    });
    assert.equal(batchRes.status, 200);
    const batchJson = (await batchRes.json()) as { processed: number; succeeded: number };
    assert.equal(batchJson.processed, 12);
    assert.equal(batchJson.succeeded, 12);
    const scoredCheck = (await (await fetch(`${baseUrl}/api/items?view=inbox&limit=100`)).json()) as {
      items: Array<{ aiScore?: number; aiScoreReason?: string }>;
    };
    const scoredCount = scoredCheck.items.filter(
      (it) => typeof it.aiScore === 'number' && it.aiScore > 0 && !!it.aiScoreReason
    ).length;
    assert.ok(scoredCount >= 12, `Expected at least 12 scored items, got ${scoredCount}`);
  } finally {
    await srv.close();
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

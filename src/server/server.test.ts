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
  } finally {
    await srv.close();
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

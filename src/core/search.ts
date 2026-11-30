import type { IntelItem } from './types';

export function computeDeterministicEmbedding(text: string, dims = 64): number[] {
  const vec = new Array<number>(dims).fill(0);
  const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  if (!normalized) return vec;

  const grams: string[] = [];
  for (const token of normalized.split(/\s+/)) {
    if (!token) continue;
    grams.push(token);
    for (let i = 0; i < token.length - 1; i++) {
      grams.push(token.slice(i, i + 2));
    }
  }

  for (const g of grams) {
    let h = 2166136261;
    for (let i = 0; i < g.length; i++) {
      h ^= g.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % dims;
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] += sign;
  }

  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
  if (norm === 0) return vec;
  return vec.map((v) => v / norm);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export interface SearchHit {
  item: IntelItem;
  keywordScore: number;
  semanticScore: number;
  combinedScore: number;
}

export function searchIntelItems(
  items: IntelItem[],
  query: string,
  options?: {
    mode?: 'hybrid' | 'keyword' | 'semantic';
    embeddingsMap?: Map<string, number[]>;
    queryEmbedding?: number[];
  }
): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return items.map((item) => ({
      item,
      keywordScore: 0,
      semanticScore: 0,
      combinedScore: item.computedScore,
    }));
  }

  const mode = options?.mode ?? 'hybrid';
  const terms = q.split(/\s+/).filter(Boolean);
  const qVec = options?.queryEmbedding ?? computeDeterministicEmbedding(q);

  const hits: SearchHit[] = [];

  for (const item of items) {
    const titleLower = item.title.toLowerCase();
    const summaryLower = item.summary.toLowerCase();
    const topicsLower = item.topics.join(' ').toLowerCase();
    const bodyLower = item.cleanContent.toLowerCase();

    let kw = 0;
    for (const term of terms) {
      if (titleLower.includes(term)) kw += 0.5;
      if (topicsLower.includes(term)) kw += 0.3;
      if (summaryLower.includes(term)) kw += 0.25;
      if (bodyLower.includes(term)) kw += 0.15;
    }
    const keywordScore = Math.min(1, kw / Math.max(1, terms.length));

    const itemVec =
      options?.embeddingsMap?.get(item.id) ??
      computeDeterministicEmbedding(`${item.title} ${item.summary} ${item.topics.join(' ')}`);
    const semanticScore = Math.max(0, cosineSimilarity(qVec, itemVec));

    let combinedScore = 0;
    if (mode === 'keyword') combinedScore = keywordScore;
    else if (mode === 'semantic') combinedScore = semanticScore;
    else combinedScore = keywordScore * 0.6 + semanticScore * 0.4;

    if (
      (mode === 'keyword' && keywordScore > 0) ||
      (mode === 'semantic' && semanticScore > 0.12) ||
      (mode === 'hybrid' && (keywordScore > 0 || semanticScore > 0.18))
    ) {
      hits.push({
        item,
        keywordScore: Math.round(keywordScore * 100) / 100,
        semanticScore: Math.round(semanticScore * 100) / 100,
        combinedScore: Math.round(combinedScore * 100) / 100,
      });
    }
  }

  return hits.sort((a, b) => b.combinedScore - a.combinedScore);
}

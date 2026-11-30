import crypto from 'node:crypto';
import type { DuplicateSourceRef, IntelItem } from './types';
import { canonicalizeUrl } from './urlAndSanitize';

export function normalizeForHash(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, ' ')
    .trim();
}

export function computeContentHash(title: string, cleanContent: string): string {
  const normalized = normalizeForHash(`${title} ${cleanContent.slice(0, 1500)}`);
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

function tokenizeForSimHash(text: string): string[] {
  const cleaned = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ');
  const tokens: string[] = [];
  // Word tokens (English / numbers)
  for (const part of cleaned.split(/\s+/)) {
    if (!part) continue;
    if (/^[\u4e00-\u9fff]+$/.test(part)) {
      // CJK 2-grams for robust Chinese similarity
      for (let i = 0; i < part.length - 1; i++) {
        tokens.push(part.slice(i, i + 2));
      }
      if (part.length === 1) tokens.push(part);
    } else if (part.length >= 2) {
      tokens.push(part);
    }
  }
  return tokens;
}

function fnv1a64(str: string): bigint {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < str.length; i++) {
    hash ^= BigInt(str.charCodeAt(i));
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash;
}

export function computeSimHash(text: string): string {
  const tokens = tokenizeForSimHash(text);
  if (tokens.length === 0) return '0000000000000000';

  const weights = new Array<number>(64).fill(0);
  for (const token of tokens) {
    const h = fnv1a64(token);
    for (let bit = 0; bit < 64; bit++) {
      if ((h >> BigInt(bit)) & 1n) {
        weights[bit] += 1;
      } else {
        weights[bit] -= 1;
      }
    }
  }

  let fingerprint = 0n;
  for (let bit = 0; bit < 64; bit++) {
    if (weights[bit] > 0) {
      fingerprint |= 1n << BigInt(bit);
    }
  }
  return fingerprint.toString(16).padStart(16, '0');
}

export function hammingDistanceHex64(hexA: string, hexB: string): number {
  if (!hexA || !hexB) return 64;
  const a = BigInt('0x' + hexA);
  const b = BigInt('0x' + hexB);
  let xor = a ^ b;
  let dist = 0;
  while (xor > 0n) {
    xor &= xor - 1n;
    dist++;
  }
  return dist;
}

export interface DedupCandidate {
  sourceId: string;
  sourceName: string;
  sourceType: IntelItem['sourceType'];
  externalId: string;
  url: string;
  title: string;
  cleanContent: string;
  fetchedAt: string;
}

export type DedupMatch =
  | { matched: false; canonicalUrl: string; contentHash: string; simhash: string }
  | {
      matched: true;
      reason: 'external_id' | 'canonical_url' | 'content_hash' | 'simhash';
      primaryItemId: string;
      clusterId: string;
      canonicalUrl: string;
      contentHash: string;
      simhash: string;
    };

export function findDuplicateMatch(
  candidate: DedupCandidate,
  existingItems: Pick<
    IntelItem,
    'id' | 'sourceId' | 'externalId' | 'canonicalUrl' | 'contentHash' | 'simhash' | 'clusterId' | 'title'
  >[],
  simhashThreshold = 10
): DedupMatch {
  const canonicalUrl = canonicalizeUrl(candidate.url) || candidate.url;
  const contentHash = computeContentHash(candidate.title, candidate.cleanContent);
  const simhash = computeSimHash(`${candidate.title} ${candidate.cleanContent.slice(0, 800)}`);

  for (const item of existingItems) {
    // Layer 1a: Exact source + externalId
    if (item.sourceId === candidate.sourceId && item.externalId === candidate.externalId) {
      return {
        matched: true,
        reason: 'external_id',
        primaryItemId: item.id,
        clusterId: item.clusterId,
        canonicalUrl,
        contentHash,
        simhash,
      };
    }

    // Layer 1b: Canonical URL match across sources
    if (canonicalUrl && item.canonicalUrl && item.canonicalUrl === canonicalUrl) {
      return {
        matched: true,
        reason: 'canonical_url',
        primaryItemId: item.id,
        clusterId: item.clusterId,
        canonicalUrl,
        contentHash,
        simhash,
      };
    }

    // Layer 2: Content SHA-256 hash match
    if (item.contentHash && item.contentHash === contentHash) {
      return {
        matched: true,
        reason: 'content_hash',
        primaryItemId: item.id,
        clusterId: item.clusterId,
        canonicalUrl,
        contentHash,
        simhash,
      };
    }

    // Layer 3: Near-duplicate SimHash match
    if (item.simhash && hammingDistanceHex64(item.simhash, simhash) <= simhashThreshold) {
      return {
        matched: true,
        reason: 'simhash',
        primaryItemId: item.id,
        clusterId: item.clusterId,
        canonicalUrl,
        contentHash,
        simhash,
      };
    }
  }

  return { matched: false, canonicalUrl, contentHash, simhash };
}

export function mergeDuplicateSourceRef(
  existingRefs: DuplicateSourceRef[],
  candidate: DedupCandidate
): DuplicateSourceRef[] {
  const exists = existingRefs.some(
    (ref) => ref.sourceId === candidate.sourceId && ref.url === candidate.url
  );
  if (exists) return existingRefs;
  return [
    ...existingRefs,
    {
      sourceId: candidate.sourceId,
      sourceName: candidate.sourceName,
      sourceType: candidate.sourceType,
      url: candidate.url,
      title: candidate.title,
      fetchedAt: candidate.fetchedAt,
    },
  ];
}

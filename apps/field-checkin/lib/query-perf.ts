import type { CheckInRecord } from "./types";

/**
 * Enumerates every YYYY-MM-DD date string inclusively between `minDate` and `maxDate`
 * using UTC calendar math (zero local-timezone drift).
 * Returns an empty array if inputs are malformed or exceed `maxDays`.
 */
export function enumerateDateRange(
  minDate: string,
  maxDate: string,
  maxDays = 31
): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(minDate) || !/^\d{4}-\d{2}-\d{2}$/.test(maxDate)) {
    return [];
  }
  const start = new Date(`${minDate}T00:00:00Z`);
  const end = new Date(`${maxDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return [];
  }
  const diffDays = Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)) + 1;
  if (diffDays <= 0 || diffDays > maxDays) {
    return [];
  }

  const dates: string[] = [];
  for (let i = 0; i < diffDays; i++) {
    const d = new Date(start.getTime() + i * 24 * 60 * 60 * 1000);
    dates.push(d.toISOString().slice(0, 10));
  }
  return dates;
}

/**
 * Strips heavy base64 selfie blobs (`photoUrl`, typically 100-300 KB each) and large
 * breadcrumb arrays from bulk check-in list responses while preserving `hasPhoto` so the
 * Supervisor Dashboard can lazy-load photos on demand (95%+ payload reduction).
 */
export function stripHeavyCheckInFields(record: CheckInRecord): CheckInRecord {
  const { photoUrl, breadcrumbs, ...rest } = record;
  return {
    ...rest,
    hasPhoto: Boolean(photoUrl || record.hasPhoto),
  };
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Lightweight bounded in-memory TTL cache for server-side dashboard range queries.
 * Automatically evicts expired entries and supports prefix invalidation on writes.
 */
export class InMemoryTtlCache<T> {
  private store = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;

  constructor(maxEntries = 150) {
    this.maxEntries = maxEntries;
  }

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T, ttlMs = 30_000): void {
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  invalidatePrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }

  clear(): void {
    this.store.clear();
  }
}

import { MAX_CACHE_ENTRIES } from "./constants.js";

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export interface TtlCacheOptions {
  ttlMs: number;
  maxEntries?: number;
  now?: () => number;
}

/**
 * Simple bounded in-memory TTL cache to avoid polling BuildingLink on every tool call.
 * Disabled when ttlMs <= 0.
 */
export class TtlCache<T> {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, CacheEntry<T>>();

  constructor(options: TtlCacheOptions) {
    this.ttlMs = options.ttlMs;
    this.maxEntries = options.maxEntries ?? MAX_CACHE_ENTRIES;
    this.now = options.now ?? Date.now;
  }

  async getOrLoad(key: string, load: () => Promise<T>): Promise<T> {
    if (this.ttlMs <= 0) {
      return load();
    }

    const now = this.now();
    const cached = this.entries.get(key);
    if (cached !== undefined && cached.expiresAt > now) {
      // Refresh insertion order for basic LRU eviction when full.
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached.value;
    }
    if (cached !== undefined) {
      this.entries.delete(key);
    }

    const value = await load();
    if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, { value, expiresAt: now + this.ttlMs });
    return value;
  }

  clear(): void {
    this.entries.clear();
  }
}

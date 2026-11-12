import { localCases, mergeCases, type SavedCase } from './store';
import { seedCases } from './seedCases';

/**
 * 案例检索需要「所有人存的案例」，而不只是本机。
 * 云端有 Supabase 时走 /api/cases；没有时自动只剩本机数据。
 * 种子案例（真实历史记录）永远参与检索，且不占云端空间。
 * 加一层短缓存，避免每诊断一次都多打一个请求。
 */
let cache: { at: number; data: SavedCase[] } | null = null;
const TTL = 120_000;

export function invalidateCaseCache(): void {
  cache = null;
}

export async function fetchAllCases(force = false): Promise<SavedCase[]> {
  if (!force && cache && Date.now() - cache.at < TTL) {
    return mergeCases(localCases(), cache.data, seedCases());
  }
  let remote: SavedCase[] = [];
  try {
    const res = await fetch('/api/cases', { cache: 'no-store' });
    if (res.ok) {
      const json = (await res.json()) as { cases?: SavedCase[] };
      remote = Array.isArray(json.cases) ? json.cases : [];
    }
  } catch {
    remote = [];
  }
  cache = { at: Date.now(), data: remote };
  return mergeCases(localCases(), remote, seedCases());
}

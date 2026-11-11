/**
 * 「复测」用的网关地址与 key。
 *
 * 和「配置」页的 LLM key 分开存：配置页那个是给截图识别/兜底用的模型 key，
 * 而复测要打的是客户当时调的那个接口，两者不一定是同一个渠道、同一个 key。
 */
import { DEFAULT_BASE } from './repro';

export interface ReproAuth {
  baseUrl: string;
  apiKey: string;
}

const KEY = 'dqa.repro.auth.v1';

export const DEFAULT_REPRO_AUTH: ReproAuth = { baseUrl: DEFAULT_BASE, apiKey: '' };

export function loadReproAuth(): ReproAuth {
  if (typeof window === 'undefined') return { ...DEFAULT_REPRO_AUTH };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_REPRO_AUTH };
    const v = JSON.parse(raw) as Partial<ReproAuth>;
    return {
      baseUrl: typeof v.baseUrl === 'string' && v.baseUrl.trim() ? v.baseUrl.trim() : DEFAULT_BASE,
      apiKey: typeof v.apiKey === 'string' ? v.apiKey.trim() : '',
    };
  } catch {
    return { ...DEFAULT_REPRO_AUTH };
  }
}

export function saveReproAuth(a: ReproAuth): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ baseUrl: a.baseUrl.trim(), apiKey: a.apiKey.trim() }));
  } catch {
    /* 存不下就算了，不阻塞复测 */
  }
}

export function clearReproAuth(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* 忽略 */
  }
}

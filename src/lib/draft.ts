/**
 * 测试台的草稿。
 *
 * 之前点一下导航回来就全空了——填半天的请求体、模型名、刚发出去的那条响应全丢。
 * 这里存 24 小时（含最后一次响应），过期就当没有。
 */
export interface TestDraft {
  preset: string;
  path: string;
  model: string;
  body: string;
  response?: string;
  status?: number;
  savedAt: number;
}

const KEY = 'dqa.test.draft.v1';
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_BODY = 60_000;
const MAX_RESPONSE = 8_000;

export function loadDraft(now = Date.now()): TestDraft | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<TestDraft>;
    if (typeof v.savedAt !== 'number' || now - v.savedAt > DRAFT_TTL_MS) {
      localStorage.removeItem(KEY);
      return null;
    }
    if (typeof v.body !== 'string' || !v.body.trim()) return null;
    return {
      preset: typeof v.preset === 'string' ? v.preset : 'text',
      path: typeof v.path === 'string' ? v.path : '/v1/chat/completions',
      model: typeof v.model === 'string' ? v.model : '',
      body: v.body.slice(0, MAX_BODY),
      response: typeof v.response === 'string' ? v.response.slice(0, MAX_RESPONSE) : undefined,
      status: typeof v.status === 'number' ? v.status : undefined,
      savedAt: v.savedAt,
    };
  } catch {
    return null;
  }
}

export function saveDraft(d: Omit<TestDraft, 'savedAt'>, now = Date.now()): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        ...d,
        body: d.body.slice(0, MAX_BODY),
        response: d.response ? d.response.slice(0, MAX_RESPONSE) : undefined,
        savedAt: now,
      }),
    );
  } catch {
    /* 存不下不影响发送 */
  }
}

export function clearDraft(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* 忽略 */
  }
}

/** 「3 分钟前」这种，用于提示恢复的是什么时候的草稿 */
export function draftAge(savedAt: number, now = Date.now()): string {
  const sec = Math.max(0, Math.round((now - savedAt) / 1000));
  if (sec < 60) return '刚刚';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.round(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  return `${Math.round(hour / 24)} 天前`;
}

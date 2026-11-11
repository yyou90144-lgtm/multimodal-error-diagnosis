/**
 * 「配置」页的设置只存在使用者自己的浏览器里（localStorage），
 * 每次诊断时随请求带给服务端，用完即弃 —— 服务器不保存任何人的 key。
 * 这样部署一份，别人用自己的 key 就能用，不用碰 Vercel 的环境变量。
 */
export interface LLMSettings {
  baseUrl: string;
  apiKey: string;
  /** 留空则自动从 /v1/models 里挑 */
  model: string;
  /** 留空则自动挑一个视觉模型 */
  visionModel: string;
}

export const LLM_STORAGE_KEY = 'dqa.llm.v1';

export const DEFAULT_LLM: LLMSettings = {
  baseUrl: 'https://api.naoshengyun.com',
  apiKey: '',
  model: '',
  visionModel: '',
};

export function loadLLM(): LLMSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_LLM };
  try {
    const raw = window.localStorage.getItem(LLM_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LLM };
    const j = JSON.parse(raw) as Partial<LLMSettings>;
    return {
      baseUrl: typeof j.baseUrl === 'string' && j.baseUrl.trim() ? j.baseUrl.trim() : DEFAULT_LLM.baseUrl,
      apiKey: typeof j.apiKey === 'string' ? j.apiKey : '',
      model: typeof j.model === 'string' ? j.model : '',
      visionModel: typeof j.visionModel === 'string' ? j.visionModel : '',
    };
  } catch {
    return { ...DEFAULT_LLM };
  }
}

export function saveLLM(s: LLMSettings): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(LLM_STORAGE_KEY, JSON.stringify(s));
}

export function clearLLM(): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(LLM_STORAGE_KEY);
}

export function hasLLM(s: LLMSettings): boolean {
  return Boolean(s.apiKey.trim());
}

/** 只把填了的项带上去，空的交给服务端用环境变量兜底 */
export function toLLMOverride(s: LLMSettings): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  if (s.baseUrl.trim()) out.baseUrl = s.baseUrl.trim();
  if (s.apiKey.trim()) out.apiKey = s.apiKey.trim();
  if (s.model.trim()) out.model = s.model.trim();
  if (s.visionModel.trim()) out.visionModel = s.visionModel.trim();
  return Object.keys(out).length ? out : undefined;
}

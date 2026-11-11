import type { ExtractedFields, NextStep } from './types';
import { POSITION_LAYERS, RESPONSIBILITY_LAYERS, RULES } from './match';

/**
 * 大模型只做两件事：
 * 1. 从截图/粘贴文本里「抽取字段」（OCR 之外的语义理解）；
 * 2. 规则完全没命中时，按固定分类法给一个待确认的初步定位。
 *
 * 两种输出都必须带证据引用；没有证据就输出 pending。这是硬约束，写在 prompt 里也写在代码里。
 */

const ENV_BASE_URL = (process.env.LLM_BASE_URL || 'https://api.naoshengyun.com').replace(/\/+$/, '');
const ENV_API_KEY = process.env.LLM_API_KEY || '';
const ENV_MODEL = process.env.LLM_MODEL || '';
const ENV_VISION_MODEL = process.env.LLM_VISION_MODEL || '';

/**
 * 调用方可以覆盖网关/key/模型：
 * - 部署者用环境变量（全站共用）；
 * - 每个使用者在「配置」页填自己的 key，存在他自己浏览器里，随请求带给服务端转发，
 *   服务端只在这一次请求里用，不落库、不写日志。
 */
export interface LLMOverride {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  visionModel?: string;
}

interface RuntimeLLM {
  baseUrl: string;
  apiKey: string;
  model: string;
  visionModel: string;
}

function runtimeOf(o?: LLMOverride): RuntimeLLM {
  return {
    baseUrl: (o?.baseUrl?.trim() || ENV_BASE_URL).replace(/\/+$/, ''),
    apiKey: o?.apiKey?.trim() || ENV_API_KEY,
    model: o?.model?.trim() || ENV_MODEL,
    visionModel: o?.visionModel?.trim() || ENV_VISION_MODEL || o?.model?.trim() || ENV_MODEL,
  };
}

export function llmConfigured(o?: LLMOverride): boolean {
  return Boolean(runtimeOf(o).apiKey);
}

/** 给「测试连接」这类地方用：拿到这一次请求真正会用的网关和 key（含环境变量兜底）。 */
export function effectiveLLM(o?: LLMOverride): { baseUrl: string; apiKey: string } {
  const rt = runtimeOf(o);
  return { baseUrl: rt.baseUrl, apiKey: rt.apiKey };
}

/**
 * 只配了 key 没配模型名时，问一次网关有哪些模型自己挑。
 * 很多 OpenAI 兼容网关的 /v1/models 是通的，这样用户只填一个 key 就能用。
 * 缓存按「网关 + key 尾号」区分，避免把 A 的模型列表给 B 用。
 */
const modelCache = new Map<string, string[]>();

export async function listModels(o?: LLMOverride, fresh = false): Promise<string[]> {
  const rt = runtimeOf(o);
  const cacheKey = `${rt.baseUrl}|${rt.apiKey.slice(-6)}`;
  const hit = modelCache.get(cacheKey);
  if (hit && !fresh) return hit;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(`${rt.baseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${rt.apiKey}` },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`列模型失败 ${res.status}：${(await res.text()).slice(0, 160)}`);
    const json = (await res.json()) as { data?: Array<{ id?: string }> };
    const ids = (json.data ?? []).map((m) => m.id).filter((x): x is string => Boolean(x));
    modelCache.set(cacheKey, ids);
    return ids;
  } finally {
    clearTimeout(timer);
  }
}

const VISION_HINT = /(gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-5|vision|gemini|claude|qwen-?vl|glm-4v|doubao-.*vision)/i;
const TEXT_HINT = /(gpt-4o-mini|gpt-4o|gpt-4\.1|gpt-5|gemini.*flash|gemini|claude|qwen|deepseek|glm|doubao)/i;
const NOT_CHAT = /(embed|rerank|tts|whisper|dall|sora|moderation|image-1|seedream|seedance)/i;

async function resolveModel(vision: boolean, o?: LLMOverride): Promise<string> {
  const list = await resolveModelCandidates(vision, o);
  if (!list.length) throw new Error('网关没有返回任何可用模型，请显式配置 LLM_MODEL');
  return list[0];
}

/**
 * 视觉模型经常「名字看着像」但根本不支持看图：网关不报错，模型用自然语言回一句
 * 「我无法查看图片」，于是抽字段失败。所以这里返回一串候选，第一个不听话就换下一个。
 */
async function resolveModelCandidates(vision: boolean, o?: LLMOverride): Promise<string[]> {
  const rt = runtimeOf(o);
  if (vision && rt.visionModel) return [rt.visionModel];
  if (!vision && rt.model) return [rt.model];

  const all = await listModels(o);
  const pool = all.filter((id) => !NOT_CHAT.test(id));
  const light = /mini|flash|lite|small|nano/i;
  if (vision) {
    const strong = pool.filter((id) => VISION_HINT.test(id) && !light.test(id));
    const weak = pool.filter((id) => VISION_HINT.test(id) && light.test(id));
    const out = [...strong, ...weak];
    // 一个都没认出来时别直接放弃：拿前两个当疑似视觉模型试一次，失败也能拿到模型原话
    return (out.length ? out : pool).slice(0, 3);
  }
  const t = pool.filter((id) => TEXT_HINT.test(id));
  return (t.length ? t : pool).slice(0, 2);
}

export interface LLMVerdict {
  title: string;
  positionLayer: string;
  responsibilityLayer: string;
  cause: string;
  customerCause: string;
  customerFix: string;
  confidence: 'low' | 'medium';
  next?: NextStep[];
  pending?: string[];
}

export interface LLMResult {
  ok: boolean;
  model?: string;
  fields?: Partial<ExtractedFields>;
  verdict?: LLMVerdict;
  error?: string;
}

const TAXONOMY = `位置层（按请求流经顺序）：${POSITION_LAYERS.join(' → ')}
责任层：${RESPONSIBILITY_LAYERS.join(' / ')}`;

const FIELD_SCHEMA = `{
  "httpStatus": number|null,
  "errorCode": string|null,
  "errorMessage": string|null,
  "model": string|null,
  "endpoint": string|null,
  "taskId": string|null,
  "requestId": string|null,
  "user": string|null,
  "materialForm": "inline"|"url"|"asset"|"none"|"unknown",
  "modality": "text"|"image-understanding"|"image-generation"|"video-generation"|"audio"|"unknown",
  "notes": string[]
}`;

async function chat(
  messages: unknown[],
  model: string,
  o?: LLMOverride,
  timeoutMs = 30000,
  maxTokens = 1200,
): Promise<string> {
  const rt = runtimeOf(o);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${rt.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${rt.apiKey}`,
      },
      body: JSON.stringify({ model, messages, temperature: 0.1, max_tokens: maxTokens }),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`LLM ${res.status}: ${text.slice(0, 300)}`);
    const json = JSON.parse(text) as { choices?: Array<{ message?: { content?: string } }> };
    return json.choices?.[0]?.message?.content ?? '';
  } finally {
    clearTimeout(timer);
  }
}

function parseJsonLoose(s: string): Record<string, unknown> | null {
  const cleaned = s
    .replace(/```(?:json)?/gi, '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const body = cleaned.slice(start, end + 1);
  const attempts = [body, body.replace(/,\s*([}\]])/g, '$1')];
  for (const a of attempts) {
    try {
      return JSON.parse(a) as Record<string, unknown>;
    } catch {
      /* 试下一种改写 */
    }
  }
  return null;
}

/** 模型没给 JSON 时，把它到底说了什么带出来——不然只剩「失败」两个字，没法排查 */
function describeRaw(raw: string): string {
  const t = raw.replace(/\s+/g, ' ').trim();
  if (!t) return '返回了空内容';
  return `它回的是：「${t.slice(0, 180)}${t.length > 180 ? '…' : ''}」`;
}

/** 从截图（可多张）里抽字段（vision）或从长文本里抽字段 */
export async function llmExtract(
  input: {
    text?: string;
    images?: string[];
    imageDataUrl?: string;
  },
  o?: LLMOverride,
): Promise<LLMResult> {
  if (!llmConfigured(o)) return { ok: false, error: '未配置模型 key' };

  const images = (input.images ?? (input.imageDataUrl ? [input.imageDataUrl] : [])).filter(
    (s) => typeof s === 'string' && s.startsWith('data:image/'),
  );

  const instruction = `你是 API 报错排查助手。请从用户给的内容里抽取以下字段，只输出 JSON，不要解释。
字段缺失就填 null，不要猜。
${FIELD_SCHEMA}
${images.length > 1 ? `这次给了 ${images.length} 张截图，可能是同一次失败的多个界面/多段日志，请当成同一条线索合并抽取：字段取最完整的那个值，不同截图里矛盾的地方写进 notes。` : '如果是截图，先读图上的错误原文。'}
原文里的模型名、任务 ID、request id 请照抄，不要改写。`;

  const content: unknown[] = [{ type: 'text', text: instruction }];
  for (const src of images) content.push({ type: 'image_url', image_url: { url: src } });
  if (input.text) content.push({ type: 'text', text: input.text.slice(0, 6000) });

  const started = Date.now();
  // 看图比纯文本慢得多（图要上传、模型要"看"），30 秒会误杀正常请求；但服务端函数上限 60 秒，
  // 所以给总预算，别让「换模型重试」把时间耗光。
  const budget = images.length ? 50000 : 40000;
  const perCall = images.length ? 45000 : 30000;

  try {
    const models = await resolveModelCandidates(images.length > 0, o);
    const misses: string[] = [];
    for (const model of models) {
      const left = budget - (Date.now() - started);
      if (left < 8000) {
        misses.push(`${model} 没轮到（前面已经用掉 ${Math.round((Date.now() - started) / 1000)} 秒）`);
        break;
      }
      let raw: string;
      try {
        raw = await chat([{ role: 'user', content }], model, o, Math.min(perCall, left), 600);
      } catch (e) {
        misses.push(`${model} 调用失败：${explainChatError(e)}`);
        continue;
      }
      const json = parseJsonLoose(raw);
      if (json) return { ok: true, model, fields: normalizeFields(json) };
      misses.push(`${model} ${describeRaw(raw)}`);
    }
    const hint = images.length
      ? '——先去「配置」页点「测一下看图」确认这个模型到底能不能读图；能读图再回来试。'
      : '——检查配置页里的模型名是不是把「对话模型」写成了别的类型。';
    return { ok: false, error: `截图没读成：${misses.join('；')}${hint}`, model: models[0] };
  } catch (e) {
    return { ok: false, error: explainChatError(e) };
  }
}

/** 超时/连接失败要翻译成人话，否则界面上只剩「This operation was aborted」这种没法排查的东西 */
function explainChatError(e: unknown): string {
  const err = e instanceof Error ? e : new Error(String(e));
  const msg = err.message || String(e);
  if (err.name === 'AbortError' || /aborted/i.test(msg)) {
    return '等模型返回超时了（图太大或网关排队都会这样）';
  }
  if (/fetch failed|ENOTFOUND|ECONNRESET|EAI_AGAIN/i.test(msg)) {
    return `连不上网关（${msg.slice(0, 80)}）`;
  }
  return msg.slice(0, 200);
}

function normalizeFields(j: Record<string, unknown>): Partial<ExtractedFields> {
  const out: Partial<ExtractedFields> = {};
  const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && /^\d{3}$/.test(v) ? Number(v) : undefined);
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

  const httpStatus = num(j.httpStatus);
  if (httpStatus) out.httpStatus = httpStatus;
  const errorCode = str(j.errorCode);
  if (errorCode) out.errorCode = errorCode;
  const errorMessage = str(j.errorMessage);
  if (errorMessage) out.errorMessage = errorMessage;
  const model = str(j.model);
  if (model) out.model = model;
  const endpoint = str(j.endpoint);
  if (endpoint) out.endpoint = endpoint;
  const taskId = str(j.taskId);
  if (taskId) out.taskId = taskId;
  const requestId = str(j.requestId);
  if (requestId) out.requestId = requestId;
  const user = str(j.user);
  if (user) out.user = user;

  const mf = str(j.materialForm);
  if (mf && ['inline', 'url', 'asset', 'none', 'unknown'].includes(mf)) out.materialForm = mf as ExtractedFields['materialForm'];

  const mod = str(j.modality);
  if (mod && ['text', 'image-understanding', 'image-generation', 'video-generation', 'audio', 'unknown'].includes(mod)) {
    out.modality = mod as ExtractedFields['modality'];
  }

  if (Array.isArray(j.notes)) out.notes = j.notes.filter((n): n is string => typeof n === 'string').slice(0, 5);
  return out;
}

/** 规则未命中时的兜底定位。强制要求引用原文证据，无证据只能 pending。 */
export async function llmVerdict(text: string, o?: LLMOverride): Promise<LLMResult> {
  if (!llmConfigured(o)) return { ok: false, error: '未配置模型 key' };

  const ruleIds = RULES.map((r) => `${r.id}: ${r.title}`).join('\n');

  const system = `你是 API 网关的错误诊断助手。你只能基于用户给出的原文判断，不能编造。
${TAXONOMY}

规则库已经有了这些条目（如果都不符合，请按下面的格式给出你自己的判断）：
${ruleIds}

硬约束：
1. 每条结论必须能在原文里找到依据；找不到就输出 "confidence": "low" 并把不确定项放进 pending。
2. 不允许出现上游渠道的具体名称（如火山、Ark、OpenAI、Anthropic 等），用「上游」代替（这是内部记录，可以写，但不要臆造）。
3. 状态码不能作为唯一证据。
4. 如果原文里有 code 为空、无 request id、但有任务 ID 的组合，优先怀疑「平台前置环节」，并在 pending 里写清需要什么证据。
5. 只输出 JSON：
{
  "title": "一句话定性，不超过 24 字",
  "positionLayer": "${POSITION_LAYERS.join('|')}",
  "responsibilityLayer": "${RESPONSIBILITY_LAYERS.join('|')}",
  "cause": "内部原因说明（可以提到上游/平台代码）",
  "customerCause": "对客原因说明（不出现上游渠道名）",
  "customerFix": "对客的具体改法",
  "confidence": "low"|"medium",
  "next": [{"action":"","ifSuccess":"","ifFail":""}],
  "pending": ["还缺什么证据"]
}`;

  try {
    const models = await resolveModelCandidates(false, o);
    const misses: string[] = [];
    let json: Record<string, unknown> | null = null;
    let model = models[0];
    for (const m of models) {
      let raw = '';
      try {
        raw = await chat(
          [
            { role: 'system', content: system },
            { role: 'user', content: `原文：\n${text.slice(0, 4000)}` },
          ],
          m,
          o,
          30000,
          800,
        );
      } catch (e) {
        misses.push(`${m} 调用失败：${explainChatError(e)}`);
        continue;
      }
      json = parseJsonLoose(raw);
      if (json) {
        model = m;
        break;
      }
      misses.push(`${m} ${describeRaw(raw)}`);
    }
    if (!json) return { ok: false, error: `没拿到合法 JSON：${misses.join('；')}`, model };

    const verdict: LLMVerdict = {
      title: String(json.title ?? '').slice(0, 40) || '待确认',
      positionLayer: String(json.positionLayer ?? '待定位'),
      responsibilityLayer: String(json.responsibilityLayer ?? '待确认'),
      cause: String(json.cause ?? ''),
      customerCause: String(json.customerCause ?? ''),
      customerFix: String(json.customerFix ?? ''),
      confidence: json.confidence === 'medium' ? 'medium' : 'low',
      next: Array.isArray(json.next)
        ? (json.next as NextStep[]).filter((n) => n && typeof n.action === 'string').slice(0, 2)
        : [],
      pending: Array.isArray(json.pending) ? (json.pending as string[]).filter((p) => typeof p === 'string') : [],
    };
    return { ok: true, model, verdict };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

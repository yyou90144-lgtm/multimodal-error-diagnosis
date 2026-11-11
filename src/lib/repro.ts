import type { ExtractedFields, Modality } from './types';

/**
 * 把一次诊断还原成一个「最小可复现请求」。
 * 原则：能从原文里捞到真实请求体就用真实的；捞不到才按模态给模板，模板里的值一律用 <占位符>，
 * 免得用户以为是我们猜的参数导致他复现错。
 */

export interface ReproSpec {
  method: 'POST';
  base: string;
  path: string;
  body: Record<string, unknown>;
  notes: string[];
  /** body 是否来自用户粘贴的原文（否则是模板） */
  fromOriginal: boolean;
}

export const DEFAULT_BASE = 'https://api.naoshengyun.com';

const ENDPOINT_DEFAULT: Record<Modality, string> = {
  text: '/v1/chat/completions',
  'image-understanding': '/v1/chat/completions',
  'image-generation': '/v1/images/generations',
  'video-generation': '/v1/video/generations',
  audio: '/v1/audio/speech',
  unknown: '/v1/chat/completions',
};

/** 从一堆文本里找出所有能解析的 JSON 对象（按括号配对，跳过字符串里的括号） */
export function findJsonObjects(raw: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}') {
      if (depth > 0) depth--;
      if (depth === 0 && start >= 0) {
        const slice = raw.slice(start, i + 1);
        try {
          const parsed = JSON.parse(slice);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) out.push(parsed);
        } catch {
          /* 不是合法 JSON，跳过 */
        }
        start = -1;
      }
    }
  }
  return out;
}

const REQUEST_KEYS = ['messages', 'input', 'prompt', 'content', 'image', 'images', 'video', 'audio'];

function looksLikeRequest(o: Record<string, unknown>): boolean {
  if (!('model' in o)) return false;
  return REQUEST_KEYS.some((k) => k in o);
}

/** 从原文里还原客户端当时发的请求体 */
export function findRequestBody(raw: string): Record<string, unknown> | null {
  const objs = findJsonObjects(raw);
  for (const o of objs) {
    if (looksLikeRequest(o)) return o;
    const inner = [o.body, o.request, o.payload, o.data].find(
      (v): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v),
    );
    if (inner && looksLikeRequest(inner)) return inner;
  }
  return null;
}

function numFrom(raw: string, re: RegExp): number | null {
  const m = raw.match(re);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function inferEndpoint(raw: string, fields: ExtractedFields, modality: Modality): string {
  if (fields.endpoint && /^\/?v?\d?\//.test(fields.endpoint)) {
    return fields.endpoint.startsWith('/') ? fields.endpoint : `/${fields.endpoint}`;
  }
  const m = raw.match(/\/(v1|v2)\/[a-z0-9\-_/]+/i);
  if (m) return m[0];
  return ENDPOINT_DEFAULT[modality] ?? ENDPOINT_DEFAULT.text;
}

function templateBody(modality: Modality, fields: ExtractedFields, raw: string): Record<string, unknown> {
  const model = fields.model ?? '<模型名>';

  if (modality === 'image-generation') {
    return { model, prompt: '<提示词>', size: '1024x1024', n: 1 };
  }
  if (modality === 'video-generation') {
    return { model, prompt: '<提示词>', duration: 5, resolution: '720p' };
  }
  if (modality === 'audio') {
    return { model, input: '<要合成的文本>', voice: '<音色>' };
  }
  if (modality === 'image-understanding') {
    return {
      model,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '<问题>' },
            { type: 'image_url', image_url: { url: '<图片 URL 或 data:image/...>' } },
          ],
        },
      ],
    };
  }

  // 文本 / 未知：把原文里出现过的温度、max_tokens 带上——这两类恰恰是最常见的报错原因
  const body: Record<string, unknown> = {
    model,
    messages: [{ role: 'user', content: '<把客户实际输入放这里>' }],
  };
  // 两种写法都要认：`temperature: 0` 和 "'temperature' does not support 0"
  const temp =
    numFrom(raw, /temperature["']?\s*[:=]\s*(-?\d+(?:\.\d+)?)/i) ??
    numFrom(raw, /temperature['"]?[^0-9\n]{0,40}?(-?\d+(?:\.\d+)?)/i);
  if (temp !== null) body.temperature = temp;
  const maxTokens =
    numFrom(raw, /\bmax_tokens["']?\s*[:=]\s*(\d+)/i) ??
    numFrom(raw, /\bmax_tokens\b[^0-9\n]{0,40}?(\d+)/i);
  if (maxTokens !== null) body.max_tokens = maxTokens;
  return body;
}

function buildNotes(spec: { body: Record<string, unknown>; fromOriginal: boolean }, d: {
  positionLayer: string;
  responsibilityLayer: string;
  modality: Modality;
  confidence: string;
}): string[] {
  const notes: string[] = [];
  if (spec.fromOriginal) {
    notes.push('这段 body 是从你粘的原文里还原的，先对照一下有没有漏字段；复现时保持它原样，只改要验证的那一处。');
  } else {
    notes.push('body 里的 <…> 都是占位符，换成真实值再发；不确定的字段直接删掉，从最小请求开始逐个加回去。');
  }
  notes.push('一次只改一个变量。改完跑两次对比，一次改三处，复现出来也说不清是谁的问题。');

  if (d.positionLayer === '素材前置处理') {
    notes.push('先换一个完全不同的素材（不同文件、不同来源）跑同样的参数：成功=这个素材进不来，失败=跟素材无关。');
  } else if (d.positionLayer === '参数映射与转译') {
    notes.push('把出错的那个参数留着，其它参数删到只剩 model + 一句话输入，才能确认是它触发的。');
  } else if (d.positionLayer === '回传与组装') {
    notes.push('重点看返回体的 Content-Type 和前 200 字节：被包成 5xx 的，多半是上游返回了 HTML 或非 JSON。');
  } else if (d.positionLayer === '流式转发') {
    notes.push('用 curl -N（--no-buffer）看是不是首包之后就断；非流式同一个请求如果正常，问题就在转发层。');
  }

  if (d.modality === 'image-generation' || d.modality === 'video-generation' || d.modality === 'audio') {
    notes.push('图片/视频/音频是按次或按时长计费的，复现时把时长、分辨率、张数调到最小。');
  }
  if (d.confidence !== 'strong') {
    notes.push('这条结论本身还没定死：复现成功只能说明「这条路径能走通」，不能反过来证明根因。');
  }
  return notes;
}

export function buildRepro(input: {
  raw: string;
  fields: ExtractedFields;
  positionLayer: string;
  responsibilityLayer: string;
  confidence: string;
  base?: string;
}): ReproSpec {
  const modality = (input.fields.modality ?? 'unknown') as Modality;
  const original = findRequestBody(input.raw);
  const body = original ?? templateBody(modality, input.fields, input.raw);
  const path = inferEndpoint(input.raw, input.fields, modality);
  return {
    method: 'POST',
    base: (input.base || DEFAULT_BASE).replace(/\/+$/, ''),
    path,
    body,
    fromOriginal: !!original,
    notes: buildNotes(
      { body, fromOriginal: !!original },
      {
        positionLayer: input.positionLayer,
        responsibilityLayer: input.responsibilityLayer,
        modality,
        confidence: input.confidence,
      },
    ),
  };
}

function q(s: string): string {
  // 单引号包住，内部单引号转义成 '\''
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function toJson(body: Record<string, unknown>): string {
  return JSON.stringify(body, null, 2);
}

export function toCurl(spec: ReproSpec, body: Record<string, unknown> = spec.body): string {
  const url = `${spec.base}${spec.path}`;
  return [
    `curl -sS -i -X POST ${q(url)} \\`,
    `  -H "Authorization: Bearer $API_KEY" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  --data-raw ${q(JSON.stringify(body))}`,
  ].join('\n');
}

export function toPython(spec: ReproSpec, body: Record<string, unknown> = spec.body): string {
  const url = `${spec.base}${spec.path}`;
  const payload = JSON.stringify(body, null, 2);
  return [
    'import json, os, requests',
    '',
    `payload = json.loads("""${payload}""")`,
    '',
    `r = requests.post(${JSON.stringify(url)},`,
    '    headers={"Authorization": f"Bearer {os.environ[\'API_KEY\']}",',
    '             "Content-Type": "application/json"},',
    '    data=json.dumps(payload, ensure_ascii=False),',
    '    timeout=120)',
    'print(r.status_code)',
    'print(r.text[:2000])',
  ].join('\n');
}

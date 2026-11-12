import type { ExtractedFields, MaterialForm, Modality, RequestForm } from './types';

type AnyObj = Record<string, any>;

/**
 * 从一段「人贴进来的报错」里抽取字段。
 *
 * 原则：
 * 1. 优先原始 JSON —— 结构化字段永远比正则可靠；
 * 2. 抽不到就留空，不要猜 —— 空字段本身就是「证据不足」的信号；
 * 3. 每个推断都在 notes 里留一句来源说明，前端要能标「原文 / 推断」。
 */
export function extract(raw: string): ExtractedFields {
  const text = raw ?? '';
  const notes: string[] = [];
  const f: ExtractedFields = {};

  const parsed = tryParseJson(text);
  if (parsed && typeof parsed === 'object') {
    f.rawJson = parsed;
    fillFromObject(f, parsed as AnyObj, notes);
  }

  // 正则兜底（JSON 解析失败，或字段藏在日志壳里）
  if (f.httpStatus === undefined) {
    const m =
      text.match(/HTTP\/[\d.]+\s+(\d{3})/) ||
      text.match(/"status_code"\s*:\s*(\d{3})/) ||
      text.match(/\bstatus(?:_code)?["'\s:=]{0,4}([1-5]\d{2})\b/i);
    if (m) {
      f.httpStatus = Number(m[1]);
      notes.push(`状态码 ${m[1]} 来自正则匹配`);
    }
  }

  if (!f.errorCode) {
    const m =
      text.match(/"(?:error_?)?code"\s*:\s*"([^"]{1,80})"/i) ||
      text.match(/"reason"\s*:\s*"([A-Z][A-Z0-9_]{2,})"/) ||
      text.match(/\[([A-Z][A-Z0-9_]{5,})\]/);
    if (m && m[1].trim()) f.errorCode = m[1].trim();
  }

  if (!f.errorMessage) {
    const m = text.match(/["']?(?:error_?message|message|msg|error)["']?\s*[:=]\s*["']([^"'\n]{4,400})/i);
    if (m) f.errorMessage = m[1].trim();
  }

  if (!f.model) {
    const m =
      text.match(/"(?:model|model_id)"\s*:\s*"([^"]{2,80})"/i) ||
      text.match(/\bmodel(?:_id)?\b\s*[:：=]\s*["']?([A-Za-z0-9._:\/-]{3,60})/i);
    if (m) f.model = m[1].trim();
  }

  if (!f.taskId) {
    const m = text.match(/\b((?:mtask|cgt|task)_[0-9A-Za-z-]{8,})\b/);
    if (m) f.taskId = m[1];
  }

  if (!f.requestId) {
    const m = text.match(/request[\s_-]?id["'\s:=]+([0-9a-zA-Z-]{8,})/i);
    if (m) f.requestId = m[1];
  }

  if (!f.endpoint) {
    const m = text.match(/(\/v1\/[a-z0-9_\-/]+)/i);
    if (m) f.endpoint = m[1];
  }

  if (!f.materialUrl) {
    const m = text.match(/https?:\/\/[^\s"'<>)\]]+/i);
    if (m) f.materialUrl = m[0];
  }

  if (f.bodyRecorded === undefined) {
    if (/未记录|not recorded|body[\s_-]?not[\s_-]?saved|无请求体/i.test(text)) {
      f.bodyRecorded = false;
      notes.push('文本中明确提到请求体未记录');
    }
  }

  f.elapsedMs = f.elapsedMs ?? diffMs(f.createdAt, f.finishedAt);
  f.materialForm = f.materialForm ?? detectMaterialForm(text);
  f.modality = detectModality(text, f);
  f.form = detectForm(text, f);

  if (f.contentChars === undefined && text.length > 80) f.contentChars = text.length;

  f.notes = notes;
  return f;
}

function fillFromObject(f: ExtractedFields, obj: AnyObj, notes: string[]): void {
  const errObj = (obj.error && typeof obj.error === 'object' ? obj.error : {}) as AnyObj;
  const status = pick(obj, ['status_code', 'statusCode', 'http_status', 'httpStatus']) as number | string | undefined;
  if (status !== undefined && String(status).match(/^[1-5]\d{2}$/)) f.httpStatus = Number(status);

  // 错误码有两种常见信封：{"code":"INS-xxx"} 与 {"code":404,"reason":"MEDIA_TASK_NOT_FOUND"}。
  // 后者的 code 其实是 HTTP 状态码，真正的业务码在 reason 里，别把 404 当错误码用。
  const reason = pick(obj, ['reason', 'error.reason', 'data.reason', 'error_code_reason', 'err_reason']);
  const code = pick(obj, ['error.code', 'code', 'errorCode', 'error_code', 'err_code']);
  let codeText = code !== undefined && code !== null ? String(code).trim() : '';
  if (/^[1-5]\d{2}$/.test(codeText)) {
    if (f.httpStatus === undefined) f.httpStatus = Number(codeText);
    notes.push(`code=${codeText} 是状态码形式，记进状态码而非错误码`);
    codeText = '';
  }
  if (reason !== undefined && /^[A-Z][A-Z0-9_]{2,}$/.test(String(reason).trim())) {
    f.errorCode = String(reason).trim();
    notes.push(`业务码取自 reason 字段：${f.errorCode}`);
  } else if (codeText) {
    f.errorCode = codeText;
  }

  let msg = pick(obj, ['error.message', 'message', 'error.msg', 'msg', 'errorMessage', 'error_description', 'detail']);
  // {"status":"failed","error":"[VIDEO_TASK_FAILED] Video task failed"} 这种 error 是字符串
  if (msg === undefined && typeof obj.error === 'string') msg = obj.error;
  if (msg !== undefined) {
    const text = String(msg).slice(0, 600);
    f.errorMessage = text;
    const bracket = text.match(/^\[([A-Z][A-Z0-9_]{3,})\]/);
    if (bracket && !f.errorCode) {
      f.errorCode = bracket[1];
      notes.push(`方括号前缀 ${bracket[1]} 是兜底错误码`);
    }
  } else if (Object.keys(errObj).length === 0) notes.push('JSON 里没有 message 字段');

  // 异步任务态
  const taskStatus = pick(obj, ['data.status', 'status', 'task.status', 'state', 'data.state']);
  if (taskStatus !== undefined && typeof taskStatus !== 'object') f.taskStatus = String(taskStatus).slice(0, 40);
  const isFinal = pick(obj, ['data.is_final', 'is_final', 'isFinal', 'final']);
  if (typeof isFinal === 'boolean') f.isFinal = isFinal;


  const type = pick(obj, ['error.type', 'type', 'error_type']);
  if (type !== undefined) f.errorType = String(type).slice(0, 80);

  // 本平台视频接口用 model_id，并且把参数包在 params 里
  const model = pick(obj, [
    'model',
    'model_name',
    'model_id',
    'request.model',
    'body.model',
    'params.model',
    'params.model_id',
    'data.model_id',
  ]);
  if (model !== undefined) f.model = String(model);

  const user = pick(obj, ['user', 'username', 'user_name', 'customer', 'user_id', 'token.name']);
  if (user !== undefined && typeof user !== 'object') f.user = String(user);

  const group = pick(obj, ['group', 'group_name', 'channel_group', 'token.group']);
  if (group !== undefined && typeof group !== 'object') f.group = String(group);

  const endpoint = pick(obj, ['endpoint', 'path', 'request.path', 'url_path']);
  if (endpoint !== undefined) f.endpoint = String(endpoint);

  const requestId = pick(obj, ['request_id', 'requestId', 'x_request_id', 'trace_id', 'traceId']);
  if (requestId !== undefined) f.requestId = String(requestId);

  const upstreamTask = pick(obj, ['upstream_task_id', 'upstreamTaskId', 'provider_task_id']);
  if (upstreamTask !== undefined) f.upstreamTaskId = String(upstreamTask);

  const taskId = findTaskId(obj);
  if (taskId) f.taskId = taskId;

  const account = pick(obj, ['final_account', 'finalAccount', 'upstream_account', 'channel_name', 'channel']);
  if (account !== undefined && typeof account !== 'object') f.finalAccount = String(account);

  const stage = pick(obj, ['stage', 'phase', 'step', 'error.stage']);
  if (stage !== undefined) f.stage = String(stage);

  const createdAt = pick(obj, ['created_at', 'createdAt', 'created', 'submit_time', 'submitTime']);
  if (createdAt !== undefined) f.createdAt = String(createdAt);

  const finishedAt = pick(obj, ['finished_at', 'finishedAt', 'finished', 'complete_time', 'completeTime']);
  if (finishedAt !== undefined) f.finishedAt = String(finishedAt);

  const bodyLen = pick(obj, ['content_length', 'contentLength', 'body_length', 'request_body_length']);
  if (bodyLen !== undefined && !Number.isNaN(Number(bodyLen))) f.contentChars = Number(bodyLen);

  const mediaRoots = [
    (obj as AnyObj).messages,
    (obj as AnyObj).content,
    ((obj as AnyObj).params as AnyObj | undefined)?.content,
  ];
  const media = mediaRoots.reduce<number>((n, root) => n + countMedia(root), 0);
  if (media > 0) f.imageCount = media;
}

function findTaskId(obj: unknown, depth = 0): string | undefined {
  if (!obj || typeof obj !== 'object' || depth > 4) return undefined;
  for (const [k, v] of Object.entries(obj as AnyObj)) {
    if (typeof v === 'string' && /task.*id|id.*task/i.test(k) && v.length >= 6) return v;
    if (v && typeof v === 'object') {
      const nested = findTaskId(v, depth + 1);
      if (nested) return nested;
    }
  }
  return undefined;
}

function countMedia(messages: unknown): number {
  let n = 0;
  const walk = (v: unknown) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach(walk);
    const o = v as AnyObj;
    if (
      o.type === 'image_url' ||
      o.type === 'input_image' ||
      o.type === 'image' ||
      o.type === 'video_url' ||
      o.type === 'audio_url'
    ) {
      n += 1;
    }
    Object.values(o).forEach(walk);
  };
  walk(messages);
  return n;
}

function pick(obj: AnyObj, paths: string[]): unknown {
  for (const path of paths) {
    let cur: any = obj;
    let ok = true;
    for (const seg of path.split('.')) {
      if (cur && typeof cur === 'object' && seg in cur) cur = cur[seg];
      else {
        ok = false;
        break;
      }
    }
    if (ok && cur !== undefined && cur !== null && cur !== '') return cur;
  }
  return undefined;
}

export function tryParseJson(text: string): unknown | null {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return null;

  const candidates: string[] = [];
  if (/^[[{]/.test(trimmed)) candidates.push(trimmed);

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());

  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(trimmed.slice(first, last + 1));

  for (const c of candidates) {
    try {
      return JSON.parse(c);
    } catch {
      /* 继续尝试下一个候选 */
    }
  }
  return null;
}

export function detectMaterialForm(text: string): MaterialForm {
  const t = text ?? '';
  if (/asset:\/\//i.test(t)) return 'asset';
  if (/data:(?:image|video|audio)\/[a-z0-9.+-]+;base64,/i.test(t)) return 'inline';
  if (/"(?:image_url|video_url|input_image|image)"\s*:/.test(t) && /https?:\/\//i.test(t)) return 'url';
  if (/https?:\/\/[^\s"'<>]+\.(?:png|jpe?g|webp|gif|bmp|mp4|mov|webm|mp3|wav|m4a)\b/i.test(t)) return 'url';
  if (/上传|附件|本地文件|inline|base64/i.test(t)) return 'inline';
  return 'unknown';
}

export function detectModality(text: string, f?: ExtractedFields): Modality {
  const t = `${text ?? ''} ${f?.endpoint ?? ''}`.toLowerCase();

  if (
    /\/v1\/videos?\b|video_generation|video_url|reference_video|first_frame|last_frame|seedance|seedream.*video|kling|veo|sora|mtask_|cgt-/.test(
      t,
    )
  ) {
    return 'video-generation';
  }
  if (/\/v1\/images?\/(?:generations|edits)|image_generation|image_generations|\bseedream\b|\bflux\b|dall-e/.test(t)) {
    return 'image-generation';
  }
  if (/image_url|input_image|inline_data|data:image\/|vision|图片理解|看图/.test(t)) {
    return 'image-understanding';
  }
  if (/\baudio\b|\bspeech\b|tts|whisper|transcri|语音|音频/.test(t)) {
    return 'audio';
  }
  if (/chat\/completions|\bmessages\b|completions/.test(t)) {
    return 'text';
  }
  return 'unknown';
}

export function detectForm(text: string, f?: ExtractedFields): RequestForm {
  const t = text ?? '';
  if (/stream\s*[:=]\s*true|text\/event-stream|data:\s*\{|\[DONE\]/i.test(t)) return 'stream';
  if (f?.modality === 'video-generation' && (f?.taskId || /task_id|tasks\//i.test(t))) return 'async-task';
  if (/\/v1\/videos?\b|task_id/i.test(t)) return 'async-task';
  if (/chat\/completions|\/v1\/(?:images|embeddings|responses)/i.test(t)) return 'sync';
  return 'unknown';
}

function diffMs(a?: string, b?: string): number | undefined {
  const ta = parseTime(a);
  const tb = parseTime(b);
  if (ta === undefined || tb === undefined) return undefined;
  const d = tb - ta;
  return d >= 0 ? d : undefined;
}

export function parseTime(v?: string): number | undefined {
  if (!v) return undefined;
  const s = v.trim();
  const iso = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s) ? `${s.replace(' ', 'T')}+08:00` : s;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : t;
}

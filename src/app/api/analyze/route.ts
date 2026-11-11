import { applyLLMFallback, needsLLM, runDiagnosis } from '@/lib/diagnose';
import { llmConfigured, llmExtract, llmVerdict, type LLMOverride } from '@/lib/llm';
import { checkBaseUrl } from '@/lib/net';
import { fillMissingFields } from '@/lib/ocr';
import type { Diagnosis, ExtractedFields } from '@/lib/types';

export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_TEXT = 20000;
const MAX_IMAGE_CHARS = 6_000_000; // 单张 ~4.5MB 二进制
const MAX_IMAGES = 6;
const MAX_TOTAL_IMAGE_CHARS = 9_000_000; // Vercel 请求体上限 4.5MB，压缩后一般远低于此

/** 使用者在「配置」页填的网关/key/模型，随请求带过来，只在这一次请求内使用。 */
function parseLLM(body: Record<string, unknown>): { ok: true; value?: LLMOverride } | { ok: false; error: string } {
  const raw = body.llm;
  if (!raw || typeof raw !== 'object') return { ok: true };
  const r = raw as Record<string, unknown>;
  const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const value: LLMOverride = {
    apiKey: str(r.apiKey, 400) || undefined,
    model: str(r.model, 120) || undefined,
    visionModel: str(r.visionModel, 120) || undefined,
  };
  const baseUrl = str(r.baseUrl, 300);
  if (baseUrl) {
    const check = checkBaseUrl(baseUrl);
    if (!check.ok) return { ok: false, error: check.error };
    value.baseUrl = check.url;
  }
  return { ok: true, value };
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: '请求体不是合法 JSON' }, { status: 400 });
  }

  const text = typeof body.text === 'string' ? body.text.slice(0, MAX_TEXT) : '';
  const fields =
    body.fields && typeof body.fields === 'object' ? (body.fields as Partial<ExtractedFields>) : undefined;
  const rawImages: string[] = Array.isArray(body.images)
    ? (body.images as unknown[]).filter((s): s is string => typeof s === 'string')
    : typeof body.imageDataUrl === 'string'
      ? [body.imageDataUrl]
      : [];
  const images = rawImages.filter((s) => s.startsWith('data:image/')).slice(0, MAX_IMAGES);

  if (!text.trim() && !images.length) {
    return Response.json({ error: '没有可诊断的内容：请粘贴报错文本或上传截图' }, { status: 400 });
  }
  if (images.some((s) => s.length > MAX_IMAGE_CHARS)) {
    return Response.json({ error: '有截图太大（超过约 4.5MB），请压缩后再传，或者直接粘贴文字' }, { status: 413 });
  }
  const imageChars = images.reduce((n, s) => n + s.length, 0);
  if (imageChars > MAX_TOTAL_IMAGE_CHARS) {
    return Response.json({ error: '截图总大小超出限制，请删掉几张再诊断' }, { status: 413 });
  }

  const parsedLLM = parseLLM(body);
  if (!parsedLLM.ok) return Response.json({ error: parsedLLM.error }, { status: 400 });
  const llm = parsedLLM.value;

  let diagnosis: Diagnosis = runDiagnosis({ text, fields });
  let llmError: string | undefined;
  const startedAt = Date.now();

  // 截图里有模型名、任务号这类字段，文字里未必有——所以只要有图就识别一遍。
  // 合并顺序：文字抽出来的 > 手填的 > 截图识别的，OCR 只补空缺，绝不覆盖已有字段。
  if (images.length) {
    if (!llmConfigured(llm)) {
      const onlyImage = !text.trim();
      llmError = onlyImage
        ? '这张截图没有被识别：没有配置模型 key。去「配置」页填一个 key，或者把图里的报错文字/模型名手抄到下面的补充字段里。'
        : `这次带了 ${images.length} 张截图，但没配置模型 key，图里的模型名、任务号没被读出来（文字部分的诊断不受影响）。要读图请去「配置」页填 key，或把关键字段手填到补充字段。`;
    } else {
      const ex = await llmExtract({ images }, llm);
      if (ex.ok && ex.fields) {
        const { fields: filled, names } = fillMissingFields(diagnosis.extracted, ex.fields, fields);
        diagnosis = runDiagnosis({ text, fields: { ...filled, ...fields } });
        diagnosis = {
          ...diagnosis,
          evidence: [
            {
              kind: 'OCR' as const,
              text: names.length
                ? `以下字段是从 ${images.length} 张截图里读出来的：${names.join('、')}。请对照原图核对——识别错一个字，结论就可能错。`
                : `已看过 ${images.length} 张截图，但图里没有比文字更多的字段（模型读取）。`,
            },
            ...diagnosis.evidence,
          ].slice(0, 9),
          llm: { used: true, model: ex.model, note: '字段抽取' },
        };
      } else {
        llmError = `截图识别失败：${ex.error ?? '未知错误'}`;
      }
    }
  }

  // 规则完全没结论时才兜底一次。注意整条请求的 60 秒上限：读图已经用掉大半时不再硬塞一次模型调用，
  // 否则前端只会看到平台层的超时，反而比"这次没兜底"更难解释。
  const hasContent = Boolean(text.trim()) || Boolean(diagnosis.rawInput.trim());
  if (needsLLM(diagnosis) && hasContent) {
    if (!llmConfigured(llm)) {
      llmError =
        llmError ??
        '规则未命中，且未配置模型 key，无法做模型兜底。当前结论仅为「证据不足」。';
    } else if (Date.now() - startedAt > 30000) {
      llmError =
        llmError ??
        '截图识别占用时间较长，这次没有再调用模型兜底，当前结论来自规则。可以只粘文字再诊断一次，会快很多。';
    } else {
      const v = await llmVerdict(diagnosis.rawInput || text, llm);
      if (v.ok) {
        diagnosis = applyLLMFallback(diagnosis, v);
      } else {
        llmError = `${llmError ? `${llmError}；` : ''}大模型兜底失败：${v.error ?? '未知错误'}`;
      }
    }
  }

  return Response.json({ diagnosis, llmError });
}

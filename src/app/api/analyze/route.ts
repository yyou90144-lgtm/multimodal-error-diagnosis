import { applyLLMFallback, needsLLM, runDiagnosis } from '@/lib/diagnose';
import { llmConfigured, llmExtract, llmVerdict } from '@/lib/llm';
import type { Diagnosis, ExtractedFields } from '@/lib/types';

export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_TEXT = 20000;
const MAX_IMAGE_CHARS = 6_000_000; // 单张 ~4.5MB 二进制
const MAX_IMAGES = 6;
const MAX_TOTAL_IMAGE_CHARS = 9_000_000; // Vercel 请求体上限 4.5MB，压缩后一般远低于此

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

  let diagnosis: Diagnosis = runDiagnosis({ text, fields });
  let llmError: string | undefined;

  // 只有「纯截图」才需要视觉模型抽字段；有文字就以文字为准，避免 OCR 引入新错误
  if (!text.trim() && images.length) {
    if (!llmConfigured()) {
      return Response.json({
        diagnosis,
        llmError: '未配置 LLM_API_KEY / LLM_MODEL，截图识别不可用；请把报错文字粘贴进来。',
      });
    }
    const ex = await llmExtract({ images });
    if (ex.ok && ex.fields) {
      diagnosis = runDiagnosis({ text: '', fields: { ...ex.fields, ...fields } });
      diagnosis = {
        ...diagnosis,
        evidence: [
          {
            kind: 'OCR' as const,
            text:
              images.length > 1
                ? `以下字段来自 ${images.length} 张截图识别（模型读取），请对照原图核对；识别错一个字，结论就可能错。`
                : '以下字段来自截图识别（模型读取），请对照原图核对；识别错一个字，结论就可能错。',
          },
          ...diagnosis.evidence,
        ].slice(0, 9),
        llm: { used: true, model: ex.model, note: '字段抽取' },
      };
    } else {
      llmError = `截图识别失败：${ex.error ?? '未知错误'}`;
    }
  }

  // 规则完全没结论时才兜底一次
  const hasContent = Boolean(text.trim()) || Boolean(diagnosis.rawInput.trim());
  if (needsLLM(diagnosis) && hasContent) {
    if (!llmConfigured()) {
      llmError =
        llmError ??
        '规则未命中，且未配置 LLM_API_KEY / LLM_MODEL，无法做模型兜底。当前结论仅为「证据不足」。';
    } else {
      const v = await llmVerdict(diagnosis.rawInput || text);
      if (v.ok) {
        diagnosis = applyLLMFallback(diagnosis, v);
      } else {
        llmError = `${llmError ? `${llmError}；` : ''}大模型兜底失败：${v.error ?? '未知错误'}`;
      }
    }
  }

  return Response.json({ diagnosis, llmError });
}

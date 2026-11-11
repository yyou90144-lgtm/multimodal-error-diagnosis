import { checkBaseUrl } from '@/lib/net';
import { effectiveLLM, listModels, llmConfigured, llmExtract, type LLMOverride } from '@/lib/llm';

export const runtime = 'nodejs';
export const maxDuration = 30;

interface TestBody {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  visionModel?: string;
  fresh?: boolean;
  /** 传一张浏览器现场画出来的截图，真跑一遍「读图抽字段」，验证视觉模型是否真的能看 */
  image?: string;
}

/** 「配置」页的测试连接：只做只读探测（列模型 + 可选一次极小的对话），不改任何东西。 */
export async function POST(req: Request) {
  let body: TestBody;
  try {
    body = (await req.json()) as TestBody;
  } catch {
    return Response.json({ ok: false, error: '请求体不是合法 JSON' }, { status: 400 });
  }

  const override: LLMOverride = {
    baseUrl: body.baseUrl,
    apiKey: body.apiKey,
    model: body.model,
    visionModel: body.visionModel,
  };

  if (body.baseUrl) {
    const check = checkBaseUrl(body.baseUrl);
    if (!check.ok) return Response.json({ ok: false, error: check.error, step: 'url' }, { status: 400 });
    override.baseUrl = check.url;
  }

  if (!llmConfigured(override)) {
    return Response.json({ ok: false, error: '还没有填 key', step: 'key' }, { status: 400 });
  }

  let models: string[];
  try {
    models = await listModels(override, body.fresh !== false);
  } catch (e) {
    return Response.json({
      ok: false,
      step: 'models',
      error: e instanceof Error ? e.message : String(e),
    });
  }

  if (!models.length) {
    return Response.json({ ok: false, step: 'models', error: '网关返回了空的模型列表' });
  }

  const result: Record<string, unknown> = {
    ok: true,
    step: 'models',
    models: models.slice(0, 80),
    count: models.length,
  };

  // 指定了模型就顺手发一个 1 句话的请求，确认这个模型真能用（而不是列表里有、调用时报错）
  const probeModel = (body.visionModel || body.model || '').trim();
  if (probeModel) {
    const started = Date.now();
    const rt = effectiveLLM(override);
    try {
      const res = await fetch(`${rt.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${rt.apiKey}`,
        },
        body: JSON.stringify({
          model: probeModel,
          messages: [{ role: 'user', content: '只回复两个字：可用' }],
          max_tokens: 8,
          temperature: 0,
        }),
        signal: AbortSignal.timeout(20000),
      });
      const text = await res.text();
      result.probe = res.ok
        ? { ok: true, model: probeModel, ms: Date.now() - started, reply: text.slice(0, 120) }
        : { ok: false, model: probeModel, ms: Date.now() - started, status: res.status, error: text.slice(0, 300) };
    } catch (e) {
      result.probe = { ok: false, model: probeModel, error: e instanceof Error ? e.message : String(e) };
    }
  }

  return Response.json(result);
}

/**
 * 专测「看图」：给一张图，看模型能不能把图里的字段读出来。
 * 只看 HTTP 200 是不够的——很多模型会礼貌地回一句「我无法查看图片」，状态码照样是 200。
 */
export async function PUT(req: Request) {
  let body: TestBody & { image?: string; expect?: { model?: string; httpStatus?: number } };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: '请求体不是合法 JSON' }, { status: 400 });
  }

  const image = (body.image ?? '').trim();
  if (!image.startsWith('data:image/')) {
    return Response.json({ ok: false, step: 'image', error: '没有收到图片' }, { status: 400 });
  }

  const override: LLMOverride = {
    baseUrl: body.baseUrl,
    apiKey: body.apiKey,
    model: body.model,
    visionModel: body.visionModel,
  };
  if (body.baseUrl) {
    const check = checkBaseUrl(body.baseUrl);
    if (!check.ok) return Response.json({ ok: false, error: check.error, step: 'url' }, { status: 400 });
    override.baseUrl = check.url;
  }
  if (!llmConfigured(override)) {
    return Response.json({ ok: false, error: '还没有填 key', step: 'key' }, { status: 400 });
  }

  const started = Date.now();
  const r = await llmExtract({ images: [image] }, override);
  if (!r.ok) {
    return Response.json({ ok: false, step: 'vision', model: r.model, ms: Date.now() - started, error: r.error });
  }

  const f = r.fields ?? {};
  const wantModel = (body.expect?.model ?? '').toLowerCase();
  const wantStatus = body.expect?.httpStatus;
  const readModel = (f.model ?? '').toLowerCase();
  const matched =
    (!wantModel || readModel.includes(wantModel)) && (wantStatus === undefined || f.httpStatus === wantStatus);

  return Response.json({
    ok: true,
    step: 'vision',
    model: r.model,
    ms: Date.now() - started,
    read: {
      httpStatus: f.httpStatus ?? null,
      model: f.model ?? null,
      errorMessage: f.errorMessage ?? null,
    },
    matched,
    error: matched ? undefined : `模型能读图，但读出来的字段和图上写的不一致（图上 model=${body.expect?.model ?? '-'}、HTTP=${wantStatus ?? '-'}）`,
  });
}

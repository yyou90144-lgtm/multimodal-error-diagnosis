import { checkBaseUrl } from '@/lib/net';
import { effectiveLLM, listModels, llmConfigured, type LLMOverride } from '@/lib/llm';

export const runtime = 'nodejs';
export const maxDuration = 30;

interface TestBody {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  visionModel?: string;
  fresh?: boolean;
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

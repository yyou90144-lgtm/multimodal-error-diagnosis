import { checkBaseUrl } from '@/lib/net';

export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_BODY = 300_000; // ~300KB，够放一张 base64 小图
const MAX_RESP = 20_000;
const DEFAULT_BASE = 'https://api.naoshengyun.com';

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

/**
 * 在平台上直接发一次请求。
 *
 * 为什么放在服务端：浏览器直连网关会被 CORS 挡住，而且 key 不该出现在网络面板里。
 * 为什么只允许 /v1/... 这种同源路径：base 已经过 checkBaseUrl（拒私网/拒非 https），
 * 路径只用 pathname 覆盖，不会把请求带到别的域名上去。
 */
export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, error: '请求体不是合法 JSON' }, { status: 400 });
  }

  const apiKey = str(body.apiKey, 400) || process.env.LLM_API_KEY || '';
  if (!apiKey) {
    return Response.json(
      {
        ok: false,
        error:
          '没有 key：「复现」页的复测框里填一个能调这个接口的 key（和「配置」页的模型 key 不是一回事），或者让部署方在环境变量里配 LLM_API_KEY',
      },
      { status: 400 },
    );
  }

  const baseRaw = str(body.baseUrl, 300) || DEFAULT_BASE;
  const check = checkBaseUrl(baseRaw);
  if (!check.ok) return Response.json({ ok: false, error: check.error }, { status: 400 });

  const path = str(body.path, 300) || '/v1/chat/completions';
  if (!/^\/[A-Za-z0-9._~\-/]*$/.test(path) || path.startsWith('//')) {
    return Response.json({ ok: false, error: '接口路径只能填 /v1/... 这类相对路径' }, { status: 400 });
  }

  const method = body.method === 'GET' ? 'GET' : 'POST';
  let rawBody = typeof body.body === 'string' ? body.body : JSON.stringify(body.body ?? {});
  if (rawBody.length > MAX_BODY) {
    return Response.json({ ok: false, error: '请求体太大（超过 300KB），图片请压缩或改用 URL' }, { status: 413 });
  }
  if (method === 'POST') {
    try {
      JSON.parse(rawBody);
    } catch (e) {
      return Response.json(
        { ok: false, error: `请求体不是合法 JSON：${e instanceof Error ? e.message : String(e)}` },
        { status: 400 },
      );
    }
  }

  const url = new URL(check.url);
  url.pathname = path;
  url.search = '';
  url.hash = '';

  const timeoutMs = Math.min(60_000, Math.max(3_000, Number(body.timeoutMs) || 45_000));
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const started = Date.now();

  try {
    const res = await fetch(url, {
      method,
      signal: ac.signal,
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream, */*',
      },
      body: method === 'GET' ? undefined : rawBody,
      cache: 'no-store',
    });
    const text = await res.text();
    return Response.json({
      ok: true,
      status: res.status,
      statusText: res.statusText,
      elapsedMs: Date.now() - started,
      contentType: res.headers.get('content-type') ?? '',
      requestId: res.headers.get('x-request-id') ?? res.headers.get('request-id') ?? '',
      bodyText: text.slice(0, MAX_RESP),
      truncated: text.length > MAX_RESP,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const timeout = ac.signal.aborted;
    return Response.json({
      ok: false,
      error: timeout ? `等了 ${Math.round(timeoutMs / 1000)} 秒没有响应（超时）` : `请求发不出去：${msg}`,
      elapsedMs: Date.now() - started,
    });
  } finally {
    clearTimeout(timer);
  }
}

// 多图接口的冒烟测试：不需要 LLM key，只验证入参处理与降级路径是否正确
const BASE = 'http://127.0.0.1:3417';

// 1x1 透明 PNG
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function post(body) {
  const res = await fetch(`${BASE}/api/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

const cases = [];

// 两张图 + 无 key → 200，带 llmError，说明已经按多图路径处理
{
  const r = await post({ images: [PNG, PNG] });
  cases.push({
    name: '两张截图（无 key）',
    ok: r.status === 200 && !!r.json.llmError,
    detail: `HTTP ${r.status} · ${r.json.llmError ?? '(无 llmError)'}`,
  });
}

// 六个图 + 文字
{
  const r = await post({ text: 'HTTP 400 temperature unsupported', images: new Array(6).fill(PNG) });
  cases.push({
    name: '六张截图 + 文字',
    ok: r.status === 200 && !!r.json.diagnosis,
    detail: `HTTP ${r.status} · 标题「${r.json.diagnosis?.title ?? '-'}」`,
  });
}

// 空 images 数组 + 无文本 → 400
{
  const r = await post({ images: [] });
  cases.push({ name: '空请求', ok: r.status === 400, detail: `HTTP ${r.status} · ${r.json.error}` });
}

// 单图兼容字段 imageDataUrl
{
  const r = await post({ imageDataUrl: PNG });
  cases.push({
    name: '旧字段 imageDataUrl 仍可用',
    ok: r.status === 200,
    detail: `HTTP ${r.status}`,
  });
}

// 超过上限（7 张）应被截断到 6，不报错
{
  const r = await post({ images: new Array(7).fill(PNG) });
  cases.push({
    name: '七张截图被截断',
    ok: r.status === 200,
    detail: `HTTP ${r.status} · ${r.json.llmError ?? '已处理'}`,
  });
}

for (const c of cases) console.log(`${c.ok ? '✓' : '✗'} ${c.name} — ${c.detail}`);
const failed = cases.filter((c) => !c.ok).length;
console.log(failed ? `\n${failed} 项未通过` : '\n多图接口 OK');
process.exit(failed ? 1 : 0);

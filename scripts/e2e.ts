/**
 * 端到端冒烟测试：直接调用 route handler 与组件渲染，绕过 next dev/build 的子进程。
 * 运行：node scripts/run-e2e.js
 */
import { POST as analyze } from '@/app/api/analyze/route';
import { GET as listCases, POST as saveCase } from '@/app/api/cases/route';
import { POST as llmTest, PUT as llmTestPut } from '@/app/api/llm/test/route';
import { POST as reproRun } from '@/app/api/repro/run/route';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import DiagnosisCard from '@/components/DiagnosisCard';
import ReproPanel from '@/components/ReproPanel';
import SimilarCases from '@/components/SimilarCases';
import RetestPanel from '@/components/RetestPanel';
import { toCase } from '@/lib/store';
import type { Diagnosis } from '@/lib/types';

const samples: { name: string; text: string; fields?: Record<string, unknown> }[] = [
  {
    name: 'temperature 400',
    text: `HTTP/1.1 400 Bad Request\n{"error":{"message":"Unsupported value: 'temperature' does not support 0 with this model. Only the default (1) value is supported.","type":"invalid_request_error","code":"unsupported_value"}}`,
  },
  {
    name: '参考视频 空 code',
    text: `POST /v1/video/generations 202\n{"task_id":"mtask_9f3c2b1a7d","status":"failed","error":{"code":"","message":"Video task failed"},"created_at":"2026-11-10T22:25:23+08:00","finished_at":"2026-11-10T22:25:41+08:00","model":"seedance-1-0-pro-250528"}`,
    fields: { model: 'seedance-1-0-pro-250528' },
  },
  {
    name: 'max_tokens 被包成 502',
    text: `HTTP/1.1 502 Bad Gateway\n{"code":"UPSTREAM_ERROR","message":"Upstream request failed: max_tokens is too large: 65536. This model supports at most 8192 completion tokens.","request_id":"3f8a1c22-77bd-4a0e-9a51-2f0b6d1e8c44"}`,
  },
  {
    name: '413 请求体过大',
    text: `HTTP/1.1 413 Payload Too Large\n{"error":{"message":"request body too large, max 10MB","type":"invalid_request_error"}}`,
  },
  {
    name: '音频格式不支持',
    text: `HTTP/1.1 400 Bad Request\n{"error":{"code":"invalid_audio","message":"audio format not supported: silk codec, please convert to wav or mp3"}}`,
  },
  {
    name: '异步任务查不到',
    text: `GET /v1/video/generations/mtask_7788 404\n{"error":{"code":"task_not_found","message":"task not found"}}`,
  },
];

async function callAnalyze(text: string, fields?: Record<string, unknown>) {
  const req = new Request('http://127.0.0.1:3417/api/analyze', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, fields }),
  });
  const res = await analyze(req as unknown as Parameters<typeof analyze>[0]);
  const json = (await res.json()) as { diagnosis?: Diagnosis; llmError?: string; error?: string };
  return { status: res.status, json };
}

async function main() {
  let failures = 0;
  const first: Diagnosis[] = [];

  for (const s of samples) {
    const { status, json } = await callAnalyze(s.text, s.fields);
    if (status !== 200 || !json.diagnosis) {
      failures++;
      console.log(`✗ ${s.name} → HTTP ${status} ${json.error ?? ''}`);
      continue;
    }
    const d = json.diagnosis;
    first.push(d);
    const ok =
      Boolean(d.title) &&
      Boolean(d.customerScript.includes('【结论】')) &&
      Boolean(d.internalNote.includes('定性')) &&
      d.evidence.length > 0 &&
      d.nextSteps.length > 0;
    if (!ok) failures++;
    console.log(
      `${ok ? '✓' : '✗'} ${s.name} → [${d.confidence}] ${d.positionLayer} / ${d.responsibilityLayer} :: ${d.title}`,
    );
  }

  // 空输入应被拒
  const empty = await analyze(
    new Request('http://127.0.0.1:3417/api/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }) as unknown as Parameters<typeof analyze>[0],
  );
  const emptyOk = empty.status === 400;
  if (!emptyOk) failures++;
  console.log(`${emptyOk ? '✓' : '✗'} 空输入 → HTTP ${empty.status}`);

  // 组件渲染
  if (first[0]) {
    const html = renderToStaticMarkup(React.createElement(DiagnosisCard, { diagnosis: first[0] }));
    const ok = html.includes('客户版') && html.includes('下一步') && html.includes('已排除');
    if (!ok) failures++;
    console.log(`${ok ? '✓' : '✗'} DiagnosisCard 渲染 → ${html.length} 字符`);

    const reproHtml = renderToStaticMarkup(React.createElement(ReproPanel, { diagnosis: first[0] }));
    const reproOk = reproHtml.includes('接口地址') && reproHtml.includes('复现要点');
    if (!reproOk) failures++;
    console.log(`${reproOk ? '✓' : '✗'} ReproPanel 渲染 → ${reproHtml.length} 字符`);

    // 相似案例面板：命中时要能看见分数、状态、适用条件
    const fakeCase = {
      ...toCase(first[0], { title: '参考视频失败（历史案例）', verdict: 'confirmed' as const, appliesWhen: '真人素材 + 参考视频', owner: '小王' }),
      id: '22222222-2222-4222-8222-222222222222',
    };
    const simHtml = renderToStaticMarkup(
      React.createElement(SimilarCases, {
        matches: [{ item: fakeCase, score: 81, reasons: ['报错文案高度重合'], strong: true }],
        onAdopt: () => {},
      }),
    );
    const simOk = simHtml.includes('高度相似的案例') && simHtml.includes('81') && simHtml.includes('小王') && simHtml.includes('适用条件');
    if (!simOk) failures++;
    console.log(`${simOk ? '✓' : '✗'} SimilarCases 渲染 → ${simHtml.length} 字符`);

    // 复测对比块：结论、对比表、两个决断按钮都要在
    const afterRetest: Diagnosis = {
      ...first[0],
      extracted: { ...first[0].extracted, requestId: '021761234567890abcdef', httpStatus: 502 },
    };
    const retestHtml = renderToStaticMarkup(
      React.createElement(RetestPanel, {
        before: first[0],
        after: afterRetest,
        run: {
          ok: true,
          status: 502,
          statusText: 'Bad Gateway',
          elapsedMs: 1260,
          contentType: 'application/json',
          requestId: '021761234567890abcdef',
          bodyText: '{"code":"","message":"Video task failed"}',
        },
        request: { method: 'POST', base: 'https://api.naoshengyun.com', path: '/v1/video/generations' },
        at: Date.now(),
        onAdopt: () => {},
        onDiscard: () => {},
      }),
    );
    const retestParts = ['复测结果', '以复测结果为准', '丢弃复测结果', '502', '021761234567890abcdef'];
    const retestOk = retestParts.every((s) => retestHtml.includes(s));
    if (!retestOk) failures++;
    console.log(
      `${retestOk ? '✓' : '✗'} RetestPanel 渲染 → ${retestHtml.length} 字符${
        retestOk ? '' : `，缺：${retestParts.filter((s) => !retestHtml.includes(s)).join('、')}`
      }`,
    );
  }

  const runNoKey = await reproRun(
    new Request('http://127.0.0.1:3417/api/repro/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/v1/chat/completions', body: '{}' }),
    }),
  );
  const runNoKeyJson = (await runNoKey.json()) as { error?: string };
  const runNoKeyOk = runNoKey.status === 400 && (runNoKeyJson.error ?? '').includes('key');
  if (!runNoKeyOk) failures++;
  console.log(`${runNoKeyOk ? '✓' : '✗'} POST /api/repro/run 缺 key → HTTP ${runNoKey.status}`);

  const runBadPath = await reproRun(
    new Request('http://127.0.0.1:3417/api/repro/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: 'sk-test', path: '//evil.example.com/x', body: '{}' }),
    }),
  );
  const badPathOk = runBadPath.status === 400;
  if (!badPathOk) failures++;
  console.log(`${badPathOk ? '✓' : '✗'} POST /api/repro/run 拒绝跨域路径 → HTTP ${runBadPath.status}`);

  const runPrivate = await reproRun(
    new Request('http://127.0.0.1:3417/api/repro/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: 'sk-test', baseUrl: 'https://127.0.0.1.nip.io', path: '/v1/models', body: '{}' }),
    }),
  );
  const privateOk = runPrivate.status === 400;
  if (!privateOk) failures++;
  console.log(`${privateOk ? '✓' : '✗'} POST /api/repro/run 拒绝私网地址 → HTTP ${runPrivate.status}`);

  // 案例库接口（未配 Supabase 时应降级为 local 且不报错）
  const listRes = await listCases();
  const listJson = (await listRes.json()) as { ok?: boolean; storage?: string; cases?: unknown[] };
  const listOk = listRes.status === 200;
  if (!listOk) failures++;
  console.log(
    `${listOk ? '✓' : '✗'} GET /api/cases → HTTP ${listRes.status} storage=${listJson.storage ?? '-'} 条数=${listJson.cases?.length ?? 0}`,
  );

  const saveRes = await saveCase(
    new Request('http://127.0.0.1:3417/api/cases', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'e2e 冒烟用例',
        modality: 'text',
        confidence: 'strong',
        positionLayer: '参数映射与转译',
        responsibilityLayer: '客户参数',
        tags: ['e2e'],
        note: '由 e2e 写入，可删除',
        rawInput: 'hello',
        diagnosis: first[0] ?? {},
      }),
    }) as unknown as Parameters<typeof saveCase>[0],
  );
  const saveJson = (await saveRes.json()) as { ok?: boolean; storage?: string };
  const saveOk = saveRes.status === 200 && !saveJson.ok === (saveJson.storage === 'local');
  if (!saveOk) failures++;
  console.log(
    `${saveOk ? '✓' : '✗'} POST /api/cases → HTTP ${saveRes.status} ok=${String(saveJson.ok)} storage=${saveJson.storage ?? '-'}`,
  );

  // 「配置」页的三道闸：地址校验、缺 key、analyze 侧同样校验
  const badUrl = await llmTest(
    new Request('http://127.0.0.1:3417/api/llm/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: 'http://10.0.0.1/v1', apiKey: 'sk-test' }),
    }) as unknown as Parameters<typeof llmTest>[0],
  );
  const badUrlJson = (await badUrl.json()) as { ok?: boolean; error?: string };
  const badUrlOk = badUrl.status === 400 && /https|内网/.test(badUrlJson.error ?? '');
  if (!badUrlOk) failures++;
  console.log(`${badUrlOk ? '✓' : '✗'} POST /api/llm/test 内网地址 → HTTP ${badUrl.status} ${badUrlJson.error ?? ''}`);

  const noKey = await llmTest(
    new Request('http://127.0.0.1:3417/api/llm/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: 'https://api.example.com' }),
    }) as unknown as Parameters<typeof llmTest>[0],
  );
  const noKeyJson = (await noKey.json()) as { ok?: boolean; step?: string };
  const noKeyOk = noKey.status === 400 && noKeyJson.step !== 'models';
  if (!noKeyOk) failures++;
  console.log(`${noKeyOk ? '✓' : '✗'} POST /api/llm/test 缺 key → HTTP ${noKey.status} step=${noKeyJson.step ?? '-'}`);

  const visionNoImage = await llmTestPut(
    new Request('http://127.0.0.1:3417/api/llm/test', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: 'sk-test' }),
    }) as unknown as Parameters<typeof llmTestPut>[0],
  );
  const visionNoImageJson = (await visionNoImage.json()) as { error?: string; step?: string };
  const visionNoImageOk = visionNoImage.status === 400 && visionNoImageJson.step === 'image';
  if (!visionNoImageOk) failures++;
  console.log(`${visionNoImageOk ? '✓' : '✗'} PUT /api/llm/test 没图 → HTTP ${visionNoImage.status} step=${visionNoImageJson.step ?? '-'}`);

  const visionNoKey = await llmTestPut(
    new Request('http://127.0.0.1:3417/api/llm/test', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image: 'data:image/png;base64,AAAA' }),
    }) as unknown as Parameters<typeof llmTestPut>[0],
  );
  const visionNoKeyJson = (await visionNoKey.json()) as { step?: string };
  const visionNoKeyOk = visionNoKey.status === 400 && visionNoKeyJson.step === 'key';
  if (!visionNoKeyOk) failures++;
  console.log(`${visionNoKeyOk ? '✓' : '✗'} PUT /api/llm/test 缺 key → HTTP ${visionNoKey.status} step=${visionNoKeyJson.step ?? '-'}`);

  const badAnalyze = await analyze(
    new Request('http://127.0.0.1:3417/api/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'x', llm: { baseUrl: 'http://127.0.0.1:8080' } }),
    }) as unknown as Parameters<typeof analyze>[0],
  );
  const badAnalyzeOk = badAnalyze.status === 400;
  if (!badAnalyzeOk) failures++;
  console.log(`${badAnalyzeOk ? '✓' : '✗'} POST /api/analyze 非法 llm.baseUrl → HTTP ${badAnalyze.status}`);

  const withKey = await analyze(
    new Request('http://127.0.0.1:3417/api/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: '400 Unsupported value: "temperature" does not support 0',
        llm: { baseUrl: 'https://api.example.com', apiKey: 'sk-test' },
      }),
    }) as unknown as Parameters<typeof analyze>[0],
  );
  const withKeyJson = (await withKey.json()) as { diagnosis?: Diagnosis };
  const withKeyOk = withKey.status === 200 && Boolean(withKeyJson.diagnosis?.title);
  if (!withKeyOk) failures++;
  console.log(`${withKeyOk ? '✓' : '✗'} POST /api/analyze 带个人 key（规则命中，不应需要网络）→ HTTP ${withKey.status}`);

  console.log(failures === 0 ? '\nE2E OK' : `\nE2E FAILED: ${failures}`);
  if (failures > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

/**
 * 回归测试：用历史真实样本跑规则引擎，检查「位置层 / 责任层 / 客户版红线」。
 * 运行：node node_modules\tsx\dist\cli.mjs scripts/regression.ts
 */
import { runDiagnosis } from '../src/lib/diagnose';
import { buildRepro, toCurl, toPython } from '../src/lib/repro';
import { rankCases, scoreCase } from '../src/lib/caseMatch';
import { toCase } from '../src/lib/store';
import { extract } from '../src/lib/extract';
import { fillMissingFields } from '../src/lib/ocr';
import type { Diagnosis } from '../src/lib/types';

interface Case {
  name: string;
  input: string;
  expect: {
    position?: string;
    responsibility?: string;
    titleIncludes?: string;
    /** 客户版里绝对不能出现的词 */
    forbid?: string[];
    /** 客户版里必须出现的词（比如 pending 时必须说待确认） */
    require?: string[];
  };
}

const cases: Case[] = [
  {
    name: 'LiteVar 转译 502（上游 400 被包成 502）',
    input: `HTTP/1.1 502 Bad Gateway
{"code":"UPSTREAM_ERROR","message":"upstream returned status 400: Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.","request_id":"req_7f3a2c91"}`,
    expect: {
      position: '参数映射与转译',
      responsibility: '双方',
      require: ['max_tokens'],
      forbid: ['火山', 'Ark', '字节'],
    },
  },
  {
    name: 'temperature 400（客户参数直接透传）',
    input: `400 {"error":{"message":"Unsupported value: 'temperature' does not support 0 with this model. Only the default (1) value is supported.","type":"invalid_request_error","param":"temperature","code":"unsupported_value"}}`,
    expect: {
      position: '参数映射与转译',
      responsibility: '客户参数',
      require: ['temperature'],
    },
  },
  {
    name: 'max_tokens 超上限被包装成 502',
    input: `502 {"code":"","message":"Upstream request failed: 400 Invalid 'max_tokens': integer above maximum value. Expected a value <= 8192, but got 100000."}`,
    expect: {
      responsibility: '客户参数',
      require: ['8192'],
    },
  },
  {
    name: '503 无可用账号',
    input: `503 {"error":{"code":"no_available_account","message":"当前分组下没有可用账号"}}`,
    expect: {
      position: '路由与模型映射',
      responsibility: '待确认',
    },
  },
  {
    name: '流式中断（响应已开始后转发失败）',
    input: `HTTP/1.1 200 OK
data: {"id":"chatcmpl-1","choices":[{"delta":{"content":"你"}}]}
data: {"error":{"message":"Forward failed after response started: upstream connection reset"}}`,
    expect: {
      position: '流式转发',
      responsibility: '双方',
    },
  },
  {
    name: '#95308 缺 model 400',
    input: `400 {"error":{"message":"you must provide a model parameter","type":"invalid_request_error"}}`,
    expect: {
      position: '入站校验',
      responsibility: '客户参数',
      require: ['model'],
    },
  },
  {
    name: '#89282 请求体 413',
    input: `413 {"error":{"message":"Request body too large. maximum size 10485760 bytes"}}`,
    expect: {
      position: '入站校验',
      responsibility: '客户参数',
    },
  },
  {
    name: '#93193 上游返回非 JSON 被包成 502',
    input: `HTTP/1.1 502 Bad Gateway {"code":"","message":"Upstream request failed: invalid character '<' looking for beginning of value"}`,
    expect: {
      position: '回传与组装',
      responsibility: '平台代码',
    },
  },
  {
    name: '参考视频 空 code + 任务失败 + 无上游 id（22 秒）',
    input: `{"code":"","message":"Video task failed","task_id":"mtask_9c1f2ab7"}  耗时 12 秒`,
    expect: {
      position: '素材前置处理',
      responsibility: '待确认',
      require: ['待确认'],
    },
  },
];

const FORBIDDEN_INTERNAL = ['火山', 'Ark', 'LiteVar', '字节', '豆包', '账号池'];

let pass = 0;
let fail = 0;

for (const c of cases) {
  const d: Diagnosis = runDiagnosis({ text: c.input });
  const problems: string[] = [];

  if (c.expect.position && d.positionLayer !== c.expect.position) {
    problems.push(`位置层 期望「${c.expect.position}」实际「${d.positionLayer}」`);
  }
  if (c.expect.responsibility && d.responsibilityLayer !== c.expect.responsibility) {
    problems.push(`责任层 期望「${c.expect.responsibility}」实际「${d.responsibilityLayer}」`);
  }
  if (c.expect.titleIncludes && !d.title.includes(c.expect.titleIncludes)) {
    problems.push(`标题不含「${c.expect.titleIncludes}」：${d.title}`);
  }
  for (const w of c.expect.require ?? []) {
    if (!d.customerScript.includes(w)) problems.push(`客户版缺少「${w}」`);
  }
  for (const w of [...(c.expect.forbid ?? []), ...FORBIDDEN_INTERNAL]) {
    if (d.customerScript.includes(w)) problems.push(`客户版出现内部词「${w}」`);
  }
  if (d.confidence !== 'strong' && !/(待确认|进一步确认|未确认)/.test(d.customerScript)) {
    problems.push('非 strong 结论未在客户版标注待确认');
  }

  if (problems.length) {
    fail++;
    console.log(`\n✗ ${c.name}`);
    for (const p of problems) console.log(`    - ${p}`);
    console.log(`    实际：${d.title} | ${d.positionLayer} | ${d.responsibilityLayer} | ${d.confidence}`);
    console.log(`    命中：${d.hits.map((h) => `${h.ruleId}(${h.score})`).join(', ') || '无'}`);
  } else {
    pass++;
    console.log(`✓ ${c.name} → ${d.title} | ${d.positionLayer} | ${d.responsibilityLayer} | ${d.confidence}`);
  }
}

console.log(`\n${pass} passed, ${fail} failed, ${cases.length} total`);

// ---- 复现请求生成 ----
let reproFail = 0;
function checkRepro(name: string, ok: boolean, detail: string) {
  if (ok) console.log(`✓ ${name}`);
  else {
    reproFail++;
    console.log(`✗ ${name} — ${detail}`);
  }
}

{
  const d = runDiagnosis({ text: `{"code":"","message":"Video task failed","task_id":"mtask_9c1f2ab7"}` });
  const spec = buildRepro({ ...d, raw: d.rawInput, fields: d.extracted });
  checkRepro('复现·视频任务走 /v1/video/generations', spec.path === '/v1/video/generations', spec.path);
  checkRepro('复现·模型名取到 seedance', String(spec.body.model ?? '') !== '', JSON.stringify(spec.body));
  checkRepro('复现·curl 用 $API_KEY 占位', toCurl(spec).includes('$API_KEY'), toCurl(spec));
}

{
  const d = runDiagnosis({
    text: `400 {"error":{"message":"Unsupported value: 'temperature' does not support 0 with this model.","param":"temperature"}}`,
  });
  const spec = buildRepro({ ...d, raw: d.rawInput, fields: d.extracted });
  checkRepro('复现·temperature=0 被带进模板', spec.body.temperature === 0, JSON.stringify(spec.body));
}

{
  const raw = `HTTP/1.1 400 {"model":"gpt-4o-mini","messages":[{"role":"user","content":"hi"}],"max_tokens":200000}
{"error":{"message":"max_tokens is too large","code":"invalid_value"}}`;
  const d = runDiagnosis({ text: raw });
  const spec = buildRepro({ ...d, raw: d.rawInput, fields: d.extracted });
  checkRepro('复现·原文里的请求体被还原', spec.fromOriginal, JSON.stringify(spec.body));
  checkRepro(
    '复现·还原后保留 max_tokens',
    (spec.body.max_tokens as number) === 200000,
    JSON.stringify(spec.body),
  );
  checkRepro('复现·Python 用 os.environ', toPython(spec).includes("os.environ['API_KEY']"), toPython(spec));
}

/* ---------- 案例检索：同一个人问第二次，应该直接给出旧结论 ---------- */
let caseFail = 0;
function checkCase(name: string, ok: boolean, detail?: string) {
  if (!ok) {
    caseFail++;
    console.error(`FAIL ${name}${detail ? ` → ${detail}` : ''}`);
  } else {
    console.log(`ok   ${name}`);
  }
}

{
  const raw = `HTTP/1.1 400
{"error":{"message":"Unsupported value: 'temperature' does not support 0 with this model.","param":"temperature","code":"unsupported_value"}}`;
  const c = toCase(runDiagnosis({ text: raw }), { title: 'temperature 传 0 被拒', verdict: 'confirmed' });
  const hits = rankCases(raw, [c]);
  checkCase('案例命中·同一段报错', hits.length === 1 && hits[0].strong, JSON.stringify(hits.map((h) => h.score)));
  checkCase('案例命中·分数足够高', (hits[0]?.score ?? 0) >= 70, String(hits[0]?.score));

  const other = toCase(runDiagnosis({ text: `{"code":"","message":"Video task failed"}` }), { title: '视频失败' });
  const hits2 = rankCases(raw, [other]);
  checkCase('案例不命中·无关案例', hits2.length === 0, JSON.stringify(hits2.map((h) => h.score)));

  const overturned = { ...c, id: 'x', verdict: 'overturned' as const };
  const a = scoreCase(raw, c).score;
  const b = scoreCase(raw, overturned).score;
  checkCase('案例降权·已推翻的结论', a - b >= 20, `${a} vs ${b}`);
}

{
  const raw = `{"code":"","message":"Video task failed","task_id":"mtask_9f2c1b7a"}`;
  const same = toCase(runDiagnosis({ text: raw }), { title: '参考视频失败' });
  const diffModality = { ...same, id: 'y', modality: 'image-generation' };
  checkCase('案例降权·模态不同', scoreCase(raw, same).score - scoreCase(raw, diffModality).score >= 15);
}

/* ---------- 截图字段合并：OCR 只能补空缺 ---------- */
{
  const text = `HTTP/1.1 400 {"error":{"message":"bad param"}} {"model":"gpt-4o"}`;
  const base = extract(text);
  const merged = fillMissingFields(base, { model: 'seedance-1.0', taskId: 'mtask_abc' });
  checkCase('OCR 不覆盖文字里的模型名', merged.fields.model === undefined, JSON.stringify(merged.fields));
  checkCase('OCR 补上文字里没有的任务号', merged.fields.taskId === 'mtask_abc', JSON.stringify(merged.fields));

  const manual = fillMissingFields(base, { taskId: 'mtask_ocr' }, { taskId: 'mtask_manual' });
  checkCase('手填字段优先于 OCR', manual.fields.taskId === undefined, JSON.stringify(manual.fields));
}

console.log(`${reproFail ? `${reproFail} repro failed` : 'repro ok'}`);
if (fail > 0 || reproFail > 0 || caseFail > 0) process.exitCode = 1;

import { seedCases } from '../src/lib/seedCases';
import { runDiagnosis } from '../src/lib/diagnose';
import { extract } from '../src/lib/extract';
import { rankCases } from '../src/lib/caseMatch';

let pass = 0;
let fail = 0;

function ok(name: string, cond: boolean, detail?: unknown): void {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}`, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300));
  }
}

console.log('种子案例');

const cases = seedCases();
ok('12 条种子案例全部构建成功', cases.length === 12, cases.length);
ok('id 不重复', new Set(cases.map((c) => c.id)).size === cases.length);
ok(
  '每条都有客户版话术',
  cases.every((c) => typeof c.diagnosis.customerScript === 'string' && c.diagnosis.customerScript.includes('【结论】')),
);
ok(
  '每条都有适用条件',
  cases.every((c) => Boolean(c.appliesWhen && c.appliesWhen.length > 8)),
);
ok('origin 都是 seed', cases.every((c) => c.origin === 'seed'));
ok(
  '位置层不是「待定位」以外的空值',
  cases.every((c) => Boolean(c.positionLayer)),
);

const byId = new Map(cases.map((c) => [c.id, c]));
ok('err-010 抽取到兜底错误码', byId.get('err-010')?.diagnosis.extracted.errorCode === 'VIDEO_TASK_FAILED');
ok('err-010 识别为异步任务态 failed', byId.get('err-010')?.diagnosis.extracted.taskStatus === 'failed');
ok(
  'err-010 定性为素材前置/待确认（人工覆盖）',
  byId.get('err-010')?.positionLayer === '素材前置处理' && byId.get('err-010')?.confidence === 'pending',
);
ok(
  'err-005 命中「外层文案掩盖 cause」',
  Boolean(byId.get('err-005')?.diagnosis.hits.some((h) => h.ruleId === 'gen-message-masks-cause')),
);
ok(
  'err-002 命中端点误判规则',
  Boolean(byId.get('err-002')?.diagnosis.hits.some((h) => h.ruleId === 'gen-model-not-in-group')),
);
ok(
  'err-009 命中真人认证 502 规则',
  Boolean(byId.get('err-009')?.diagnosis.hits.some((h) => h.ruleId === 'vid-liveness-502')),
);
ok(
  'err-012 命中重复 message_start 规则',
  Boolean(byId.get('err-012')?.diagnosis.hits.some((h) => h.ruleId === 'gen-duplicate-message-start')),
);
ok(
  'err-006 命中 anthropic-beta 规则',
  Boolean(byId.get('err-006')?.diagnosis.hits.some((h) => h.ruleId === 'tr-anthropic-beta-bedrock')),
);

console.log('真实契约抽取');

const videoReq = JSON.stringify({
  model_id: 'seedance-2.5',
  params: {
    content: [
      { type: 'text', text: '将@图片1中的猫定义为主体1' },
      { type: 'image_url', image_url: { url: 'https://example.com/a.jpg' }, role: 'reference_image' },
      { type: 'video_url', video_url: { url: 'https://example.com/b.mp4' }, role: 'reference_video' },
      { type: 'audio_url', audio_url: { url: 'https://example.com/c.mp3' }, role: 'reference_audio' },
    ],
    duration: 5,
    ratio: '16:9',
  },
});
const f1 = extract(videoReq);
ok('model_id 被当成模型名', f1.model === 'seedance-2.5', f1.model);
ok('params.content 里的素材被计数为 3', f1.imageCount === 3, f1.imageCount);
ok('识别为视频生成 + 远程 URL 素材', f1.modality === 'video-generation' && f1.materialForm === 'url', {
  m: f1.modality,
  f: f1.materialForm,
});

const taskResp = '{"code":0,"data":{"id":"mtask_01M6R594240BWSW0A10SHY0TCT","model_id":"seedance-2.5","status":"processing","is_final":false},"message":"success"}';
const f2 = extract(taskResp);
ok('轮询响应抽出任务号 mtask_', f2.taskId === 'mtask_01M6R594240BWSW0A10SHY0TCT', f2.taskId);
ok('抽出任务状态与终态标记', f2.taskStatus === 'processing' && f2.isFinal === false, {
  s: f2.taskStatus,
  f: f2.isFinal,
});

const errResp = '{"code":404,"message":"Media task not found","reason":"MEDIA_TASK_NOT_FOUND"}';
const f3 = extract(errResp);
ok('业务码取自 reason 字段', f3.errorCode === 'MEDIA_TASK_NOT_FOUND', f3.errorCode);
ok('数字 code 记进状态码', f3.httpStatus === 404, f3.httpStatus);

const d = runDiagnosis({ text: errResp });
ok(
  '查不到任务命中 async-task-not-found',
  d.hits.some((h) => h.ruleId === 'async-task-not-found'),
  d.hits.map((h) => h.ruleId),
);
ok('责任层落在客户参数', d.responsibilityLayer === '客户参数', d.responsibilityLayer);

console.log('案例直答：拿真实报错去检索');

const q1 = '{"status":"failed","error":"[VIDEO_TASK_FAILED] Video task failed"}';
const m1 = rankCases(q1, cases, 3);
ok('同一段报错能检索到 err-010', m1[0]?.item.id === 'err-010', m1.map((m) => `${m.item.id}:${m.score}`));
ok('并且分数够高（≥62，可一键采纳）', (m1[0]?.score ?? 0) >= 62, m1[0]?.score);

const q2 = 'HTTP 400 {"error":{"message":"Unsupported value: temperature does not support 0"}}';
const m2 = rankCases(q2, cases, 3);
ok('无关报错不会被硬塞一条高相似案例', (m2[0]?.score ?? 0) < 62, m2.map((m) => `${m.item.id}:${m.score}`));

const vidFail = runDiagnosis({ text: '{"status":"failed","error":"[VIDEO_TASK_FAILED] Video task failed"}' });
ok(
  '视频兜底文案给出「换 Key 交叉验证」这一步',
  (vidFail.nextSteps ?? []).some((s) => s.action.includes('另一个账号')),
  (vidFail.nextSteps ?? []).map((s) => s.action),
);
ok(
  '「换 Key」和「换素材」是两个独立的下一步',
  (vidFail.nextSteps ?? []).some((s) => s.action.includes('素材')) &&
    (vidFail.nextSteps ?? []).some((s) => s.action.includes('另一个账号')),
  (vidFail.nextSteps ?? []).map((s) => s.action),
);

console.log('');
console.log(`${pass}/${pass + fail} 通过`);
if (fail > 0) process.exit(1);
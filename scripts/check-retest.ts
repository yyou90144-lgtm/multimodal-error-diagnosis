/**
 * 复测对比的纯逻辑检查：不联网、不碰浏览器。
 */
import { runDiagnosis } from '../src/lib/diagnose';
import { compareDiagnosis, retestHint, retestText, type RunOutcome } from '../src/lib/retest';
import { draftAge } from '../src/lib/draft';

const SAMPLE = [
  'HTTP/1.1 502 Bad Gateway',
  '{"code":"","message":"Video task failed"}',
  'task_id: mtask_20261110120000_abc',
  'model: doubao-seedance-1-0-lite',
].join('\n');

function main() {
  let pass = 0;
  const checks: Array<[string, boolean]> = [];

  const run: RunOutcome = {
    ok: true,
    status: 502,
    statusText: 'Bad Gateway',
    elapsedMs: 1840,
    contentType: 'application/json',
    requestId: '021761234567890abcdef',
    bodyText: '{"code":"","message":"Video task failed"}',
  };

  const text = retestText(run, { method: 'POST', base: 'https://api.naoshengyun.com/', path: '/v1/video/generations' });
  checks.push(['复测文本带请求行', /POST https:\/\/api\.naoshengyun\.com\/v1\/video\/generations/.test(text)]);
  checks.push(['复测文本带状态行', /HTTP 502 Bad Gateway/.test(text)]);
  checks.push(['复测文本带 request id', /request-id: 021761234567890abcdef/.test(text)]);

  const failed = retestText({ ok: false, error: '连不上网关' }, { method: 'POST', base: 'https://x.test', path: '/v1/x' });
  checks.push(['请求失败也能成文', /没有拿到 HTTP 响应/.test(failed) && /连不上网关/.test(failed)]);

  // 复测前：没有上游痕迹；复测后：拿到了 Request id
  const before = runDiagnosis({ text: SAMPLE });
  const after = runDiagnosis({
    text: `${SAMPLE}\nrequest-id: 021761234567890abcdef`,
    fields: { requestId: '021761234567890abcdef' },
  });
  const cmp = compareDiagnosis(before, after);
  checks.push(['识别出上游痕迹变化', cmp.gotUpstreamTrace]);
  checks.push(['给出「拿到了 Request id」的解释', cmp.facts.some((f) => f.includes('Request id'))]);
  checks.push(['表格里有 Request id 一行', cmp.rows.some((r) => r.label.includes('Request id') && r.changed)]);
  checks.push(['复测后不再提示前置环节', retestHint(cmp, before, after) === null]);

  const same = compareDiagnosis(before, before);
  checks.push(['完全一致时有兜底话术', same.facts.some((f) => f.includes('稳定复现'))]);
  checks.push(['一致时没有上游痕迹跃迁', same.gotUpstreamTrace === false]);
  checks.push(['两次都无痕迹时给出下一步', /审核|探测|转码/.test(retestHint(same, before, before) ?? '')]);

  checks.push(['草稿「刚刚」', draftAge(Date.now() - 20_000) === '刚刚']);
  checks.push(['草稿「分钟前」', draftAge(Date.now() - 5 * 60_000) === '5 分钟前']);
  checks.push(['草稿「小时前」', draftAge(Date.now() - 3 * 3600_000) === '3 小时前']);

  for (const [name, ok] of checks) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (ok) pass += 1;
  }
  console.log(`\n${pass}/${checks.length} 项通过`);
  if (pass !== checks.length) process.exitCode = 1;
}

main();

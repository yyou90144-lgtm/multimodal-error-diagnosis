/**
 * 只配 LLM_API_KEY、不配模型名时，验证自动挑模型这条路是通的。
 * 用 stub fetch 模拟 OpenAI 兼容网关，不消耗真实额度。
 * 另外覆盖两种现实里最常遇到的情况：
 *   - 排第一的视觉模型其实看不了图，回一句自然语言（要能自动换下一个）
 *   - 所有候选都看不了图（要能把模型原话带进错误信息，而不是只说「失败」）
 */
type Call = { url: string; body?: string };

const calls: Call[] = [];
let mode: 'normal' | 'first-refuses' | 'all-refuse' = 'normal';

const MODELS = [
  { id: 'text-embedding-3-small' },
  { id: 'dall-e-3' },
  { id: 'gpt-4o-mini' },
  { id: 'gpt-4o' },
];

function stubFetch() {
  const g = globalThis as unknown as { fetch: unknown };
  g.fetch = async (input: unknown, init?: { body?: string }) => {
    const url = String(input);
    calls.push({ url, body: init?.body });
    if (url.endsWith('/v1/models')) {
      return new Response(JSON.stringify({ data: MODELS }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const body = JSON.parse(init?.body ?? '{}') as { model?: string; messages?: Array<{ content?: unknown }> };
    const isVision = Array.isArray(body.messages?.[0]?.content);
    const model = body.model ?? '';
    const refuses = isVision && (mode === 'all-refuse' || (mode === 'first-refuses' && model === 'gpt-4o'));
    const content = refuses
      ? '抱歉，我无法查看图片，请把错误信息用文字发给我。'
      : isVision
        ? '{"errorMessage":"视频任务失败","model":"doubao-seedance"}' // 视觉抽取
        : '{"title":"入站参数校验失败","positionLayer":"入站校验","responsibilityLayer":"客户参数","cause":"缺字段","customerCause":"参数不对","customerFix":"补上","confidence":"low","next":[],"pending":["原始请求体"]}';
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

async function main() {
  process.env.LLM_BASE_URL = 'https://stub.local';
  process.env.LLM_API_KEY = 'test-key';
  process.env.LLM_MODEL = '';
  process.env.LLM_VISION_MODEL = '';
  stubFetch();

  const llm = await import('../src/lib/llm');

  const v = await llm.llmVerdict('some raw error text');
  const e = await llm.llmExtract({ images: ['data:image/png;base64,AAAA'] });

  const listCalls = calls.filter((c) => c.url.endsWith('/v1/models')).length;
  const chatModels = calls
    .filter((c) => c.url.includes('/v1/chat/completions'))
    .map((c) => JSON.parse(c.body ?? '{}').model as string);

  // 第一个视觉候选看不了图 → 应该自动换 gpt-4o-mini 拿到结果
  mode = 'first-refuses';
  calls.length = 0;
  const e2 = await llm.llmExtract({ images: ['data:image/png;base64,AAAA'] });
  const fallbackModels = calls
    .filter((c) => c.url.includes('/v1/chat/completions'))
    .map((c) => JSON.parse(c.body ?? '{}').model as string);

  // 全都看不了图 → 错误信息里必须有模型的原话
  mode = 'all-refuse';
  calls.length = 0;
  const e3 = await llm.llmExtract({ images: ['data:image/png;base64,AAAA'] });

  mode = 'normal';

  const checks: Array<[string, boolean]> = [
    ['verdict 成功', v.ok && v.verdict?.title === '入站参数校验失败'],
    ['文本走 gpt-4o-mini', v.model === 'gpt-4o-mini'],
    ['抽取成功', e.ok && e.fields?.errorMessage === '视频任务失败'],
    ['视觉走 gpt-4o', e.model === 'gpt-4o'],
    ['模型列表只查一次', listCalls === 1],
    ['embedding/dall-e 没被选中', !chatModels.some((m) => m === 'text-embedding-3-small' || m === 'dall-e-3')],
    ['视觉模型拒图后自动换下一个', e2.ok && e2.model === 'gpt-4o-mini'],
    ['确实按顺序试了两个模型', fallbackModels.join(',') === 'gpt-4o,gpt-4o-mini'],
    ['全失败时报错带模型原话', !e3.ok && /无法查看图片/.test(e3.error ?? '')],
    ['全失败时给出可执行的下一步', /视觉模型|配置/.test(e3.error ?? '')],
  ];

  let pass = 0;
  for (const [name, ok] of checks) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (ok) pass += 1;
  }
  console.log(`\n${pass}/${checks.length} 项通过`);
  if (pass !== checks.length) process.exitCode = 1;
}

main().catch((err) => {
  console.log('ERR', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});

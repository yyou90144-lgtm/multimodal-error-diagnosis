/**
 * 只配 LLM_API_KEY、不配模型名时，验证自动挑模型这条路是通的。
 * 用 stub fetch 模拟 OpenAI 兼容网关，不消耗真实额度。
 */
type Call = { url: string; body?: string };

const calls: Call[] = [];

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
    const content = isVision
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

  const checks: Array<[string, boolean]> = [
    ['verdict 成功', v.ok && v.verdict?.title === '入站参数校验失败'],
    ['文本走 gpt-4o-mini', v.model === 'gpt-4o-mini'],
    ['抽取成功', e.ok && e.fields?.errorMessage === '视频任务失败'],
    ['视觉走 gpt-4o', e.model === 'gpt-4o'],
    ['模型列表只查一次', listCalls === 1],
    ['embedding/dall-e 没被选中', !chatModels.some((m) => m === 'text-embedding-3-small' || m === 'dall-e-3')],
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

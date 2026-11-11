import type { Clue, ExtractedFields, NextStep } from './types';
import { quoteOf } from './normalize';

const GENERIC_MESSAGE =
  /^(error|failed|failure|unknown|unknown error|internal error|bad request|bad gateway|service unavailable|失败|未知错误|系统错误|处理失败|请求失败|生成失败)$/i;

const CLIENT_SIDE_HINT =
  /invalid|unsupported|not supported|not valid|deprecated|required|exceeds|must be|missing|不能为空|不支持|无效|非法|已弃用|超过|必须/i;

/**
 * 结构性线索：这些不是「文案匹配」，而是从字段组合里读出来的事实。
 * 规则库看文案，线索看结构 —— 两者互补，缺一就会把「兜底文案」当成结论。
 */
export function deriveClues(f: ExtractedFields, raw: string): Clue[] {
  const clues: Clue[] = [];
  const text = raw ?? '';
  const msg = (f.errorMessage ?? '').trim();
  const code = (f.errorCode ?? '').trim();
  const hasUpstreamId = Boolean(f.requestId);
  const hasTask = Boolean(f.taskId);
  const isAsync = f.form === 'async-task' || f.modality === 'video-generation' || f.modality === 'image-generation';
  const generic = GENERIC_MESSAGE.test(msg) || /task failed/i.test(msg);

  // ① 无上游痕迹 —— 这条是整个排查里最容易犯错的判断
  if (!code && !hasUpstreamId && (hasTask || isAsync)) {
    clues.push({
      id: 'clue-no-upstream-trace',
      weight: hasTask ? 104 : 96,
      title: '失败点很可能在平台前置环节（无上游痕迹）',
      customerTitle: '任务在生成开始前就失败了（具体环节待确认）',
      evidence: {
        kind: '推断',
        text: `错误体 code 为空、没有上游 Request id${hasTask ? `、但有任务 ID ${f.taskId}` : ''}：这更像某一层用默认构造生成的兜底错误，而不是上游模型的结构化拒绝。`,
      },
      cause:
        '上游的结构化拒绝通常会带 code / type / Request id。空 code + 无上游 id 说明这个错误很可能是平台自己构造的，失败发生在「本地前置」：素材下载、探测、解码、缩放、抽帧、转码、审核、能力开关或某个代码兜底分支。这类失败**不产生上游请求**，所以查不到上游记录是正常的。',
      customerCause: '这次任务在提交到生成环节之前就失败了，具体环节还需要平台侧进一步确认。',
      customerFix: '先原样重试一次确认是否稳定；把任务 ID 和完整报错发给平台，由平台查这个任务终止在哪个环节。',
      positionHint: '素材前置处理',
      responsibilityHint: '待确认',
      excluded: ['模型拒绝生成（没有上游请求不代表模型拒绝，也不代表内容违规）'],
      next: [
        {
          action: '查这个任务/请求有没有产生上游任务 ID 或上游 Request id',
          ifSuccess: '有 → 失败发生在上游执行，拉上游原始错误码',
          ifFail: '没有 → 失败在平台前置或提交前，按 下载→探测→审核→转码→能力开关 逐项排查',
        },
        {
          action: '换一个完全不同的素材（不同文件、不同来源）重跑同一组参数',
          ifSuccess: '成功 → 指向「这个素材进不来」，回到素材链路',
          ifFail: '仍失败 → 指向参数或账号能力配置，与素材无关',
        },
      ],
      pending: ['该任务是否有上游 task id', '本地审核日志是否命中', '素材探测/转码是否报错'],
    });
  }

  // ② 有上游 id —— 作为排除项，不抢主结论
  if (hasUpstreamId) {
    clues.push({
      id: 'clue-has-upstream-trace',
      weight: 20,
      evidence: { kind: '字段', text: `存在上游 Request id：${f.requestId}，说明请求已经到达上游并拿到了响应。` },
      excluded: ['请求没到上游（已经拿到上游 Request id）', '入站校验阶段被拦截'],
    });
  }

  // ③ 4xx 被包装成 5xx —— 「拆包装」这一步
  if ((f.httpStatus ?? 0) >= 500 && CLIENT_SIDE_HINT.test(msg)) {
    clues.push({
      id: 'clue-wrapped-4xx',
      weight: 62,
      title: '状态码是 5xx，真实原因是参数/校验错误（4xx 被包装）',
      evidence: {
        kind: '推断',
        text: `状态码 ${f.httpStatus}，但错误文案是参数级错误：「${quoteOf(msg, 120)}」。数字和文案指向两个不同层次。`,
      },
      cause:
        '平台把上游的 4xx（或其他校验失败）统一改写成了 5xx 返回给客户。这时按 5xx 去查链路、重试、扩容都是错的——真实原因就写在文案里。**状态码不能作为唯一证据。**',
      customerCause: '服务端返回了 5xx，但真实原因是一次参数校验失败。',
      customerFix: '直接按报错文案改参数，不要按 5xx 反复重试。',
      positionHint: '回传与组装',
      responsibilityHint: '平台文案',
      excluded: ['上游 5xx 故障（真实原因是参数/校验）'],
      next: [
        {
          action: '按文案改完参数后重发同一请求',
          ifSuccess: '成功 → 确认是包装，需修平台的错误码映射',
          ifFail: '仍失败 → 说明除了文案里的问题还有第二个错误，继续拆',
        },
      ],
      pending: ['平台错误码映射规则是否把 4xx 统一改成了 5xx'],
    });
  }

  // ④ 上游返回非合法 JSON 被包成 502
  if ((f.httpStatus ?? 0) === 502 && /invalid json|unexpected token|json parse|not valid json|非合法|解析失败/i.test(msg)) {
    clues.push({
      id: 'clue-upstream-bad-json',
      weight: 94,
      title: '上游返回了非合法 JSON，被平台包成 502',
      evidence: { kind: '推断', text: `502 的 body 里出现 JSON 解析错误：「${quoteOf(msg, 120)}」。` },
      cause:
        '平台拿到上游响应后解析失败，于是用 502 兜底。真正的问题是上游返回体不合法（截断、HTML 错误页、SSE 混入、网关插入的页面）。这类 502 与「上游挂了」不是一回事。',
      customerCause: '上游返回了无法解析的内容，平台判定为网关错误。',
      customerFix: '原样重试；如果稳定复现，把 request id 发给平台，由平台看上游原始返回体。',
      positionHint: '回传与组装',
      responsibilityHint: '平台文案',
      excluded: ['上游服务不可用（这是解析失败，不是连不上）'],
      pending: ['上游原始响应体的前 200 字节'],
    });
  }

  // ⑤ 受理后失败
  if (f.httpStatus === 202) {
    clues.push({
      id: 'clue-202-accepted',
      weight: 24,
      evidence: { kind: '字段', text: '状态码 202：入站校验与提交已通过，失败发生在受理之后（异步执行/轮询/回传）。' },
      excluded: ['入站参数校验失败（202 说明校验已通过）'],
      pending: ['失败发生在执行、轮询还是回传'],
    });
  }

  // ⑥ 很快失败
  if (typeof f.elapsedMs === 'number' && f.elapsedMs < 3000 && isAsync) {
    clues.push({
      id: 'clue-fast-fail',
      weight: 72,
      title: `任务 ${(f.elapsedMs / 1000).toFixed(1)} 秒内就失败，来不及走完生成`,
      evidence: {
        kind: '推断',
        text: `从提交到失败只用了 ${f.elapsedMs}ms。视频/图片生成的首包通常也要数秒，这么快失败更像前置校验或提交失败，而不是模型生成失败。`,
      },
      positionHint: '上游提交',
      responsibilityHint: '待确认',
      pending: ['该耗时是「提交→失败」还是「提交→回传」'],
    });
  }

  // ⑦ 部分成功
  if (/部分成功|partial success|其中.{0,8}(?:张|条|个).{0,8}(?:失败|没)|有一张|有一张图|有的成功/i.test(text)) {
    clues.push({
      id: 'clue-partial-success',
      weight: 80,
      title: '部分成功：同一请求内部分素材/条目失败',
      evidence: { kind: '原文', text: quoteOf(text, 200) },
      cause:
        '部分成功说明鉴权、额度、路由都正常，问题落在单个素材或单个条目上（某张图审核命中、某个文件解析失败、某条超出上限）。这类问题不能按「整体故障」处理，要逐条拆开看。',
      customerCause: '这次请求里有部分内容没有处理成功。',
      customerFix: '把失败的那一张/那一条单独发一次，确认它是否能独立成功；能成功说明是批量提交时的资源竞争或超时。',
      positionHint: '素材前置处理',
      responsibilityHint: '客户素材',
      pending: ['失败的具体是哪一张/哪一条'],
    });
  }

  // ⑧ 共用同一素材
  if (/同一(?:个)?(?:素材|文件|视频|图片)|共用.{0,6}(?:素材|文件|视频)/i.test(text)) {
    clues.push({
      id: 'clue-shared-material',
      weight: 26,
      evidence: { kind: '原文', text: '多个失败案例共用同一素材：样本不独立，失败率会被重复计算，也可能把「这个文件进不来」误判成「能力不可用」。' },
      pending: ['换一个素材后是否仍然失败（共用素材时这个对照必须做）'],
    });
  }

  // ⑨ 只有状态码
  if (!msg && !code) {
    clues.push({
      id: 'clue-status-only',
      weight: 58,
      title: '只有状态码，没有可用的错误信息',
      evidence: { kind: '推断', text: `只拿到状态码 ${f.httpStatus ?? '（缺）'}，没有 message / code / 上游 id，任何定性都是猜的。` },
      cause: '证据不足以定位：必须补原始响应体（body 原文）与 request id，否则只能给出「待确认」。',
      customerCause: '目前收到的报错信息不完整。',
      customerFix: '把完整的响应体（包括状态码、body 原文）和请求时间发给平台。',
      positionHint: '回传与组装',
      responsibilityHint: '待确认',
      pending: ['完整响应体原文', 'request id / 任务 id', '请求发生时间'],
    });
  }

  // ⑩ 请求体未记录
  if (f.bodyRecorded === false) {
    clues.push({
      id: 'clue-no-body',
      weight: 22,
      evidence: { kind: '字段', text: '请求体未记录：无法判断是客户端发错还是平台转译错，也无法复现。' },
      pending: ['原始请求体（脱敏）'],
    });
  }

  return clues;
}

export function clueNext(clues: Clue[]): NextStep[] {
  return clues.flatMap((c) => c.next ?? []);
}

import type {
  Clue,
  Determinism,
  Diagnosis,
  Evidence,
  ExtractedFields,
  NextStep,
  RuleDef,
  RuleHit,
} from './types';
import rulesJson from './rules.json';
import { quoteOf } from './normalize';
import { checkRedline } from './redline';

export type Composed = Pick<
  Diagnosis,
  | 'title'
  | 'positionLayer'
  | 'responsibilityLayer'
  | 'confidence'
  | 'cause'
  | 'evidence'
  | 'excluded'
  | 'nextSteps'
  | 'pending'
  | 'scopeHint'
  | 'customerScript'
  | 'internalNote'
  | 'redline'
  | 'hits'
>;

interface Cand {
  id: string;
  kind: 'rule' | 'clue' | 'fallback';
  score: number;
  title: string;
  customerTitle?: string;
  determinism: Determinism;
  positionLayer: string;
  responsibilityLayer: string;
  cause: string;
  customerCause: string;
  customerFix: string;
  internalAction?: string;
  excluded: string[];
  next: NextStep[];
  pending: string[];
  evidence?: Evidence;
}

const CLUE_DETERMINISM: Record<string, Determinism> = {
  'clue-wrapped-4xx': 'medium',
  'clue-upstream-bad-json': 'medium',
  'clue-partial-success': 'medium',
  'clue-no-upstream-trace': 'pending',
  'clue-fast-fail': 'pending',
  'clue-status-only': 'pending',
};

export function compose({ raw, fields, hits, clues }: { raw: string; fields: ExtractedFields; hits: RuleHit[]; clues: Clue[] }): Composed {
  const candidates: Cand[] = [
    ...hits.map<Cand>((h) => ({
      id: h.ruleId,
      kind: 'rule',
      score: h.score,
      title: h.title,
      determinism: h.determinism,
      positionLayer: h.positionLayer,
      responsibilityLayer: h.responsibilityLayer,
      cause: h.cause,
      customerCause: h.customerCause,
      customerFix: h.customerFix,
      internalAction: h.internalAction,
      excluded: [],
      next: [],
      pending: [],
      evidence: { kind: '原文', text: h.quote },
    })),
    ...clues
      .filter((c) => c.weight > 30)
      .map<Cand>((c) => ({
        id: c.id,
        kind: 'clue',
        score: c.weight,
        title: c.title ?? '结构性线索',
        customerTitle: c.customerTitle,
        determinism: CLUE_DETERMINISM[c.id] ?? 'pending',
        positionLayer: c.positionHint ?? '待定位',
        responsibilityLayer: c.responsibilityHint ?? '待确认',
        cause: c.cause ?? c.evidence.text,
        customerCause: c.customerCause ?? '',
        customerFix: c.customerFix ?? '',
        internalAction: undefined,
        excluded: c.excluded ?? [],
        next: c.next ?? [],
        pending: c.pending ?? [],
        evidence: c.evidence,
      })),
  ];

  const ruleDefs = RULE_META;
  for (const c of candidates) {
    if (c.kind !== 'rule') continue;
    const def = ruleDefs[c.id];
    if (def) {
      c.excluded = def.excluded ?? [];
      c.next = def.next ?? [];
      c.pending = def.pending ?? [];
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  let primary = candidates[0];
  if (!primary || primary.score < 40) {
    primary = {
      id: 'fallback',
      kind: 'fallback',
      score: 0,
      title: '证据不足，暂时无法定位',
      determinism: 'pending',
      positionLayer: '待定位',
      responsibilityLayer: '待确认',
      cause:
        '没有命中任何已知错误模式，而且现有证据不足以支撑任何一层定性。这时候正确的输出不是「大概是上游问题」，而是明确列出缺什么证据。',
      customerCause: '目前收到的报错信息不足以判断原因。',
      customerFix: '把完整报错（状态码 + body 原文）、请求发生时间、请求体（脱敏）发过来。',
      excluded: [],
      next: [],
      pending: [],
    };
  }

  const supporting = candidates.filter((c) => c !== primary && c.score >= 50).slice(0, 2);
  const used = [primary, ...supporting];

  const confidence: Determinism =
    primary.kind === 'fallback' ? 'pending' : primary.determinism === 'weak' ? 'pending' : primary.determinism;

  const title =
    confidence === 'strong' ? primary.title : /待确认|待定|很可能/.test(primary.title) ? primary.title : `${primary.title}（待确认）`;

  const evidence = buildEvidence(raw, fields, used);
  const excluded = buildExcluded(fields, used, raw);
  const nextSteps = buildNext(fields, used);
  const pending = buildPending(fields, used);

  const scopeHint = buildScopeHint(fields);
  const customerTitle = primary.customerTitle ?? primary.title;
  const customerCause = primary.customerCause || primary.cause;
  const customerFix = primary.customerFix || '把完整报错（状态码 + body 原文）和请求时间发给平台。';
  /**
   * 客户版必须把「我读到了你的原文」显式写出来：
   * 一是避免客服话术变成通用模板，二是客户能自己核对我们是不是看错了。
   */
  const quote = (fields.errorMessage ?? '').trim() || quoteOf(raw, 120);
  const causeLine = quote ? `${customerCause}（原文：${quote.slice(0, 120)}）` : customerCause;

  const draftScript = [
    `【结论】${customerTitle}`,
    `【原因】${causeLine}`,
    `【怎么处理】${customerFix}`,
    confidence === 'strong'
      ? ''
      : `【说明】这条结论还需要进一步确认${pending.length ? `（还缺 ${pending.length} 项关键记录）` : ''}，上面的处理方式可以先做，不会影响后续排查。`,
  ]
    .filter(Boolean)
    .join('\n');

  const redline = checkRedline(draftScript, confidence);
  const internalNote = buildInternalNote({ fields, used, primary, title, confidence, evidence, excluded, nextSteps, pending, raw });

  return {
    title,
    positionLayer: primary.positionLayer,
    responsibilityLayer: primary.responsibilityLayer,
    confidence,
    cause: primary.cause,
    evidence,
    excluded,
    nextSteps,
    pending,
    scopeHint,
    customerScript: redline.customerScript,
    internalNote,
    redline,
    hits,
  };
}

/** 规则里除匹配条件外的补充字段（excluded/next/pending）需要从原始定义取 */
const RULE_META: Record<string, RuleDef> = Object.fromEntries(
  ((rulesJson as any).rules as RuleDef[]).map((r) => [r.id, r]),
);

function buildEvidence(raw: string, f: ExtractedFields, used: Cand[]): Evidence[] {
  const out: Evidence[] = [];
  const seen = new Set<string>();
  const push = (e: Evidence) => {
    const key = `${e.kind}:${e.text}`;
    if (!e.text || seen.has(key)) return;
    seen.add(key);
    out.push(e);
  };

  push({ kind: '原文', text: quoteOf(raw, 320) });

  const fieldLines: string[] = [];
  if (f.httpStatus !== undefined) fieldLines.push(`HTTP ${f.httpStatus}`);
  if (f.errorCode !== undefined) fieldLines.push(`code=${f.errorCode === '' ? '（空字符串）' : f.errorCode}`);
  if (f.errorType) fieldLines.push(`type=${f.errorType}`);
  if (f.model) fieldLines.push(`model=${f.model}`);
  if (f.endpoint) fieldLines.push(`endpoint=${f.endpoint}`);
  if (f.taskId) fieldLines.push(`task_id=${f.taskId}`);
  if (f.upstreamTaskId) fieldLines.push(`upstream_task_id=${f.upstreamTaskId}`);
  if (f.requestId) fieldLines.push(`request_id=${f.requestId}`);
  if (f.user) fieldLines.push(`user=${f.user}`);
  if (f.elapsedMs !== undefined) fieldLines.push(`耗时=${(f.elapsedMs / 1000).toFixed(2)}s`);
  if (f.materialForm && f.materialForm !== 'unknown') fieldLines.push(`素材形态=${f.materialForm}`);
  if (f.modality && f.modality !== 'unknown') fieldLines.push(`模态=${f.modality}`);
  if (fieldLines.length) push({ kind: '字段', text: fieldLines.join('；') });

  if (f.notes?.length) push({ kind: '推断', text: f.notes.join('；') });

  for (const c of used) {
    if (c.evidence && c.evidence.kind !== '原文') push(c.evidence);
  }

  return out.slice(0, 8);
}

/**
 * 去重：不同规则/线索经常给出「说法不同、其实是同一件事」的条目
 * （例：「模型拒绝生成（…无上游请求…）」和「模型拒绝生成（…拿到 task id 之前…）」，
 * 「查这个任务有没有上游 task id」和「查该任务是否产生上游 task id」）。
 * 这里按语义签名合并，保留信息更全的那条，避免内部记录里同一件事出现两遍。
 */
const SIG_STRIP = /[\s，。；：、,.;:!?！？（）()「」【】"'“”‘’\-—_/\\]+/g;

function sigText(s: string): string {
  return s.replace(SIG_STRIP, '').toLowerCase();
}

function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

function sameSubject(a: string, b: string): boolean {
  const sa = sigText(a);
  const sb = sigText(b);
  if (!sa || !sb) return false;
  if (sa === sb || sa.includes(sb) || sb.includes(sa)) return true;
  const A = bigrams(sa);
  const B = bigrams(sb);
  if (!A.size || !B.size) return false;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / Math.min(A.size, B.size) >= 0.5;
}

function pushUnique(out: string[], s: string, subjectOf: (v: string) => string = (v) => v): void {
  if (!s) return;
  const key = subjectOf(s);
  const i = out.findIndex((x) => sameSubject(subjectOf(x), key));
  if (i === -1) {
    out.push(s);
    return;
  }
  if (s.length > out[i].length) out[i] = s;
}

/** 已排除项：括号/冒号前是「排除了什么」，括号里是「凭什么排除」——按前者合并 */
function excludedKey(s: string): string {
  return s.split(/[（(：:]/)[0];
}

/** 待确认项：同一类证据只列一次（不同规则会各自带一份） */
function pendingKey(s: string): string {
  const n = sigText(s);
  if (/上游|upstream/.test(n) && /(taskid|requestid|任务id|请求id)/.test(n)) return 'upstream-trace';
  if (/审核/.test(n) && /(日志|命中|记录)/.test(n)) return 'moderation-log';
  if (/(探测|转码|解码|下载)/.test(n)) return 'probe-transcode';
  return n;
}

/** 下一步：同一个动作说法不同也要合并，否则三项实验里两项是同一件事 */
function nextKey(s: string): string {
  const n = sigText(s);
  if (/上游|upstream/.test(n) && /(taskid|requestid|任务id|请求id)/.test(n)) return 'upstream-trace';
  // 「换 Key 复跑」里也带「素材」二字，不能被当成「换素材」
  if (/素材/.test(n) && /(换|另一|不同)/.test(n) && !/key|密钥|账号|apikey/.test(n)) return 'swap-material';
  if (/最小请求/.test(n)) return 'minimal-request';
  if (/分母|同期|同一时间段/.test(n)) return 'denominator';
  return n;
}

function buildExcluded(f: ExtractedFields, used: Cand[], raw: string): string[] {
  const out: string[] = [];
  const add = (s: string) => pushUnique(out, s, excludedKey);

  for (const c of used) for (const e of c.excluded) add(e);

  if (f.requestId) add('请求没到上游（已拿到上游 Request id）');
  if (f.errorCode && f.errorCode.trim()) add('纯兜底文案（错误体带结构化 code）');
  if (f.httpStatus !== undefined && f.httpStatus < 500) add('上游 5xx 故障（状态码是 4xx）');
  if (f.httpStatus === 401) add('额度不足（401 是鉴权失败，不是欠费）');
  if (f.httpStatus === 413) add('历史对话过长（自己先确认过请求里没有大体积内联素材再说）');
  if (f.httpStatus === 202) add('入站参数校验失败（202 表示已受理）');
  if (/没有网关|不经过平台|直连上游/.test(raw)) add('平台链路问题（客户是直连，不经过平台）');

  return out.slice(0, 6);
}

function buildNext(f: ExtractedFields, used: Cand[]): NextStep[] {
  const out: NextStep[] = [];
  const add = (n: NextStep) => {
    if (!n?.action) return;
    const key = nextKey(n.action);
    if (out.some((x) => sameSubject(nextKey(x.action), key))) return;
    out.push(n);
  };

  for (const c of used) for (const n of c.next) add(n);

  const isMedia = f.modality === 'video-generation' || f.modality === 'image-generation' || f.modality === 'image-understanding';

  if (!f.requestId) {
    add({
      action: '先把「这一跳有没有上游 Request id / 上游 task id」确认掉',
      ifSuccess: '有 → 失败在上游执行，直接拉上游原始错误码',
      ifFail: '没有 → 失败在平台前置或提交前，按 下载→探测→审核→转码→能力开关 逐项查',
    });
  }

  if (isMedia) {
    add({
      action: '换一个完全不同的素材（不同文件、不同来源）重跑同一组参数',
      ifSuccess: '成功 → 是「这个素材进不来」，回到素材链路',
      ifFail: '仍失败 → 是参数或账号能力问题，与素材无关',
    });
  } else if (out.length < 2) {
    add({
      action: '用最小请求体（只留 model + 一条 user 消息）复现',
      ifSuccess: '成功 → 逐字段加回，二分定位触发字段',
      ifFail: '最小请求也失败 → 不是业务参数问题，查鉴权、路由与链路',
    });
  }

  return out.slice(0, 3);
}

function buildPending(f: ExtractedFields, used: Cand[]): string[] {
  const out: string[] = [];
  const add = (s: string) => pushUnique(out, s, pendingKey);

  for (const c of used) for (const p of c.pending) add(p);

  if (!f.requestId) add('这一跳的上游 Request id（用来判断请求是否到达上游）');
  if (f.bodyRecorded === false) add('原始请求体（脱敏）');
  if (!f.model) add('报错里没有模型名，无法判断是能力差异还是通用故障');
  if (f.modality === 'video-generation' && !f.upstreamTaskId) add('上游 task id（判断任务是提交失败还是生成失败）');
  if (!f.createdAt) add('请求发生时间（做分母统计必须）');

  return out.slice(0, 5);
}

function buildScopeHint(f: ExtractedFields): string {
  const when = f.createdAt ? `${f.createdAt} 前后 30 分钟` : '报错时间前后 30 分钟';
  const model = f.model ?? '报错里的模型名';
  const user = f.user ? ` + 客户 ${f.user}` : '';

  return [
    `先在后台按「${when} + 模型 ${model}${user}」搜同原文，同时拿三组分母：`,
    '① 该时段该模型 总请求数 / 失败数 / 失败率；',
    '② 失败是否集中在单一客户、单一路径、单一账号；',
    '③ 同时段其他模型、其他客户是否也在失败。',
    '判读：只有该客户成批 → 参数或素材；只有该模型成批 → 该模型账号或能力；全站同时段成批 → 链路或上游；单发偶发 → 先按单请求重试，不要上升成平台故障。',
    '注意：只报分子不报分母，会把偶发说成大面积；共用同一素材的多个案例不能算独立样本。',
  ].join('\n');
}

function buildInternalNote(a: {
  fields: ExtractedFields;
  used: Cand[];
  primary: Cand;
  title: string;
  confidence: Determinism;
  evidence: Evidence[];
  excluded: string[];
  nextSteps: NextStep[];
  pending: string[];
  raw: string;
}): string {
  const { fields: f, used, primary, title, confidence, evidence, excluded, nextSteps, pending, raw } = a;
  const lines: string[] = [];

  lines.push('## 内部记录');
  lines.push('');
  lines.push(`**定性**：位置层 \`${primary.positionLayer}\` ｜ 责任层 \`${primary.responsibilityLayer}\` ｜ 置信度 \`${confidence}\` ｜ 模态 \`${f.modality ?? 'unknown'}\``);
  lines.push(`**口径**：${title}`);
  lines.push(`**一句话原因**：${primary.cause}`);
  lines.push('');

  lines.push('### 证据');
  for (const e of evidence) lines.push(`- [${e.kind}] ${e.text}`);
  lines.push('');

  lines.push('### 命中项');
  for (const c of used) {
    lines.push(`- \`${c.id}\`（${c.kind === 'clue' ? '结构线索' : c.kind === 'rule' ? '规则' : '兜底'}，权重 ${c.score}）：${c.title}`);
    if (c.internalAction) lines.push(`  - 处理动作：${c.internalAction}`);
  }
  lines.push('');

  if (excluded.length) {
    lines.push('### 已排除');
    for (const e of excluded) lines.push(`- ${e}`);
    lines.push('');
  }

  if (nextSteps.length) {
    lines.push('### 下一步对照实验');
    // 规则里的文案有时自带「成功 → / 失败 →」前缀，渲染时去掉，避免出现「成功 → 成功 →」
    const strip = (s: string) => String(s ?? '').replace(/^(成功|失败|仍失败|有|没有)\s*→\s*/, '').trim();
    nextSteps.forEach((n, i) => {
      lines.push(`${i + 1}. **${n.action}**`);
      lines.push(`   - 成功 → ${strip(n.ifSuccess)}`);
      lines.push(`   - 失败 → ${strip(n.ifFail)}`);
    });
    lines.push('');
  }

  if (pending.length) {
    lines.push('### 待确认');
    for (const p of pending) lines.push(`- ${p}`);
    lines.push('');
  }

  lines.push('### 原始输入');
  lines.push('```');
  lines.push(quoteOf(raw, 1200));
  lines.push('```');

  return lines.join('\n');
}

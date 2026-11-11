/**
 * 复测：拿诊断卡里的请求再打一次，然后把「新的响应」送回诊断，
 * 把两次结论摆在一起看——这才是判断「问题还在不在、是不是偶发」的依据。
 */
import { CONFIDENCE_LABEL } from './store';
import type { Diagnosis } from './types';

export interface RunOutcome {
  ok: boolean;
  status?: number;
  statusText?: string;
  elapsedMs?: number;
  contentType?: string;
  requestId?: string;
  bodyText?: string;
  truncated?: boolean;
  error?: string;
}

export interface RetestRequest {
  method: string;
  base: string;
  path: string;
}

export interface CompareRow {
  label: string;
  before: string;
  after: string;
  changed: boolean;
}

export interface RetestCompare {
  rows: CompareRow[];
  facts: string[];
  /** 复测后是否拿到了上游痕迹（这是最关键的证据跃迁） */
  gotUpstreamTrace: boolean;
}

const dash = (v: unknown) => (v === undefined || v === null || v === '' ? '—' : String(v));

/** 把一次复测拼成诊断引擎能读懂的文本：请求行 + 状态行 + 头 + 响应体。 */
export function retestText(run: RunOutcome, req: RetestRequest): string {
  const base = req.base.replace(/\/+$/, '');
  const path = req.path.startsWith('/') ? req.path : `/${req.path}`;
  const lines = [`复测请求：${req.method || 'POST'} ${base}${path}`];

  if (run.ok && typeof run.status === 'number') {
    lines.push(`HTTP ${run.status}${run.statusText ? ` ${run.statusText}` : ''}`);
    if (run.contentType) lines.push(`content-type: ${run.contentType}`);
    if (run.requestId) lines.push(`request-id: ${run.requestId}`);
    lines.push('');
    lines.push(run.bodyText ?? '');
  } else {
    lines.push('没有拿到 HTTP 响应');
    if (run.error) lines.push(run.error);
  }
  return lines.join('\n');
}

function sameText(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function compareDiagnosis(before: Diagnosis, after: Diagnosis): RetestCompare {
  const a = before.extracted;
  const b = after.extracted;

  const rows: CompareRow[] = [
    {
      label: '状态码',
      before: dash(a.httpStatus),
      after: dash(b.httpStatus),
      changed: String(dash(a.httpStatus)) !== String(dash(b.httpStatus)),
    },
    {
      label: '错误码',
      before: a.errorCode ? `「${a.errorCode}」` : '（空/无）',
      after: b.errorCode ? `「${b.errorCode}」` : '（空/无）',
      changed: (a.errorCode ?? '') !== (b.errorCode ?? ''),
    },
    {
      label: '上游 Request id',
      before: a.requestId ? a.requestId : '没有',
      after: b.requestId ? b.requestId : '没有',
      changed: Boolean(a.requestId) !== Boolean(b.requestId),
    },
    {
      label: '位置层',
      before: before.positionLayer,
      after: after.positionLayer,
      changed: before.positionLayer !== after.positionLayer,
    },
    {
      label: '责任层',
      before: before.responsibilityLayer,
      after: after.responsibilityLayer,
      changed: before.responsibilityLayer !== after.responsibilityLayer,
    },
    {
      label: '置信度',
      before: CONFIDENCE_LABEL[before.confidence] ?? before.confidence,
      after: CONFIDENCE_LABEL[after.confidence] ?? after.confidence,
      changed: before.confidence !== after.confidence,
    },
  ];

  const facts: string[] = [];
  const gotUpstreamTrace = !a.requestId && Boolean(b.requestId);
  const lostUpstreamTrace = Boolean(a.requestId) && !b.requestId;

  if (gotUpstreamTrace) {
    facts.push('这次拿到了上游 Request id：请求确实到了上游，「根本没出平台」这条嫌疑可以排除了。');
  }
  if (lostUpstreamTrace) {
    facts.push('这次没有 Request id 了：请求可能在中途就被拦下，原来的上游结论要重新考虑。');
  }

  if (a.httpStatus !== b.httpStatus && b.httpStatus !== undefined) {
    facts.push(`状态码从 ${dash(a.httpStatus)} 变成 ${dash(b.httpStatus)}。`);
  }
  if ((a.errorCode ?? '') !== (b.errorCode ?? '') && b.errorCode) {
    facts.push(`错误码变成了「${b.errorCode}」${a.errorCode ? `（原来「${a.errorCode}」）` : '（原来没有错误码）'}。`);
  }
  if (!sameText(before.positionLayer, after.positionLayer)) {
    facts.push(`定性从「${before.positionLayer}」变成「${after.positionLayer}」。`);
  }
  if (!sameText(before.responsibilityLayer, after.responsibilityLayer)) {
    facts.push(`责任方从「${before.responsibilityLayer}」变成「${after.responsibilityLayer}」。`);
  }
  if (after.confidence === 'strong' && before.confidence !== 'strong') {
    facts.push('这次证据够硬（置信度高），可以直接下结论，不用再标「待确认」。');
  }
  if (!facts.length) {
    facts.push('复测结果和原来一致：问题稳定复现，不是偶发，也不是某一次请求的偶然参数问题。');
  }

  return { rows, facts: facts.slice(0, 4), gotUpstreamTrace };
}

/** 复测后仍然没有上游痕迹时，给一句人话解释（这是平台前置环节的典型特征） */
export function retestHint(cmp: RetestCompare, before: Diagnosis, after: Diagnosis): string | null {
  if (cmp.gotUpstreamTrace) return null;
  if (after.extracted.requestId) return null;
  if (!before.extracted.requestId) {
    return '两次都没有上游 Request id：失败发生在请求被提交给上游之前（或回传把痕迹丢了）。排查顺序：本地审核 → 素材探测/转码 → 能力开关 → 上游提交。';
  }
  return null;
}

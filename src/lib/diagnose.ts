import { extract } from './extract';
import { deriveClues } from './clues';
import { compose } from './compose';
import { matchRules, RULES_VERSION } from './match';
import { checkRedline } from './redline';
import type { LLMResult } from './llm';
import type { DiagnoseInput, Diagnosis } from './types';

/**
 * 纯规则诊断：不调大模型，输入相同则输出相同。
 * 大模型只在「规则完全没命中」时兜底，且必须标记为待确认。
 */
export function runDiagnosis(input: DiagnoseInput): Diagnosis {
  const raw = input.text ?? '';
  const extracted = extract(raw);

  if (input.fields) {
    for (const [k, v] of Object.entries(input.fields)) {
      if (v === undefined || v === null || v === '') continue;
      (extracted as Record<string, unknown>)[k] = v;
    }
  }

  const modality = extracted.modality ?? 'unknown';
  const hits = matchRules(raw, modality);
  const clues = deriveClues(extracted, raw);
  const composed = compose({ raw, fields: extracted, hits, clues });

  return {
    version: RULES_VERSION,
    createdAt: new Date().toISOString(),
    modality,
    form: extracted.form ?? 'unknown',
    material: extracted.materialForm ?? 'unknown',
    ...composed,
    extracted,
    llm: { used: false },
    rawInput: raw,
  };
}

/** 规则与结构线索都没给出可用结论时，才需要大模型兜底 */
export function needsLLM(d: Diagnosis): boolean {
  const best = d.hits[0]?.score ?? 0;
  return d.confidence !== 'strong' && best < 60;
}

export function isUnresolved(d: Diagnosis): boolean {
  return d.positionLayer === '待定位' || d.title.includes('证据不足');
}

/**
 * 把大模型兜底结论并入诊断。
 * 只允许在「规则完全没结论」时使用；并入后置信度永远是 pending，
 * 并且证据里必须标明这是模型建议、需要人工确认。
 */
export function applyLLMFallback(d: Diagnosis, r: LLMResult): Diagnosis {
  if (!r.ok || !r.verdict) {
    return { ...d, llm: { used: false, model: r.model, error: r.error } };
  }
  if (!isUnresolved(d)) {
    return { ...d, llm: { used: false, model: r.model, note: '规则已给出结论，未采用模型兜底' } };
  }

  const v = r.verdict;
  const title = `${v.title}（模型建议，待确认）`;
  const draft = [
    `【结论】${v.customerCause ? v.title : '目前无法确定具体原因'}`,
    `【原因】${v.customerCause || '还需要更多信息才能判断。'}`,
    `【怎么处理】${v.customerFix || '把完整报错（状态码 + body 原文）和请求时间发给平台。'}`,
    `【说明】这条结论由模型根据现有信息推测，尚未经过人工确认。`,
  ].join('\n');

  const redline = checkRedline(draft, 'pending');

  return {
    ...d,
    title,
    positionLayer: v.positionLayer,
    responsibilityLayer: v.responsibilityLayer,
    confidence: 'pending',
    cause: v.cause,
    evidence: [
      ...d.evidence,
      { kind: '推断' as const, text: `以下定位由模型兜底生成，需人工确认：${v.cause}` },
    ].slice(0, 9),
    nextSteps: v.next?.length ? v.next : d.nextSteps,
    pending: [...new Set([...(v.pending ?? []), ...d.pending])].slice(0, 5),
    customerScript: redline.customerScript,
    redline,
    llm: { used: true, model: r.model },
  };
}

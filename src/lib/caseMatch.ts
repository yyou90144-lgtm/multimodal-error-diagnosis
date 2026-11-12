import { extract } from './extract';
import { normalize } from './normalize';
import type { SavedCase } from './store';

/**
 * 案例检索：给定一段新的报错，找出库里最像的旧案例。
 *
 * 这里刻意不用大模型——一线同事最常问的「这个是不是上次那个问题」必须
 * 稳定、即时、免费。用的是「结构化字段 + 文本重合度」的加权打分：
 * 同一个错误码 + 同一句报错，比「读起来语义相近」更可信。
 */
export interface CaseMatch {
  item: SavedCase;
  score: number;
  reasons: string[];
  strong: boolean;
}

const CJK = /[\u4e00-\u9fa5]/;
const TOKEN = /[\u4e00-\u9fa5]+|[a-z0-9][a-z0-9_.\-]*/g;

function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  const text = s.toLowerCase();
  for (const m of text.matchAll(TOKEN)) {
    const t = m[0];
    if (CJK.test(t)) {
      if (t.length === 1) out.add(t);
      for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
    } else if (t.length >= 3) {
      out.add(t);
    }
  }
  return out;
}

function overlap(a: Set<string>, b: Set<string>): { jaccard: number; containment: number } {
  if (!a.size || !b.size) return { jaccard: 0, containment: 0 };
  let inter = 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const x of small) if (big.has(x)) inter++;
  const union = a.size + b.size - inter;
  return { jaccard: inter / union, containment: inter / small.size };
}

/** 案例用于比对的文本：原始报错最重要，其次是人写的说明 */
function caseText(c: SavedCase): string {
  return [c.rawInput, c.note, c.title].filter(Boolean).join('\n');
}

function modelFamily(model?: string): string {
  if (!model) return '';
  return model.toLowerCase().split(/[-_/:]/)[0];
}

/** 只留字母数字，用来判断「是不是同一句报错」 */
function sigText(s?: string): string {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
}

export function scoreCase(query: string, c: SavedCase): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  const q = extract(query);
  const k = extract(caseText(c));

  const qa = bigrams(normalize(query));
  const kb = bigrams(normalize(caseText(c)));
  const { jaccard, containment } = overlap(qa, kb);
  // containment 权重更高：新报错往往只是旧案例里的一小段
  const textSim = 0.45 * jaccard + 0.55 * containment;

  let score = textSim * 52;
  if (textSim >= 0.5) reasons.push('报错文案高度重合');

  const qCode = (q.errorCode ?? '').trim();
  const kCode = (k.errorCode ?? '').trim();
  if (qCode && kCode && qCode.toLowerCase() === kCode.toLowerCase()) {
    score += 18;
    reasons.push(`同一个错误码 ${qCode}`);
  } else if (!qCode && !kCode && q.taskId && k.taskId) {
    score += 4;
  }

  // 同一句报错比对上一次「看起来像」可信得多：先去掉标点再比
  const qMsg = sigText(q.errorMessage);
  const kMsg = sigText(k.errorMessage);
  if (qMsg.length >= 8 && kMsg.length >= 8) {
    if (qMsg === kMsg) {
      score += 16;
      reasons.push('报错原文完全一致');
    } else if (kMsg.includes(qMsg) || qMsg.includes(kMsg)) {
      score += 10;
      reasons.push('报错原文高度一致');
    }
  }

  if (q.httpStatus && k.httpStatus && q.httpStatus === k.httpStatus) {
    score += 8;
    reasons.push(`同样是 HTTP ${q.httpStatus}`);
  } else if (q.httpStatus && k.httpStatus && q.httpStatus !== k.httpStatus) {
    score -= 12;
  }

  if (q.model && k.model && q.model.toLowerCase() === k.model.toLowerCase()) {
    score += 10;
    reasons.push(`同一个模型 ${q.model}`);
  } else if (q.model && k.model) {
    if (modelFamily(q.model) && modelFamily(q.model) === modelFamily(k.model)) score += 5;
    else score -= 6;
  }

  // 案例记录里存着当时的模态，比从文本重新猜更准
  const kModality = c.modality && c.modality !== 'unknown' ? c.modality : k.modality;
  if (q.modality !== 'unknown' && kModality !== 'unknown' && q.modality !== kModality) {
    score -= 20;
  }

  const sharedTags = (c.tags ?? []).filter((t) => query.toLowerCase().includes(t.toLowerCase()) && t.length >= 2);
  if (sharedTags.length) {
    score += Math.min(8, sharedTags.length * 4);
    reasons.push(`标签命中 ${sharedTags.join('、')}`);
  }

  const ageDays = (Date.now() - new Date(c.createdAt).getTime()) / 86400000;
  if (Number.isFinite(ageDays) && ageDays >= 0 && ageDays <= 30) score += 3;

  if (c.verdict === 'overturned') {
    score -= 25;
    reasons.push('注意：这条案例的结论后来被推翻了');
  }

  return { score: Math.max(0, Math.min(100, Math.round(score))), reasons };
}

export function rankCases(query: string, cases: SavedCase[], limit = 3): CaseMatch[] {
  if (!query.trim() || !cases.length) return [];
  return cases
    .map((item) => {
      const { score, reasons } = scoreCase(query, item);
      return { item, score, reasons, strong: score >= 62 };
    })
    .filter((m) => m.score >= 38)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

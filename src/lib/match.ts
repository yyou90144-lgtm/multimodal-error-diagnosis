import rulesJson from './rules.json';
import { normLower } from './normalize';
import type { Modality, RuleDef, RuleHit } from './types';

export const RULES_VERSION: string = (rulesJson as any).version ?? '0.0.0';
export const POSITION_LAYERS: string[] = (rulesJson as any).positionLayers ?? [];
export const RESPONSIBILITY_LAYERS: string[] = (rulesJson as any).responsibilityLayers ?? [];
export const RULES: RuleDef[] = (rulesJson as any).rules as RuleDef[];

const GROUP_MODALITY: Record<string, Modality[]> = {
  文本: ['text'],
  图片: ['image-understanding', 'image-generation'],
  视频: ['video-generation'],
};

/**
 * 规则匹配。三件事必须做对：
 * 1. 归一化后再匹配（否则 id/URL 会让同一条规则时灵时不灵）；
 * 2. 模态不匹配要扣分而不是直接排除 —— 视频请求里也会出现 image 字样；
 * 3. 只取前 N 条，避免把一堆弱规则拼成一张自相矛盾的诊断卡。
 */
export function matchRules(text: string, modality: Modality, limit = 4): RuleHit[] {
  const hay = stripQuotes(normLower(text));
  if (!hay) return [];

  const hits: RuleHit[] = [];

  for (const rule of RULES) {
    if (!testWhen(rule.when, hay)) continue;

    let score = rule.priority;

    const expected = GROUP_MODALITY[rule.group];
    if (expected && modality !== 'unknown') {
      score += expected.includes(modality) ? 12 : -40;
    }
    if (rule.modalities?.length && modality !== 'unknown') {
      score += rule.modalities.includes(modality) ? 18 : -30;
    }

    hits.push({
      ruleId: rule.id,
      group: rule.group,
      title: rule.title,
      determinism: rule.determinism,
      positionLayer: rule.positionLayer,
      responsibilityLayer: rule.responsibilityLayer,
      cause: rule.cause,
      customerCause: rule.customerCause ?? rule.cause,
      customerFix: rule.customerFix,
      internalAction: rule.internalAction,
      quote: quoteFor(rule, text),
      score,
    });
  }

  hits.sort((a, b) => b.score - a.score || a.ruleId.localeCompare(b.ruleId));
  return hits.slice(0, limit);
}

function testWhen(when: RuleDef['when'], hay: string): boolean {
  const all = when.all ?? [];
  const any = when.any ?? [];
  const also = (when as any).also as string[] | undefined;
  const none = when.none ?? [];

  const has = (haystack: string, s: string) => haystack.includes(stripQuotes(s.toLowerCase()));

  if (all.length && !all.every((s) => has(hay, s))) return false;
  if (any.length && !any.some((s) => has(hay, s))) return false;
  if (also && also.length && !also.some((s) => has(hay, s))) return false;
  if (none.length && none.some((s) => has(hay, s))) return false;

  if (when.regex) {
    try {
      if (!new RegExp(when.regex, 'i').test(hay)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * 报错文案里的引号极不稳定：`'temperature'`、"temperature"、‘temperature’ 都是同一件事。
 * 匹配前统一去掉引号，否则规则会「时灵时不灵」。
 */
function stripQuotes(s: string): string {
  return s.replace(/['"`‘’“”「」]/g, '');
}

function quoteFor(rule: RuleDef, text: string): string {
  const norm = normLower(text);
  const probes = [...(rule.when.all ?? []), ...(rule.when.any ?? []), ...(((rule.when as any).also as string[]) ?? [])];
  const words = probes.filter((w) => w.length >= 4 && norm.includes(w.toLowerCase()));
  const line = (text ?? '').split(/\r?\n/).find((l) => words.some((w) => l.toLowerCase().includes(w.toLowerCase())));
  return (line ?? text ?? '').replace(/\s+/g, ' ').trim().slice(0, 180);
}

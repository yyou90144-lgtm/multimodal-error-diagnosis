import seeds from './seedCases.json';
import { runDiagnosis } from './diagnose';
import type { Diagnosis } from './types';
import type { SavedCase } from './store';

/**
 * 种子案例：来自 Sub2 平台（脑生云）真实排查记录的 12 个案例。
 *
 * 为什么要「跑一遍规则」而不是直接存死诊断卡：
 * 规则改了以后，种子案例的卡片会跟着更新，不会出现「案例里写着旧结论」的情况；
 * 标题/位置层/责任层/置信度用人工整理的版本覆盖，因为这些是当时人判断出来的，
 * 光靠文案匹配未必能复原（比如「同样一次 502 只是 Key 不同」）。
 */
interface SeedInput {
  id: string;
  date: string;
  title: string;
  rawInput: string;
  vendorRaw?: string;
  status?: string;
  verdict?: 'confirmed' | 'overturned' | 'draft';
  positionLayer?: string;
  responsibilityLayer?: string;
  confidence?: string;
  appliesWhen?: string;
  tags?: string[];
  owner?: string;
  source?: string;
}

let cache: SavedCase[] | null = null;

export function seedCases(): SavedCase[] {
  if (cache) return cache;
  const out: SavedCase[] = [];

  for (const s of seeds as SeedInput[]) {
    if (!s.rawInput || !s.rawInput.trim()) continue;
    try {
      const generated = runDiagnosis({ text: s.rawInput });
      const diagnosis: Diagnosis = {
        ...generated,
        title: s.title || generated.title,
        positionLayer: s.positionLayer || generated.positionLayer,
        responsibilityLayer: s.responsibilityLayer || generated.responsibilityLayer,
        confidence: (s.confidence as Diagnosis['confidence']) || generated.confidence,
      };
      out.push({
        id: s.id,
        createdAt: `${s.date}T00:00:00.000Z`,
        title: s.title,
        modality: diagnosis.modality,
        confidence: diagnosis.confidence,
        positionLayer: diagnosis.positionLayer,
        responsibilityLayer: diagnosis.responsibilityLayer,
        tags: s.tags ?? [],
        note: [s.status, s.source].filter(Boolean).join('｜'),
        rawInput: diagnosis.rawInput,
        diagnosis,
        origin: 'seed',
        verdict: s.verdict ?? 'confirmed',
        appliesWhen: s.appliesWhen ?? '',
        owner: s.owner ?? '',
      });
    } catch {
      /* 单条坏数据不该拖垮整个种子库 */
    }
  }

  cache = out;
  return out;
}

export const SEED_CASE_COUNT = (seeds as SeedInput[]).length;

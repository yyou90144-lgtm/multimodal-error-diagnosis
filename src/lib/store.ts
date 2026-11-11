import type { Diagnosis } from './types';

export interface SavedCase {
  id: string;
  createdAt: string;
  title: string;
  modality: string;
  confidence: string;
  positionLayer: string;
  responsibilityLayer: string;
  tags: string[];
  note: string;
  rawInput: string;
  diagnosis: Diagnosis;
  origin?: 'local' | 'remote';
}

const KEY = 'dqa.cases.v1';

export function localCases(): SavedCase[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(KEY);
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(arr) ? (arr as SavedCase[]) : [];
  } catch {
    return [];
  }
}

export function saveLocal(c: SavedCase): SavedCase[] {
  const list = [c, ...localCases().filter((x) => x.id !== c.id)].slice(0, 200);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* 隐私模式 / 配额满：不阻断主流程 */
  }
  return list;
}

export function deleteLocal(id: string): SavedCase[] {
  const list = localCases().filter((x) => x.id !== id);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
  return list;
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function toCase(d: Diagnosis, extra: { title?: string; tags?: string[]; note?: string } = {}): SavedCase {
  return {
    id: newId(),
    createdAt: new Date().toISOString(),
    title: (extra.title || d.title).slice(0, 120),
    modality: d.modality,
    confidence: d.confidence,
    positionLayer: d.positionLayer,
    responsibilityLayer: d.responsibilityLayer,
    tags: extra.tags ?? [],
    note: extra.note ?? '',
    rawInput: d.rawInput,
    diagnosis: d,
    origin: 'local',
  };
}

/** 本地 + 云端合并：同 id 去重，按时间倒序 */
export function mergeCases(local: SavedCase[], remote: SavedCase[]): SavedCase[] {
  const map = new Map<string, SavedCase>();
  for (const c of [...local, ...remote]) map.set(c.id, c);
  return [...map.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function parseTags(s: string): string[] {
  return s
    .split(/[,，\s]+/)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 8);
}

export const MODALITY_LABEL: Record<string, string> = {
  text: '文本',
  'image-understanding': '图片理解',
  'image-generation': '图片生成',
  'video-generation': '视频生成',
  audio: '音频',
  unknown: '未识别',
};

export const CONFIDENCE_LABEL: Record<string, string> = {
  strong: '强证据',
  medium: '中等',
  weak: '弱',
  pending: '待确认',
};

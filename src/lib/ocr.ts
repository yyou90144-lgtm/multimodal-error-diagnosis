import type { ExtractedFields } from './types';

/**
 * 截图识别回来的字段只用来「补空缺」：
 * 文字里已经抽到的、或使用者手填的，都比 OCR 可信，不能被覆盖。
 * 单独放一个函数是因为这条规则最容易被改坏——覆盖顺序错了，
 * 就会出现「图里的模型名把文字里的正确模型名挤掉」这种反向错误。
 */
export function fillMissingFields(
  base: ExtractedFields,
  ocr: Partial<ExtractedFields> | undefined,
  manual?: Partial<ExtractedFields>,
): { fields: Record<string, string | number>; names: string[] } {
  const fields: Record<string, string | number> = {};
  const names: string[] = [];
  if (!ocr) return { fields, names };

  for (const [k, v] of Object.entries(ocr)) {
    if (v === undefined || v === null || v === '') continue;
    const current = (base as unknown as Record<string, unknown>)[k];
    if (current !== undefined && current !== null && current !== '') continue;
    if (manual && (manual as Record<string, unknown>)[k] !== undefined) continue;
    fields[k] = v as string | number;
    names.push(k);
  }
  return { fields, names };
}

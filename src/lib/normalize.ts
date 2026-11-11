/**
 * 文本归一化：把「可变尾巴」（下游 id、URL、base64、时间戳）剥掉，
 * 只留下能用于规则匹配的稳定骨架。
 *
 * 为什么必须做：上游错误原文常带 `Request id: 0217...`、URL、耗时数字，
 * 不归一化会导致同一条规则时灵时不灵；而指纹化的 id 又会让「同原文」统计失真。
 */
export function normalize(input: string): string {
  let s = input ?? '';

  // 终端颜色码
  s = s.replace(/\u001b\[[0-9;]*m/g, '');

  // base64 data url 要先处理，否则会被下面的 URL 规则截断
  s = s.replace(/data:[a-z.+-]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{40,}/gi, '<BASE64>');

  // 公网 URL
  s = s.replace(/https?:\/\/[^\s"'<>)\]，。；、]+/gi, '<URL>');

  // Request id / trace id（带标签的）
  s = s.replace(/request[\s_-]?id\s*[:=]\s*[0-9a-f-]{8,}/gi, 'request_id:<ID>');
  s = s.replace(/trace[\s_-]?id\s*[:=]\s*[0-9a-zA-Z-]{8,}/gi, 'trace_id:<ID>');

  // UUID / ULID / 长 hex
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>');
  s = s.replace(/\b(?:mtask|task|job|trace|span|req)_[0-9A-Za-z]{10,}\b/gi, '<TASK_ID>');
  s = s.replace(/\b[0-9a-f]{24,}\b/gi, '<HEXID>');

  // 时间戳
  s = s.replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<TIME>');

  s = s.replace(/[ \t]+/g, ' ');
  return s.trim();
}

export function normLower(input: string): string {
  return normalize(input).toLowerCase();
}

/** 用于展示的短引文：保留原文但截断，避免把整段日志塞进诊断卡 */
export function quoteOf(input: string, max = 160): string {
  const t = (input ?? '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max)}…`;
}

import type { Determinism, RedlineResult } from './types';

/**
 * 红线只约束「客户版」。
 * 内部版必须保留渠道名与上游信息，否则排查记录就废了。
 */

const INTERNAL_TERMS: Array<[RegExp, string]> = [
  [/上游渠道|渠道商|代理商|渠道方/g, '服务提供方'],
  [/上游/g, '服务提供方'],
  [/渠道/g, '服务'],
  [/账号池/g, '资源池'],
  [/转译层|网关层|平台代码/g, '服务端'],
  [/(?:litevar|litelvar|volcano|volcengine)/gi, '服务提供方'],
  [/\bark\b/gi, '服务提供方'],
  [/火山引擎|火山|字节跳动|字节|豆包|doubao/gi, '服务提供方'],
];

const ABSOLUTE_CLAIMS: Array<[RegExp, string]> = [
  [/不是我们的问题|与我方无关|和我方无关/gi, '该问题需要进一步确认责任方'],
  [/肯定是|一定是|绝对是|必然是/gi, '初步判断'],
  [/\b100%|百分之百/g, ''],
  [/保证/g, ''],
  [/平台的问题|平台的错/gi, '服务端的问题'],
];

export function checkRedline(script: string, confidence: Determinism): RedlineResult {
  const issues: string[] = [];
  let fixed = script ?? '';

  for (const [re, to] of INTERNAL_TERMS) {
    if (re.test(fixed)) {
      issues.push(`出现了内部信息（${re.source}），已自动替换为对客口径`);
      fixed = fixed.replace(re, to);
    }
  }

  for (const [re, to] of ABSOLUTE_CLAIMS) {
    if (re.test(fixed)) {
      issues.push(`出现了绝对化表述（${re.source}），已改为可撤回的说法`);
      fixed = fixed.replace(re, to);
    }
  }

  if ((confidence === 'pending' || confidence === 'weak') && /已确认|可以确定|根因是/.test(fixed)) {
    issues.push('置信度不足却使用了「已确认/根因是」这类定论措辞');
    fixed = fixed.replace(/已确认|可以确定|根因是/g, '初步判断');
  }

  if (!fixed.trim()) {
    return { level: 'block', issues: ['客户版话术为空'], customerScript: '' };
  }

  return {
    level: issues.length ? 'warn' : 'ok',
    issues,
    customerScript: fixed,
  };
}

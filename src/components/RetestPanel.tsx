'use client';

import { useState } from 'react';
import DiagnosisCard from './DiagnosisCard';
import type { Diagnosis } from '@/lib/types';
import { compareDiagnosis, retestHint, type RetestRequest, type RunOutcome } from '@/lib/retest';

interface Props {
  before: Diagnosis;
  after: Diagnosis;
  run: RunOutcome;
  request: RetestRequest;
  at?: number;
  onAdopt: () => void;
  onDiscard: () => void;
}

export default function RetestPanel({ before, after, run, request, at, onAdopt, onDiscard }: Props) {
  const [showBody, setShowBody] = useState(false);
  const [showCard, setShowCard] = useState(false);
  const cmp = compareDiagnosis(before, after);
  const hint = retestHint(cmp, before, after);
  const status = run.status;

  return (
    <div className="panel retest">
      <h2 style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        复测结果
        {typeof status === 'number' && (
          <span className={`badge ${status < 300 ? 'strong' : status < 500 ? 'medium' : 'danger'}`}>HTTP {status}</span>
        )}
        {typeof run.elapsedMs === 'number' && <span className="muted">{run.elapsedMs} ms</span>}
        <span className="grow" />
        <span className="muted">
          {request.method || 'POST'} {request.path}
          {at ? ` · ${new Date(at).toLocaleTimeString('zh-CN', { hour12: false })}` : ''}
        </span>
      </h2>

      <ul className="facts">
        {cmp.facts.map((f, i) => (
          <li key={i}>{f}</li>
        ))}
        {hint && <li className="muted">{hint}</li>}
      </ul>

      <table className="cmp">
        <thead>
          <tr>
            <th>项目</th>
            <th>复测前</th>
            <th>复测后</th>
          </tr>
        </thead>
        <tbody>
          {cmp.rows.map((r) => (
            <tr key={r.label} className={r.changed ? 'changed' : ''}>
              <th>{r.label}</th>
              <td>{r.before}</td>
              <td>
                {r.after}
                {r.changed && <span className="arrow">←</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="row" style={{ marginTop: 12 }}>
        <button className="primary" onClick={onAdopt}>
          以复测结果为准
        </button>
        <button className="ghost" onClick={onDiscard}>
          丢弃复测结果
        </button>
        <button className="ghost small" onClick={() => setShowCard((v) => !v)}>
          {showCard ? '收起' : '看复测后的完整结论'}
        </button>
        <button className="ghost small" onClick={() => setShowBody((v) => !v)}>
          {showBody ? '收起响应原文' : '看复测返回的原文'}
        </button>
      </div>

      {showBody && (
        <pre className="pre mono" style={{ maxHeight: 320, overflow: 'auto', marginTop: 10 }}>
          {run.ok ? run.bodyText || '（空响应体）' : run.error || '请求失败'}
        </pre>
      )}

      {showCard && (
        <div style={{ marginTop: 12 }}>
          <DiagnosisCard diagnosis={after} compact />
        </div>
      )}

      <p className="muted" style={{ marginTop: 10 }}>
        「以复测结果为准」会用新结论替换上面那张卡；原来的结论仍留在案例库里（如果你之前存过）。
      </p>
    </div>
  );
}

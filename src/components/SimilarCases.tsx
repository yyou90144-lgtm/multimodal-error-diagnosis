'use client';

import type { CaseMatch } from '@/lib/caseMatch';
import type { SavedCase } from '@/lib/store';

const VERDICT_LABEL: Record<string, string> = {
  confirmed: '已确认',
  overturned: '已推翻',
  draft: '草稿',
};

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 一线同事最需要的其实不是「重新推断一遍」，而是「上次这个问题是怎么定的」。
 * 所以命中案例时先给案例结论，规则诊断退到它下面。
 */
export default function SimilarCases({
  matches,
  onAdopt,
}: {
  matches: CaseMatch[];
  onAdopt: (c: SavedCase) => void;
}) {
  if (!matches.length) return null;
  const strong = matches.filter((m) => m.strong);

  return (
    <div className="panel similar">
      <h2>
        {strong.length ? '库里已有高度相似的案例' : '库里可能相关的案例'}
        <span className="muted" style={{ marginLeft: 8, fontWeight: 400 }}>
          {strong.length ? '先看这个，结论是现成的' : '相似度一般，仅供参考'}
        </span>
      </h2>
      {matches.map((m) => (
        <div className={`simcase${m.strong ? ' strong' : ''}`} key={m.item.id}>
          <div className="simhead">
            <span className={`simscore${m.strong ? ' strong' : ''}`}>{m.score}</span>
            <strong>{m.item.title}</strong>
            <span className="muted simmeta">
              {VERDICT_LABEL[m.item.verdict ?? 'draft'] ?? m.item.verdict} · {when(m.item.createdAt)}
              {m.item.owner ? ` · ${m.item.owner}` : ''}
            </span>
          </div>
          <div className="simbody">
            <span className="muted">{m.item.positionLayer} / {m.item.responsibilityLayer}</span>
            {m.reasons.length > 0 && (
              <span className="chips" style={{ marginLeft: 8 }}>
                {m.reasons.map((r) => (
                  <span className="chip" key={r}>{r}</span>
                ))}
              </span>
            )}
          </div>
          {m.item.appliesWhen?.trim() && (
            <div className="simapply">
              <span className="muted">适用条件：</span>
              {m.item.appliesWhen}
            </div>
          )}
          <div className="row" style={{ marginTop: 6 }}>
            <button type="button" className="ghost small" onClick={() => onAdopt(m.item)}>
              采纳这个结论
            </button>
            <details className="simdetail">
              <summary className="muted">看原始报错</summary>
              <pre className="pre">{m.item.rawInput.slice(0, 1200)}</pre>
            </details>
          </div>
        </div>
      ))}
    </div>
  );
}

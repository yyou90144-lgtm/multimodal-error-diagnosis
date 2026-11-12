'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import DiagnosisCard from '@/components/DiagnosisCard';
import Mark from '@/components/Mark';
import { scoreCase } from '@/lib/caseMatch';
import { seedCases } from '@/lib/seedCases';
import {
  CONFIDENCE_LABEL,
  MODALITY_LABEL,
  deleteLocal,
  localCases,
  mergeCases,
  type SavedCase,
} from '@/lib/store';

const VERDICT_LABEL: Record<string, string> = {
  confirmed: '已确认',
  overturned: '已推翻',
  draft: '草稿',
};

export default function CasesPage() {
  const [cases, setCases] = useState<SavedCase[]>([]);
  const [storage, setStorage] = useState<'local' | 'supabase'>('local');
  const [reason, setReason] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [modality, setModality] = useState('');
  const [open, setOpen] = useState<SavedCase | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setCases(mergeCases(localCases(), seedCases()));
    (async () => {
      try {
        const res = await fetch('/api/cases');
        const json = (await res.json()) as {
          ok: boolean;
          storage?: 'local' | 'supabase';
          reason?: string;
          cases?: SavedCase[];
        };
        if (json.ok && json.cases) {
          setCases(mergeCases(localCases(), json.cases, seedCases()));
          setStorage('supabase');
        } else {
          setReason(json.reason ?? null);
        }
      } catch (e) {
        setReason(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const shown = useMemo(() => {
    const needle = q.trim();
    const base = cases.filter((c) => !modality || c.modality === modality);
    if (!needle) return base;
    const low = needle.toLowerCase();
    const scored = base.map((c) => {
      const hay = `${c.title}\n${c.note}\n${c.tags.join(' ')}\n${c.rawInput}\n${c.positionLayer}\n${c.responsibilityLayer}`.toLowerCase();
      const hit = hay.includes(low);
      const s = scoreCase(needle, c).score + (hit ? 20 : 0);
      return { c, keep: hit || s >= 38, s };
    });
    return scored.filter((x) => x.keep).sort((a, b) => b.s - a.s).map((x) => x.c);
  }, [cases, q, modality]);

  function remove(c: SavedCase) {
    if (!confirm(`删除「${c.title}」？本机记录会被删除（云端若已保存需到 Supabase 控制台删）。`)) return;
    setCases(deleteLocal(c.id));
    if (open?.id === c.id) setOpen(null);
  }

  return (
    <main className="shell">
      <div className="topbar">
        <h1>
          <Mark size={22} />
          案例库
        </h1>
        <span className="sub">
          存「特别问题」：结论被推翻的、客户口径特殊的、待跟进的
        </span>
        <nav>
          <Link href="/">回到诊断台</Link>
          <Link href="/test">测试台</Link>
          <Link href="/settings">配置</Link>
        </nav>
      </div>

      <div className="panel">
        <div className="row">
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜标题、备注、标签、原文、位置层…"
            style={{ maxWidth: 380 }}
          />
          <select value={modality} onChange={(e) => setModality(e.target.value)} style={{ maxWidth: 160 }}>
            <option value="">全部模态</option>
            {Object.entries(MODALITY_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <span className="grow" />
          <span className="muted">
            {loading ? '加载中…' : `${shown.length} 条`} ·{' '}
            {storage === 'supabase' ? '本机 + Supabase' : '仅本机 localStorage'}
          </span>
        </div>
        {reason && <div className="notice warn">云端不可用：{reason}（不影响本机保存）</div>}
      </div>

      {open && (
        <div style={{ marginTop: 16 }}>
          <div className="row" style={{ marginBottom: 8 }}>
            <button className="small" onClick={() => setOpen(null)}>
              ← 关闭
            </button>
            <span className="muted">
              {new Date(open.createdAt).toLocaleString('zh-CN')} · {CONFIDENCE_LABEL[open.confidence] ?? open.confidence}
            </span>
          </div>
          <DiagnosisCard diagnosis={open.diagnosis} seed={open.origin === 'seed'} />
        </div>
      )}

      <div className="caselist" style={{ marginTop: 16 }}>
        {shown.map((c) => (
          <article key={c.id} className="caseitem">
            <header>
              <h3>{c.title}</h3>
              <span className={`badge ${c.verdict === 'overturned' ? 'danger' : c.verdict === 'confirmed' ? 'strong' : 'pending'}`}>
                {VERDICT_LABEL[c.verdict ?? 'draft'] ?? c.verdict}
              </span>
              <span className={`badge ${c.confidence}`}>{CONFIDENCE_LABEL[c.confidence] ?? c.confidence}</span>
              <span className="meta">{new Date(c.createdAt).toLocaleString('zh-CN')}</span>
            </header>
            <div className="chips" style={{ marginTop: 6 }}>
              <span className="chip">{MODALITY_LABEL[c.modality] ?? c.modality}</span>
              <span className="chip">{c.positionLayer}</span>
              <span className="chip">{c.responsibilityLayer}</span>
              {c.origin === 'seed' ? <span className="chip">历史案例</span> : null}
              {c.owner ? <span className="chip">记录人：{c.owner}</span> : null}
              {c.tags.map((t) => (
                <span key={t} className="chip">
                  #{t}
                </span>
              ))}
            </div>
            {c.appliesWhen ? (
              <p className="muted">
                <strong>适用条件：</strong>
                {c.appliesWhen}
              </p>
            ) : null}
            {c.note && <p>{c.note}</p>}
            <div className="actions">
              <button className="small" onClick={() => setOpen(c)}>
                查看诊断
              </button>
              {c.origin === 'seed' ? (
                <span className="muted">历史案例，不随云端删除</span>
              ) : (
                <button className="small danger" onClick={() => remove(c)}>
                  删除
                </button>
              )}
            </div>
          </article>
        ))}
      </div>

      {!shown.length && (
        <div className="panel" style={{ marginTop: 16 }}>
          <div className="empty">
            {loading ? '加载中…' : '还没有案例。诊断出结果后点「存入案例库」，特别值得存的就写进备注。'}
          </div>
        </div>
      )}
    </main>
  );
}

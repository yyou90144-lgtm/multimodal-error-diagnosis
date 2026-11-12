'use client';

import { useMemo, useState } from 'react';
import type { Diagnosis } from '@/lib/types';
import { CONFIDENCE_LABEL, MODALITY_LABEL, parseTags, saveLocal, toCase, type SavedCase } from '@/lib/store';
import ReproPanel from './ReproPanel';
import type { RetestRequest, RunOutcome } from '@/lib/retest';

interface Props {
  diagnosis: Diagnosis;
  llmError?: string | null;
  onSaved?: () => void;
  onRetest?: (payload: { run: RunOutcome; request: RetestRequest }) => void;
  compact?: boolean;
  /** 历史归档案例：话术是按当前规则重新生成的，别直接当原始结论用 */
  seed?: boolean;
}

export default function DiagnosisCard({ diagnosis: d, llmError, onSaved, onRetest, compact, seed }: Props) {
  const [tab, setTab] = useState<'customer' | 'internal' | 'repro'>('customer');
  const [copied, setCopied] = useState<string | null>(null);
  const [showSave, setShowSave] = useState(false);
  const [title, setTitle] = useState('');
  const [tags, setTags] = useState('');
  const [note, setNote] = useState('');
  const [appliesWhen, setAppliesWhen] = useState('');
  const [owner, setOwner] = useState('');
  const [verdict, setVerdict] = useState<SavedCase['verdict']>('confirmed');
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  const script = tab === 'customer' ? d.customerScript : d.internalNote;
  const badges = useMemo(
    () => [
      { label: CONFIDENCE_LABEL[d.confidence] ?? d.confidence, cls: d.confidence },
      { label: d.positionLayer, cls: 'plain' },
      { label: d.responsibilityLayer, cls: 'plain' },
      { label: MODALITY_LABEL[d.modality] ?? d.modality, cls: 'plain' },
    ],
    [d],
  );

  async function copy() {
    try {
      await navigator.clipboard.writeText(script);
      setCopied(tab);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setCopied(null);
    }
  }

  async function save() {
    const c = toCase(d, {
      title: title.trim() || d.title,
      tags: parseTags(tags),
      note: note.trim(),
      appliesWhen: appliesWhen.trim(),
      owner: owner.trim(),
      verdict,
    });
    saveLocal(c);
    let msg = '已保存到本机案例库';
    try {
      const res = await fetch('/api/cases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(c),
      });
      if (res.ok) msg = '已保存（本机 + 云端）';
    } catch {
      /* 离线也保留本地 */
    }
    setSaveMsg(msg);
    setShowSave(false);
    onSaved?.();
  }

  return (
    <div className="panel">
      <div className="chips" style={{ marginBottom: 6 }}>
        {badges.map((b, i) => (
          <span key={i} className={`badge ${b.cls}`}>
            {b.label}
          </span>
        ))}
      </div>
      <div className="card-title">{d.title}</div>

      {d.redline.level !== 'ok' && (
        <div className={`notice ${d.redline.level === 'block' ? 'danger' : 'warn'}`}>
          红线自检（{d.redline.level}）：{d.redline.issues.join('；')}
        </div>
      )}
      {seed && (
        <div className="notice info">
          这是历史归档案例：标题与定性是当时人工判断的，下面的话术和证据按当前规则重新生成，对外前请对照案例备注。
        </div>
      )}
      {llmError && <div className="notice warn">{llmError}</div>}
      {d.llm?.used && <div className="notice info">这条结论由大模型兜底生成，置信度已固定为「待确认」，请人工核对后再对外。</div>}

      <div className="tabs">
        <button className={tab === 'customer' ? 'active' : ''} onClick={() => setTab('customer')}>
          客户版
        </button>
        <button className={tab === 'internal' ? 'active' : ''} onClick={() => setTab('internal')}>
          内部记录
        </button>
        <button className={tab === 'repro' ? 'active' : ''} onClick={() => setTab('repro')}>
          复现
        </button>
        {tab !== 'repro' && (
          <button className="ghost small" style={{ marginLeft: 'auto' }} onClick={copy}>
            {copied === tab ? '已复制' : '复制'}
          </button>
        )}
      </div>

      {tab === 'repro' ? (
        <ReproPanel diagnosis={d} onRetest={onRetest} />
      ) : (
        <pre className={`script ${tab === 'internal' ? 'mono' : ''}`}>{script}</pre>
      )}

      {!compact && (
        <>
          <div className="section">
            <h3>证据</h3>
            <ul className="clean">
              {d.evidence.map((e, i) => (
                <li key={i}>
                  <span className="muted">[{e.kind}]</span> {e.text}
                </li>
              ))}
            </ul>
          </div>

          <div className="section">
            <h3>已排除</h3>
            <ul className="check">
              {d.excluded.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </div>

          <div className="section">
            <h3>下一步（对照实验）</h3>
            <ol className="steps">
              {d.nextSteps.map((s, i) => (
                <li key={i}>
                  <div className="action">{s.action}</div>
                  <div className="branch">成功 → {s.ifSuccess}</div>
                  <div className="branch">失败 → {s.ifFail}</div>
                </li>
              ))}
            </ol>
          </div>

          <div className="section">
            <h3>还缺什么证据</h3>
            <ul className="clean">
              {d.pending.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          </div>

          <div className="section">
            <h3>范围提示（先看分母，再看分子）</h3>
            <div className="scope">{d.scopeHint}</div>
          </div>

          <div className="section">
            <h3>命中规则</h3>
            <div className="chips">
              {d.hits.length ? (
                d.hits.map((h) => (
                  <span key={h.ruleId} className="chip" title={h.cause}>
                    {h.ruleId} · {h.score}
                  </span>
                ))
              ) : (
                <span className="muted">规则未命中（结论来自结构线索或兜底）</span>
              )}
            </div>
          </div>

          <div className="section">
            <h3>抽取到的字段</h3>
            <dl className="kv">
              <dt>HTTP</dt>
              <dd>{d.extracted.httpStatus ?? '—'}</dd>
              <dt>code</dt>
              <dd>{d.extracted.errorCode === '' ? '（空字符串）' : d.extracted.errorCode ?? '—'}</dd>
              <dt>model</dt>
              <dd>{d.extracted.model ?? '—'}</dd>
              <dt>task id</dt>
              <dd>{d.extracted.taskId ?? '—'}</dd>
              <dt>request id</dt>
              <dd>{d.extracted.requestId ?? '—'}</dd>
              <dt>素材形态</dt>
              <dd>{d.extracted.materialForm ?? '—'}</dd>
              <dt>请求形态</dt>
              <dd>{d.form}</dd>
            </dl>
          </div>
        </>
      )}

      <div className="row" style={{ marginTop: 16 }}>
        {!showSave ? (
          <button className="small" onClick={() => setShowSave(true)}>
            存入案例库
          </button>
        ) : (
          <div style={{ width: '100%' }}>
            <div className="fieldgrid">
              <div>
                <label>标题（可改）</label>
                <input type="text" value={title} placeholder={d.title} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div>
                <label>标签（逗号分隔）</label>
                <input type="text" value={tags} placeholder="视频生成, 审核, 已复现" onChange={(e) => setTags(e.target.value)} />
              </div>
              <div>
                <label>适用条件（新人照抄前先看这里）</label>
                <input
                  type="text"
                  value={appliesWhen}
                  onChange={(e) => setAppliesWhen(e.target.value)}
                  placeholder="例：只在参考视频≥6秒、真人素材时成立"
                />
              </div>
              <div>
                <label>记录人</label>
                <input type="text" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="谁定的，后面好追问" />
              </div>
              <div>
                <label>结论状态</label>
                <select value={verdict} onChange={(e) => setVerdict(e.target.value as SavedCase['verdict'])}>
                  <option value="confirmed">已确认</option>
                  <option value="draft">草稿（还没定论）</option>
                  <option value="overturned">已推翻</option>
                </select>
              </div>
            </div>
            <label className="muted" style={{ display: 'block', marginTop: 10 }}>
              备注：为什么它值得存（结论反转、客户特殊要求、待跟进）
            </label>
            <textarea
              style={{ minHeight: 70, marginTop: 4 }}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例：第一版判断不是内容审核，后来发现是无上游痕迹的平台前置拦截。"
            />
            <div className="row end" style={{ marginTop: 8 }}>
              <button className="small" onClick={() => setShowSave(false)}>
                取消
              </button>
              <button className="small primary" onClick={save}>
                保存
              </button>
            </div>
          </div>
        )}
        {saveMsg && <span className="muted">{saveMsg}</span>}
      </div>
    </div>
  );
}

'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import type { Diagnosis } from '@/lib/types';
import { DEFAULT_BASE, buildRepro, toCurl, toJson, toPython } from '@/lib/repro';

const BASE_KEY = 'dqa.repro.base';

export default function ReproPanel({ diagnosis: d }: { diagnosis: Diagnosis }) {
  const initialSpec = useMemo(
    () =>
      buildRepro({
        raw: d.rawInput,
        fields: d.extracted,
        positionLayer: d.positionLayer,
        responsibilityLayer: d.responsibilityLayer,
        confidence: d.confidence,
      }),
    [d],
  );

  const [base, setBase] = useState(DEFAULT_BASE);
  const [path, setPath] = useState(initialSpec.path);
  const [bodyText, setBodyText] = useState(() => toJson(initialSpec.body));
  const [kind, setKind] = useState<'curl' | 'python'>('curl');
  const [copied, setCopied] = useState<string | null>(null);

  // 换一条诊断就重置成新样本
  useEffect(() => {
    setPath(initialSpec.path);
    setBodyText(toJson(initialSpec.body));
  }, [initialSpec]);

  useEffect(() => {
    try {
      const v = localStorage.getItem(BASE_KEY);
      if (v) setBase(v);
    } catch {
      /* 忽略 */
    }
  }, []);

  const parsed = useMemo(() => {
    try {
      const v = JSON.parse(bodyText);
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
      return null;
    } catch {
      return null;
    }
  }, [bodyText]);

  const spec = useMemo(() => ({ ...initialSpec, base: base.replace(/\/+$/, ''), path }), [initialSpec, base, path]);
  const snippet = useMemo(() => {
    if (!parsed) return '';
    return kind === 'curl' ? toCurl(spec, parsed) : toPython(spec, parsed);
  }, [spec, parsed, kind]);

  async function copy(text: string, tag: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(tag);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setCopied(null);
    }
  }

  function saveBase(v: string) {
    setBase(v);
    try {
      localStorage.setItem(BASE_KEY, v);
    } catch {
      /* 忽略 */
    }
  }

  return (
    <div>
      <div className="section" style={{ marginTop: 0 }}>
        <h3>接口地址</h3>
        <div className="repro-url">
          <input
            value={base}
            onChange={(e) => saveBase(e.target.value)}
            placeholder={DEFAULT_BASE}
            spellCheck={false}
          />
          <input value={path} onChange={(e) => setPath(e.target.value)} spellCheck={false} />
        </div>
        <p className="muted" style={{ marginTop: 6 }}>
          {initialSpec.fromOriginal
            ? '请求体是从你粘的原文里还原的。'
            : '原文里没有找到请求体，下面是按模态给的模板，<…> 换成真实值。'}
        </p>
        <p className="muted" style={{ marginTop: 4 }}>
          不想自己敲命令？<Link href="/test">去测试台直接发一次</Link>，响应回来还能一键送进诊断。
        </p>
      </div>

      <div className="section">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
          <h3 style={{ marginBottom: 0 }}>请求体（可改）</h3>
          <div className="row" style={{ gap: 8 }}>
            <button className="ghost small" onClick={() => setBodyText(toJson(initialSpec.body))}>
              还原
            </button>
            <button className="ghost small" onClick={() => copy(bodyText, 'body')}>
              {copied === 'body' ? '已复制' : '复制 JSON'}
            </button>
          </div>
        </div>
        <textarea
          className="mono body-edit"
          value={bodyText}
          spellCheck={false}
          onChange={(e) => setBodyText(e.target.value)}
        />
        {!parsed && <div className="notice danger">这段不是合法 JSON，改到能解析才会生成命令。</div>}
      </div>

      <div className="section">
        <div className="tabs" style={{ borderBottom: 'none', marginBottom: 8 }}>
          <button className={kind === 'curl' ? 'active' : ''} onClick={() => setKind('curl')}>
            curl
          </button>
          <button className={kind === 'python' ? 'active' : ''} onClick={() => setKind('python')}>
            Python
          </button>
          <button
            className="ghost small"
            style={{ marginLeft: 'auto' }}
            onClick={() => snippet && copy(snippet, kind)}
            disabled={!snippet}
          >
            {copied === kind ? '已复制' : '复制'}
          </button>
        </div>
        <pre className="script mono">{snippet || '（请求体不是合法 JSON）'}</pre>
        <p className="muted" style={{ marginTop: 6 }}>
          `$API_KEY` / `os.environ['API_KEY']` 是占位，别把真 key 写进命令再发出去。
        </p>
      </div>

      <div className="section">
        <h3>复现要点</h3>
        <ul className="clean">
          {initialSpec.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

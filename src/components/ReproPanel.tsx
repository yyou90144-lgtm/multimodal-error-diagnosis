'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import type { Diagnosis } from '@/lib/types';
import { DEFAULT_BASE, buildRepro, toCurl, toJson, toPython } from '@/lib/repro';
import { clearReproAuth, loadReproAuth, saveReproAuth } from '@/lib/reproAuth';
import type { RetestRequest, RunOutcome } from '@/lib/retest';

interface Props {
  diagnosis: Diagnosis;
  /** 复测跑完后把结果交给诊断台：自动重新分析 + 出对比 */
  onRetest?: (payload: { run: RunOutcome; request: RetestRequest }) => void;
}

export default function ReproPanel({ diagnosis: d, onRetest }: Props) {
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

  // 复测专用的 key，和「配置」页的模型 key 分开：打的接口不一定在同一个渠道
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [remember, setRemember] = useState(true);
  const [running, setRunning] = useState(false);
  const [run, setRun] = useState<RunOutcome | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  // 换一条诊断就重置成新样本
  useEffect(() => {
    setPath(initialSpec.path);
    setBodyText(toJson(initialSpec.body));
    setRun(null);
    setRunError(null);
  }, [initialSpec]);

  useEffect(() => {
    const saved = loadReproAuth();
    setBase(saved.baseUrl || DEFAULT_BASE);
    setApiKey(saved.apiKey);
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

  function persistAuth(nextBase: string, nextKey: string, save: boolean) {
    if (save) saveReproAuth({ baseUrl: nextBase, apiKey: nextKey });
  }

  async function runOnce() {
    setRunError(null);
    setRun(null);
    if (!parsed) {
      setRunError('请求体不是合法 JSON，先修好再复测');
      return;
    }
    if (!apiKey.trim()) {
      setRunError('复测要用能调这个接口的 key。它和「配置」页里识别截图用的 key 不一定是同一个渠道，所以这里要单独填。');
      return;
    }
    if (remember) persistAuth(base, apiKey, true);
    setRunning(true);
    try {
      const res = await fetch('/api/repro/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: base,
          apiKey: apiKey.trim(),
          path,
          method: 'POST',
          body: bodyText,
          timeoutMs: 45000,
        }),
      });
      const json = (await res.json()) as RunOutcome;
      setRun(json);
      if (!res.ok && json.error) setRunError(json.error);
      onRetest?.({ run: json, request: { method: 'POST', base, path } });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setRunError(msg);
      onRetest?.({ run: { ok: false, error: msg }, request: { method: 'POST', base, path } });
    } finally {
      setRunning(false);
    }
  }

  return (
    <div>
      <div className="section" style={{ marginTop: 0 }}>
        <h3>接口地址</h3>
        <div className="repro-url">
          <input
            value={base}
            onChange={(e) => setBase(e.target.value)}
            onBlur={() => persistAuth(base, apiKey, remember && Boolean(apiKey.trim()))}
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
      </div>

      <div className="section">
        <h3>复测用的 key</h3>
        <div className="keyrow">
          <input
            type={showKey ? 'text' : 'password'}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            onBlur={() => remember && persistAuth(base, apiKey, Boolean(apiKey.trim()))}
            placeholder="填能调这个接口的 key"
            spellCheck={false}
            autoComplete="off"
          />
          <button type="button" className="ghost small" onClick={() => setShowKey((v) => !v)}>
            {showKey ? '隐藏' : '显示'}
          </button>
        </div>
        <div className="row" style={{ marginTop: 8, gap: 12 }}>
          <label className="check">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => {
                setRemember(e.target.checked);
                if (!e.target.checked) clearReproAuth();
                else persistAuth(base, apiKey, Boolean(apiKey.trim()));
              }}
            />
            记住到这台浏览器
          </label>
          <span className="muted">
            和「配置」页的模型 key 分开存——复测打的是客户的接口，不一定是同一个渠道。
          </span>
        </div>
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
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <button className="primary" onClick={runOnce} disabled={running || !parsed}>
            {running ? '复测中…' : '直接复测'}
          </button>
          <span className="muted">会真实调一次接口，产生一条真实请求（可能计费）。</span>
        </div>
        {runError && <div className="notice warn">{runError}</div>}
        {run && (
          <div className="notice info">
            {run.ok
              ? `已复测：HTTP ${run.status}，耗时 ${run.elapsedMs ?? '?'} ms${run.requestId ? `，Request id ${run.requestId}` : '，没有 Request id'}。`
              : `复测请求失败：${run.error ?? '未知错误'}`}
            {run && <span> 结果已送到下方，正在用新响应重新分析。</span>}
          </div>
        )}
        <p className="muted" style={{ marginTop: 8 }}>
          不想一条条填？<Link href="/test">去测试台</Link>，那里能整段改请求体，也能一键送诊断。
        </p>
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
          `$API_KEY` / `os.environ[&apos;API_KEY&apos;]` 是占位，别把真 key 写进命令再发出去。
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

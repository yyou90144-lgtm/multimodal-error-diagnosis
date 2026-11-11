'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import DiagnosisCard from '@/components/DiagnosisCard';
import Mark from '@/components/Mark';
import { hasLLM, loadLLM, toLLMOverride } from '@/lib/llmConfig';
import { clearDraft, draftAge, loadDraft, saveDraft } from '@/lib/draft';
import { toCurl } from '@/lib/repro';
import type { Diagnosis } from '@/lib/types';

type PresetKey = 'text' | 'vision' | 'image' | 'video' | 'audio';

const PRESETS: Record<PresetKey, { label: string; path: string; body: (model: string) => Record<string, unknown> }> = {
  text: {
    label: '文本对话',
    path: '/v1/chat/completions',
    body: (model) => ({
      model,
      messages: [{ role: 'user', content: '你好' }],
      temperature: 0,
      max_tokens: 64,
    }),
  },
  vision: {
    label: '图片理解',
    path: '/v1/chat/completions',
    body: (model) => ({
      model,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '这张图里有什么？' },
            { type: 'image_url', image_url: { url: 'https://example.com/a.jpg' } },
          ],
        },
      ],
    }),
  },
  image: {
    label: '图片生成',
    path: '/v1/images/generations',
    body: (model) => ({ model, prompt: '一只橘猫坐在窗台上', size: '1024x1024', n: 1 }),
  },
  video: {
    label: '视频生成',
    path: '/v1/video/generations',
    body: (model) => ({ model, prompt: '镜头缓慢推进，海边日落', duration: 5, resolution: '720p' }),
  },
  audio: {
    label: '文本转语音',
    path: '/v1/audio/speech',
    body: (model) => ({ model, input: '你好，这是一段测试语音', voice: 'alloy' }),
  },
};

interface RunResult {
  ok: boolean;
  status?: number;
  statusText?: string;
  elapsedMs?: number;
  contentType?: string;
  requestId?: string;
  bodyText?: string;
  truncated?: boolean;
  error?: string;
}

export default function TestPage() {
  const [preset, setPreset] = useState<PresetKey>('text');
  const [path, setPath] = useState(PRESETS.text.path);
  const [model, setModel] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [base, setBase] = useState('');
  const [ready, setReady] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [diag, setDiag] = useState<Diagnosis | null>(null);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [restoredAt, setRestoredAt] = useState<number | null>(null);

  useEffect(() => {
    const s = loadLLM();
    setReady(hasLLM(s));
    setBase(s.baseUrl);

    // 先看有没有 24 小时内的草稿：点一下导航 / 刷新一下就清空，是之前最烦的事
    const draft = loadDraft();
    if (draft) {
      setPreset((PRESETS[draft.preset as PresetKey] ? draft.preset : 'text') as PresetKey);
      setPath(draft.path);
      setModel(draft.model);
      setBodyText(draft.body);
      setRestoredAt(draft.savedAt);
      if (draft.response) {
        setResult({ ok: true, status: draft.status, bodyText: draft.response });
      }
      return;
    }

    setModel(s.model || '');
    setBodyText(JSON.stringify(PRESETS.text.body(s.model || ''), null, 2));
  }, []);

  // 输入变化就悄悄存一份，500ms 防抖，避免每敲一个字写一次 localStorage
  useEffect(() => {
    if (!bodyText.trim()) return;
    const timer = setTimeout(() => {
      saveDraft({
        preset,
        path,
        model,
        body: bodyText,
        response: result?.bodyText,
        status: result?.status,
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [preset, path, model, bodyText, result]);

  const bodyOk = useMemo(() => {
    try {
      JSON.parse(bodyText);
      return true;
    } catch {
      return false;
    }
  }, [bodyText]);

  function pick(k: PresetKey) {
    setPreset(k);
    setPath(PRESETS[k].path);
    setBodyText(JSON.stringify(PRESETS[k].body(model), null, 2));
    setResult(null);
    setDiag(null);
  }

  function syncModel(next: string) {
    setModel(next);
    try {
      const obj = JSON.parse(bodyText) as Record<string, unknown>;
      obj.model = next;
      setBodyText(JSON.stringify(obj, null, 2));
    } catch {
      /* 用户把 JSON 写坏了就别动它 */
    }
  }

  async function send() {
    setError(null);
    setDiag(null);
    setDiagError(null);
    if (!bodyOk) {
      setError('请求体不是合法 JSON，先修好再发');
      return;
    }
    const s = loadLLM();
    setSending(true);
    setResult(null);
    try {
      const res = await fetch('/api/repro/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: s.baseUrl, apiKey: s.apiKey, path, body: bodyText, method: 'POST' }),
      });
      const json = (await res.json()) as RunResult;
      setResult(json);
      if (!res.ok && json.error) setError(json.error);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }

  async function diagnose() {
    if (!result?.ok) return;
    setDiagnosing(true);
    setDiagError(null);
    try {
      const text = `HTTP/1.1 ${result.status} ${result.statusText ?? ''}\n${result.bodyText ?? ''}`;
      const payload: Record<string, unknown> = { text, fields: { httpStatus: result.status, model: model || undefined } };
      const llm = toLLMOverride(loadLLM());
      if (llm) payload.llm = llm;
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { diagnosis?: Diagnosis; llmError?: string; error?: string };
      if (json.diagnosis) {
        setDiag(json.diagnosis);
        setDiagError(json.llmError ?? null);
      } else {
        setDiagError(json.error ?? '诊断失败');
      }
    } catch (e) {
      setDiagError(e instanceof Error ? e.message : String(e));
    } finally {
      setDiagnosing(false);
    }
  }

  const curl = useMemo(() => {
    try {
      return toCurl(
        { method: 'POST', base: base || 'https://api.naoshengyun.com', path, body: JSON.parse(bodyText), notes: [], fromOriginal: false },
      );
    } catch {
      return '';
    }
  }, [base, path, bodyText]);

  const statusCls = result?.status ? (result.status < 300 ? 'strong' : result.status < 500 ? 'pending' : 'danger') : '';

  return (
    <main className="shell">
      <div className="topbar">
        <h1>
          <Mark size={22} />
          测试台
        </h1>
        <span className="sub">在这里直接发一次请求，看清楚网关回什么、多久回、回了什么</span>
        <nav>
          <Link href="/">诊断台</Link>
          <Link href="/cases">案例库</Link>
          <Link href="/settings">配置</Link>
        </nav>
      </div>

      {restoredAt && (
        <div className="notice info" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          已恢复 {draftAge(restoredAt)}的草稿（含上次的响应），可以直接接着测。
          <button
            type="button"
            className="ghost small"
            onClick={() => {
              clearDraft();
              setRestoredAt(null);
            }}
          >
            清掉这份草稿
          </button>
        </div>
      )}

      {!ready && (
        <div className="notice warn">
          你还没填 key。如果部署方在服务端配了 <code>LLM_API_KEY</code>，可以直接发；否则去{' '}
          <Link href="/settings">配置</Link> 页填一个（只存在你自己的浏览器里）。
        </div>
      )}

      <div className="grid" style={{ marginTop: 12 }}>
        <div className="panel">
          <h2>要发什么</h2>

          <label>场景</label>
          <div className="chips" style={{ margin: '6px 0 12px' }}>
            {(Object.keys(PRESETS) as PresetKey[]).map((k) => (
              <button key={k} className={`small${preset === k ? ' primary' : ''}`} onClick={() => pick(k)}>
                {PRESETS[k].label}
              </button>
            ))}
          </div>

          <div className="fieldgrid">
            <div>
              <label>接口路径</label>
              <input type="text" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/v1/chat/completions" />
            </div>
            <div>
              <label>模型 ID</label>
              <input type="text" value={model} onChange={(e) => syncModel(e.target.value)} placeholder="填你要测的模型名" />
            </div>
          </div>

          <label style={{ display: 'block', marginTop: 12 }}>
            请求体（可改；改完会实时校验 JSON）
          </label>
          <textarea
            className="body-edit"
            style={{ minHeight: 240 }}
            value={bodyText}
            onChange={(e) => setBodyText(e.target.value)}
            spellCheck={false}
          />
          {!bodyOk && <div className="notice danger">请求体不是合法 JSON，先修好再发。</div>}

          <div className="row" style={{ marginTop: 12 }}>
            <button className="primary" onClick={send} disabled={sending || !bodyOk}>
              {sending ? '发送中…' : '发送请求'}
            </button>
            <button
              className="small"
              onClick={() => navigator.clipboard.writeText(curl).catch(() => {})}
              disabled={!curl}
            >
              复制 curl
            </button>
            <span className="grow" />
            <span className="muted">{base}</span>
          </div>

          {error && <div className="notice danger">{error}</div>}

          <div className="tips" style={{ marginTop: 14 }}>
            <p style={{ margin: '0 0 6px' }}>
              <strong>为什么要在平台上测，而不是用 Postman：</strong>
            </p>
            <ul>
              <li>请求从服务端发出，不受浏览器 CORS 限制；key 不会出现在页面网络请求里。</li>
              <li>响应原文可以直接一键送去诊断，不用复制粘贴来回倒。</li>
              <li>同样的请求体，换成历史案例里的参数，就能验证「上次的结论现在还成不成立」。</li>
            </ul>
          </div>
        </div>

        <div>
          {result ? (
            <div className="panel">
              <h2>
                响应
                {result.status ? (
                  <span className={`badge ${statusCls}`} style={{ marginLeft: 8 }}>
                    HTTP {result.status}
                  </span>
                ) : null}
              </h2>
              {result.ok ? (
                <>
                  <dl className="kv">
                    <dt>耗时</dt>
                    <dd>{result.elapsedMs} ms</dd>
                    <dt>Content-Type</dt>
                    <dd>{result.contentType || '—'}</dd>
                    <dt>Request id</dt>
                    <dd>{result.requestId || '没有（说明请求可能没到上游）'}</dd>
                  </dl>
                  <pre className="pre" style={{ maxHeight: 380, overflow: 'auto', marginTop: 10 }}>
                    {result.bodyText || '（空响应体）'}
                  </pre>
                  {result.truncated && <div className="notice warn">响应太长，只显示了前 20000 个字符。</div>}
                  <div className="row" style={{ marginTop: 10 }}>
                    <button className="primary" onClick={diagnose} disabled={diagnosing}>
                      {diagnosing ? '诊断中…' : '用这段响应去排查'}
                    </button>
                    <button
                      className="small"
                      onClick={() => navigator.clipboard.writeText(result.bodyText ?? '').catch(() => {})}
                    >
                      复制响应
                    </button>
                  </div>
                </>
              ) : (
                <div className="notice danger">{result.error ?? '请求失败'}</div>
              )}
            </div>
          ) : (
            <div className="panel">
              <h2>响应</h2>
              <div className="empty">
                点「发送请求」后，这里会显示状态码、耗时、Request id 和响应原文。
                <br />
                没有 Request id 往往比有 500 更重要——它说明请求根本没出平台。
              </div>
            </div>
          )}

          {diagError && <div className="notice warn">{diagError}</div>}
          {diag && (
            <div style={{ marginTop: 12 }}>
              <DiagnosisCard diagnosis={diag} llmError={diagError} />
            </div>
          )}
        </div>
      </div>

      <div className="footer">
        测试台会真的花额度——每次发送都是一次真实调用，测完记得看账单。
      </div>
    </main>
  );
}

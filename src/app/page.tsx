'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { Diagnosis } from '@/lib/types';
import { hasLLM, loadLLM, toLLMOverride } from '@/lib/llmConfig';
import { rankCases, type CaseMatch } from '@/lib/caseMatch';
import { fetchAllCases, invalidateCaseCache } from '@/lib/caseService';
import { type SavedCase } from '@/lib/store';
import DiagnosisCard from '@/components/DiagnosisCard';
import RetestPanel from '@/components/RetestPanel';
import SimilarCases from '@/components/SimilarCases';
import { retestText, type RetestRequest, type RunOutcome } from '@/lib/retest';
import Mark from '@/components/Mark';

const SAMPLES: Array<{ label: string; text: string }> = [
  {
    label: '视频任务空 code',
    text: `{"code":"","message":"Video task failed","task_id":"mtask_9c1f2ab7"}  耗时 12 秒`,
  },
  {
    label: '400 被包成 502',
    text: `HTTP/1.1 502 Bad Gateway
{"code":"UPSTREAM_ERROR","message":"upstream returned status 400: Unsupported parameter: 'max_tokens' is not supported with this model.","request_id":"req_7f3a2c91"}`,
  },
  {
    label: 'temperature=0',
    text: `400 {"error":{"message":"Unsupported value: 'temperature' does not support 0 with this model. Only the default (1) value is supported.","param":"temperature"}}`,
  },
  {
    label: '413 请求体过大',
    text: `413 {"error":{"message":"Request body too large. maximum size 10485760 bytes"}}`,
  },
];

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image decode failed'));
    img.src = src;
  });
}

/**
 * 截图动辄 3-8MB，Vercel 请求体上限 4.5MB。
 * 客户端先缩到长边 1600、JPEG 0.85，既压体积也保住文字清晰度。
 */
async function compressImage(file: File): Promise<string> {
  const dataUrl = await fileToDataUrl(file);
  const img = await loadImage(dataUrl);
  const max = 1600;
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const tooBig = dataUrl.length * 0.75 > 1_500_000;
  if (scale === 1 && !tooBig) return dataUrl;

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85);
}

interface FieldState {
  httpStatus: string;
  model: string;
  taskId: string;
  requestId: string;
  user: string;
  modality: string;
}

const EMPTY_FIELDS: FieldState = {
  httpStatus: '',
  model: '',
  taskId: '',
  requestId: '',
  user: '',
  modality: '',
};

const MAX_IMAGES = 6;
const MAX_TOTAL_IMAGE_CHARS = 5_000_000; // 约 3.7MB，留足 Vercel 4.5MB 请求体空间

export default function Home() {
  const [text, setText] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [fields, setFields] = useState<FieldState>(EMPTY_FIELDS);
  const [loading, setLoading] = useState(false);
  const [diag, setDiag] = useState<Diagnosis | null>(null);
  const [llmError, setLlmError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [llmReady, setLlmReady] = useState(true);
  const [matches, setMatches] = useState<CaseMatch[]>([]);
  const [adopted, setAdopted] = useState<SavedCase | null>(null);
  const [lastQuery, setLastQuery] = useState('');
  const [retest, setRetest] = useState<{ run: RunOutcome; request: RetestRequest; diagnosis: Diagnosis; at: number } | null>(
    null,
  );
  const fileRef = useRef<HTMLInputElement>(null);

  function adopt(c: SavedCase) {
    setAdopted(c);
    setDiag(c.diagnosis);
    setRetest(null);
  }

  /** 复测跑完：把「新响应」当成一条新报错重新诊断，然后把两次结论摆在一起。 */
  async function handleRetest(payload: { run: RunOutcome; request: RetestRequest }) {
    if (!diag) return;
    const before = diag;
    const text = retestText(payload.run, payload.request);
    const keep: Record<string, string | number> = {};
    const ex = before.extracted;
    if (ex.model) keep.model = ex.model;
    if (ex.taskId) keep.taskId = ex.taskId;
    if (ex.endpoint) keep.endpoint = ex.endpoint;
    if (ex.modality) keep.modality = ex.modality;
    if (ex.materialForm) keep.materialForm = ex.materialForm;
    if (payload.run.status) keep.httpStatus = payload.run.status;
    if (payload.run.requestId) keep.requestId = payload.run.requestId;

    try {
      const body: Record<string, unknown> = { text, fields: keep };
      const llm = toLLMOverride(loadLLM());
      if (llm) body.llm = llm;
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as { diagnosis?: Diagnosis };
      if (json.diagnosis) {
        setRetest({ run: payload.run, request: payload.request, diagnosis: json.diagnosis, at: Date.now() });
      }
    } catch {
      /* 复测结果本身已经显示在卡片里，重新分析失败就只保留那一条 */
    }
  }

  async function refreshCases() {
    invalidateCaseCache();
    const all = await fetchAllCases(true);
    if (lastQuery.trim()) setMatches(rankCases(lastQuery, all, 3));
  }

  // localStorage 只能在浏览器里读，挂载后再判定，避免服务端渲染不一致
  useEffect(() => {
    setLlmReady(hasLLM(loadLLM()));
  }, []);

  async function addImages(files: File[]) {
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) return;
    try {
      const added: string[] = [];
      for (const f of imgs) added.push(await compressImage(f));
      setImages((prev) => {
        const merged = [...prev];
        let total = merged.reduce((n, s) => n + s.length, 0);
        let capped = false;
        let sizeCapped = false;
        for (const src of added) {
          if (merged.includes(src)) continue;
          if (merged.length >= MAX_IMAGES) {
            capped = true;
            break;
          }
          if (total + src.length > MAX_TOTAL_IMAGE_CHARS) {
            sizeCapped = true;
            break;
          }
          merged.push(src);
          total += src.length;
        }
        if (capped) setError(`最多 ${MAX_IMAGES} 张截图，多出来的没有加进来。`);
        else if (sizeCapped) setError('截图总大小超限，后面的没有加进来，先删几张再试。');
        else setError(null);
        return merged;
      });
    } catch {
      setError('这张图读不出来，换一张试试，或者直接粘贴文字。');
    }
  }

  function onPaste(e: React.ClipboardEvent<HTMLElement>) {
    const picked = Array.from(e.clipboardData.items)
      .filter((i) => i.type.startsWith('image/'))
      .map((i) => i.getAsFile())
      .filter((f): f is File => !!f);
    if (picked.length) {
      e.preventDefault();
      addImages(picked);
    }
  }

  // 页面任意位置 Ctrl+V 都能收：截图写进图片区，纯文本追加到输入框。
  // 之前只挂在 textarea 上，点一下虚线框再粘贴会落到 body，什么也不发生。
  const addImagesRef = useRef(addImages);
  addImagesRef.current = addImages;

  useEffect(() => {
    function onDocPaste(e: ClipboardEvent) {
      if (e.defaultPrevented) return; // textarea 里已经处理过
      const cd = e.clipboardData;
      if (!cd) return;
      const target = e.target as HTMLElement | null;
      const inField =
        !!target &&
        (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable);

      const picked = Array.from(cd.items || [])
        .filter((i) => i.type.startsWith('image/'))
        .map((i) => i.getAsFile())
        .filter((f): f is File => !!f);
      if (picked.length) {
        e.preventDefault();
        addImagesRef.current(picked);
        return;
      }

      if (inField) return;
      const txt = cd.getData('text/plain');
      if (txt && txt.trim()) {
        e.preventDefault();
        setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${txt}` : txt).slice(0, 20000));
      }
    }
    document.addEventListener('paste', onDocPaste);
    return () => document.removeEventListener('paste', onDocPaste);
  }, []);

  async function analyze() {
    if (!text.trim() && !images.length) {
      setError('先粘贴报错原文，或上传截图。');
      return;
    }
    setLoading(true);
    setError(null);
    setLlmError(null);
    try {
      const payload: Record<string, unknown> = { text };
      if (images.length) payload.images = images;
      const clean: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(fields)) {
        if (!v.trim()) continue;
        clean[k] = k === 'httpStatus' ? Number(v) : v;
      }
      if (Object.keys(clean).length) payload.fields = clean;
      const llm = toLLMOverride(loadLLM());
      if (llm) payload.llm = llm;

      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { diagnosis?: Diagnosis; llmError?: string; error?: string };
      if (!res.ok || !json.diagnosis) {
        setError(json.error || `诊断失败（HTTP ${res.status}）`);
        setDiag(null);
        setMatches([]);
      } else {
        setDiag(json.diagnosis);
        setLlmError(json.llmError ?? null);
        setAdopted(null);
        const q = [text, clean.model, clean.taskId].filter(Boolean).join('\n');
        setLastQuery(q);
        try {
          const all = await fetchAllCases();
          setMatches(rankCases(q, all, 3));
        } catch {
          setMatches([]);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="shell">
      <div className="topbar">
        <h1>
          <Mark size={22} />
          多模态报错诊断台
        </h1>
        <span className="sub">规则优先 · 证据先行 · 大模型只兜底</span>
        <nav>
          <Link href="/cases">案例库</Link>
          <Link href="/test">测试台</Link>
          <Link href="/settings">配置</Link>
        </nav>
      </div>

      {!llmReady && (
        <div className="notice warn" style={{ marginBottom: 12 }}>
          还没配置模型 key：粘贴文字可以正常诊断；截图识别需要先到 <Link href="/settings">配置</Link> 页填一个自己的 key（只存在这台浏览器）。
        </div>
      )}

      <div className="grid">
        <div>
          <div
            className="panel"
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              const fs = Array.from(e.dataTransfer.files ?? []);
              if (fs.length) addImages(fs);
            }}
          >
            <h2>粘贴报错</h2>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onPaste={onPaste}
              placeholder={`把完整报错贴进来：状态码 + body 原文 + 请求时间 + 模型名。\n\n例：\nHTTP/1.1 502 Bad Gateway\n{"code":"","message":"Video task failed","task_id":"mtask_..."}\n发生时间：2026-11-10 22:25:23`}
            />

            <div
              className={`drop ${over ? 'over' : ''}`}
              style={{ marginTop: 10 }}
              onClick={() => fileRef.current?.click()}
            >
              {images.length ? `已添加 ${images.length} 张截图，可继续粘贴 / 拖入 / 点击补充` : '截图直接 Ctrl+V 粘贴（可多张，页面任意位置都行），或拖拽 / 点击上传'}
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  const fs = Array.from(e.target.files ?? []);
                  if (fs.length) addImages(fs);
                  e.target.value = '';
                }}
              />
            </div>
            {images.length > 0 && (
              <div className="thumbs">
                {images.map((src, i) => (
                  <div className="thumb" key={src.slice(-24) + i}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={src} alt={`截图 ${i + 1}`} />
                    <button
                      onClick={() => setImages((prev) => prev.filter((_, j) => j !== i))}
                      title="移除这张"
                    >
                      ×
                    </button>
                  </div>
                ))}
                {images.length > 1 && (
                  <button className="thumbs-clear" onClick={() => setImages([])}>
                    全部清空
                  </button>
                )}
              </div>
            )}

            <details className="fields">
              <summary>补充字段（可选，但能明显提高准确率）</summary>
              <div className="fieldgrid">
                <div>
                  <label>HTTP 状态码</label>
                  <input
                    type="number"
                    value={fields.httpStatus}
                    placeholder="502"
                    onChange={(e) => setFields({ ...fields, httpStatus: e.target.value })}
                  />
                </div>
                <div>
                  <label>模型名</label>
                  <input
                    type="text"
                    value={fields.model}
                    placeholder="seedance-1.0-pro"
                    onChange={(e) => setFields({ ...fields, model: e.target.value })}
                  />
                </div>
                <div>
                  <label>任务 ID</label>
                  <input
                    type="text"
                    value={fields.taskId}
                    placeholder="mtask_..."
                    onChange={(e) => setFields({ ...fields, taskId: e.target.value })}
                  />
                </div>
                <div>
                  <label>上游 Request id</label>
                  <input
                    type="text"
                    value={fields.requestId}
                    placeholder="有就填，这是最关键的证据"
                    onChange={(e) => setFields({ ...fields, requestId: e.target.value })}
                  />
                </div>
                <div>
                  <label>客户 / 分组</label>
                  <input
                    type="text"
                    value={fields.user}
                    placeholder="用于看范围"
                    onChange={(e) => setFields({ ...fields, user: e.target.value })}
                  />
                </div>
                <div>
                  <label>模态（不确定就留空）</label>
                  <select value={fields.modality} onChange={(e) => setFields({ ...fields, modality: e.target.value })}>
                    <option value="">自动判断</option>
                    <option value="text">文本</option>
                    <option value="image-understanding">图片理解</option>
                    <option value="image-generation">图片生成</option>
                    <option value="video-generation">视频生成</option>
                    <option value="audio">音频</option>
                  </select>
                </div>
              </div>
            </details>

            <div className="row" style={{ marginTop: 14 }}>
              <button className="primary" onClick={analyze} disabled={loading}>
                {loading ? '诊断中…' : '开始诊断'}
              </button>
              <button
                onClick={() => {
                  setText('');
                  setImages([]);
                  setFields(EMPTY_FIELDS);
                  setDiag(null);
                  setError(null);
                  setLlmError(null);
                  setMatches([]);
                  setAdopted(null);
                  setLastQuery('');
                }}
              >
                清空
              </button>
              <span className="grow" />
              <span className="muted">示例：</span>
              {SAMPLES.map((s) => (
                <button key={s.label} className="small" onClick={() => setText(s.text)}>
                  {s.label}
                </button>
              ))}
            </div>

            {error && <div className="notice danger">{error}</div>}
          </div>

          <div className="panel">
            <h2>输入什么最有价值</h2>
            <ul className="clean muted" style={{ fontSize: 13 }}>
              <li>状态码和 body 原文（不要只发「请求失败」四个字）</li>
              <li>有没有上游 Request id —— 这一条直接决定问题出在平台内还是上游</li>
              <li>请求时间、模型名、客户/分组 —— 用来判断是个例还是成批</li>
              <li>多模态问题再加一句：素材是 base64 内联、URL 还是 asset://</li>
            </ul>
          </div>
        </div>

        <div>
          {adopted && (
            <div className="notice info" style={{ marginBottom: 12 }}>
              正在看案例库里的现成结论（{adopted.title}，{adopted.createdAt.slice(0, 10)} 记录）。
              {adopted.appliesWhen ? ` 适用条件：${adopted.appliesWhen}` : ''}
              <button type="button" className="ghost small" style={{ marginLeft: 8 }} onClick={() => setAdopted(null)}>
                收起提示
              </button>
            </div>
          )}
          {matches.length > 0 && <SimilarCases matches={matches} onAdopt={adopt} />}
          {diag ? (
            <>
              <DiagnosisCard diagnosis={diag} llmError={llmError} onSaved={refreshCases} onRetest={handleRetest} />
              {retest && (
                <RetestPanel
                  before={diag}
                  after={retest.diagnosis}
                  run={retest.run}
                  request={retest.request}
                  at={retest.at}
                  onAdopt={() => {
                    setDiag(retest.diagnosis);
                    setRetest(null);
                  }}
                  onDiscard={() => setRetest(null)}
                />
              )}
            </>
          ) : (
            <div className="panel">
              <h2>诊断结果</h2>
              <div className="empty">
                贴上报错后点「开始诊断」。
                <br />
                规则命中时不会调用大模型；只有规则完全没结论时才兜底一次，且结论标为「待确认」。
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="footer">
        规则会先拆包装（502 里包着 400 时按 400 报），再看结构线索（空 code + 无上游 id），最后才做文案匹配。
        诊断完会先翻一遍案例库：有人定过同一个问题，就直接把那条结论给你，不用从头再推一遍。
        客户版话术永远不出现上游渠道名。
      </div>
    </main>
  );
}

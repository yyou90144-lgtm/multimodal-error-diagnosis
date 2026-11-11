'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import Mark from '@/components/Mark';
import {
  DEFAULT_LLM,
  LLM_STORAGE_KEY,
  clearLLM,
  hasLLM,
  loadLLM,
  saveLLM,
  toLLMOverride,
  type LLMSettings,
} from '@/lib/llmConfig';

interface TestResult {
  ok?: boolean;
  step?: string;
  error?: string;
  models?: string[];
  count?: number;
  probe?: { ok?: boolean; model?: string; ms?: number; reply?: string; status?: number; error?: string };
}

export default function SettingsPage() {
  const [form, setForm] = useState<LLMSettings>(DEFAULT_LLM);
  const [loaded, setLoaded] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [saved, setSaved] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);

  useEffect(() => {
    setForm(loadLLM());
    setLoaded(true);
  }, []);

  function set<K extends keyof LLMSettings>(k: K, v: LLMSettings[K]) {
    setForm((prev) => ({ ...prev, [k]: v }));
    setSaved(false);
  }

  function onSave() {
    saveLLM({
      baseUrl: form.baseUrl.trim() || DEFAULT_LLM.baseUrl,
      apiKey: form.apiKey.trim(),
      model: form.model.trim(),
      visionModel: form.visionModel.trim(),
    });
    setSaved(true);
    setTest(null);
  }

  function onClear() {
    if (!window.confirm('清除这台浏览器里保存的配置？之后要重新填 key 才能识别截图。')) return;
    clearLLM();
    setForm({ ...DEFAULT_LLM });
    setTest(null);
    setSaved(true);
  }

  async function onTest() {
    setTesting(true);
    setTest(null);
    try {
      const res = await fetch('/api/llm/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...toLLMOverride(form), fresh: true }),
      });
      const json = (await res.json()) as TestResult;
      setTest(json);
    } catch (e) {
      setTest({ ok: false, error: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  }

  const configured = loaded && hasLLM(form);

  return (
    <main className="shell">
      <div className="topbar">
        <h1>
          <Mark size={22} />
          配置
        </h1>
        <span className="sub">用你自己的模型 key，只存在这台浏览器</span>
        <nav>
          <Link href="/">诊断台</Link>
          <Link href="/cases">案例库</Link>
          <Link href="/test">测试台</Link>
        </nav>
      </div>

      <div className="panel">
        <div className={`notice ${configured ? 'info' : 'warn'}`}>
          {configured ? (
            <>已配置。截图会由浏览器直接发给本站的服务端，再由服务端用你的 key 转发给网关；key 不写入任何数据库或日志。</>
          ) : (
            <>
              还没有配置 key：粘贴文字仍然可以正常诊断（规则全在本地跑），只有「截图识别」和「规则没命中时的模型兜底」需要 key。
            </>
          )}
        </div>

        <div className="section" style={{ marginTop: 16 }}>
          <h3>网关</h3>
          <div className="fieldgrid">
            <label>
              <span>网关地址</span>
              <input
                value={form.baseUrl}
                onChange={(e) => set('baseUrl', e.target.value)}
                placeholder="https://api.example.com"
                spellCheck={false}
                autoComplete="off"
              />
            </label>
            <label>
              <span>API key</span>
              <div className="keyrow">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={form.apiKey}
                  onChange={(e) => set('apiKey', e.target.value)}
                  placeholder="sk-..."
                  spellCheck={false}
                  autoComplete="off"
                />
                <button type="button" className="ghost" onClick={() => setShowKey((v) => !v)}>
                  {showKey ? '隐藏' : '显示'}
                </button>
              </div>
            </label>
            <label>
              <span>文本模型（可留空自动选）</span>
              <input
                value={form.model}
                onChange={(e) => set('model', e.target.value)}
                placeholder="留空则从模型列表里自动挑"
                spellCheck={false}
                autoComplete="off"
              />
            </label>
            <label>
              <span>视觉模型（可留空自动选）</span>
              <input
                value={form.visionModel}
                onChange={(e) => set('visionModel', e.target.value)}
                placeholder="留空则自动挑一个能看图的"
                spellCheck={false}
                autoComplete="off"
              />
            </label>
          </div>
        </div>

        <div className="row" style={{ marginTop: 16 }}>
          <button type="button" className="primary" onClick={onSave}>
            保存
          </button>
          <button type="button" className="ghost" onClick={onTest} disabled={testing || !form.apiKey.trim()}>
            {testing ? '测试中…' : '测试连接'}
          </button>
          <button type="button" className="ghost" onClick={onClear}>
            清除
          </button>
          {saved && <span className="muted">已保存在这台浏览器</span>}
        </div>

        {test && (
          <div className="section" style={{ marginTop: 16 }}>
            <h3>测试结果</h3>
            {test.error && (
              <div className="notice danger">
                {test.step === 'url'
                  ? `地址没通过校验：${test.error}`
                  : test.step === 'key'
                    ? `${test.error}，先在上面填一个再测试。`
                    : `出错：${test.error}`}
              </div>
            )}
            {!test.error && (
              <>
                <div className="notice info">连接成功，网关返回 {test.count} 个模型。</div>
                {test.models && test.models.length > 0 && (
                  <div className="chips" style={{ marginTop: 8 }}>
                    {test.models.map((m) => (
                      <span className="chip" key={m}>
                        {m}
                        <button type="button" className="chipbtn" onClick={() => set('model', m)} title="设为文本模型">
                          文
                        </button>
                        <button type="button" className="chipbtn" onClick={() => set('visionModel', m)} title="设为视觉模型">
                          图
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                {test.probe && (
                  <div className={`notice ${test.probe.ok ? 'info' : 'warn'}`} style={{ marginTop: 8 }}>
                    {test.probe.ok
                      ? `模型 ${test.probe.model} 调用正常（${test.probe.ms}ms）。`
                      : `模型 ${test.probe.model} 调用失败：${test.probe.error || `HTTP ${test.probe.status}`}`}
                  </div>
                )}
                {!test.probe && <div className="muted" style={{ marginTop: 8 }}>填一个模型名（或从上面点「文 / 图」）再点测试，可以顺便确认这个模型真能调用。</div>}
              </>
            )}
          </div>
        )}

        <div className="section" style={{ marginTop: 16 }}>
          <h3>说明</h3>
          <ul className="tips">
            <li>key 存在浏览器 localStorage（键名 <code>{LLM_STORAGE_KEY}</code>），换浏览器或清缓存就没了，需要重填。</li>
            <li>只允许 https 的网关地址，且不能指向本机/内网——防止有人把这个站当跳板去访问内网。</li>
            <li>同一台电脑上共用浏览器的人能看到这个 key，公用电脑用完请点「清除」。</li>
            <li>不填模型名时，服务端会问网关要模型列表自己挑：文本用第一个，视觉优先非 mini/flash 的。</li>
          </ul>
        </div>
      </div>
    </main>
  );
}

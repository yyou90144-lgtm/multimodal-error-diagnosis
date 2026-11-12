# 多模态报错诊断台

把「客户发来一张报错截图 / 一段报错文本」变成一张可以直接回给客户的诊断卡：定性、证据、已排除项、下一步对照实验、客户版话术、内部记录。规则匹配不调大模型，模型只做两件事——截图识别字段、规则未命中时给一次兜底建议——所以日常查询是零成本、可离线复现的。

面向的不只是视频：文本、图片理解、图片生成、视频生成、音频、文档都按同一套位置层 + 责任层来定位。

诊断卡的第三个 tab 是「复现」：把这次失败还原成一个最小可复现请求，出 curl / Python 两版，请求体可以直接改、改完实时重算。原文里如果有客户端当时发的请求体，会优先原样还原；没有才按模态给模板。

想直接在平台上发一次，用 `/test` 测试台：选场景（文本 / 图片理解 / 图片生成 / 视频生成 / 语音）→ 改请求体 → 发送 → 看状态码、耗时、Request id、响应原文 → 一键「用这段响应去排查」。请求从服务端发出（绕开浏览器 CORS，key 不出现在页面网络请求里），每次都是真实调用、会花额度。

站点是给多个人用的：模型 key 由每个使用者在 `/settings` 页自己填，存在他自己浏览器的 localStorage 里，随请求带给服务端转发，服务器不保存。所以部署一份，别人拿自己的 key 就能用。

线上地址：<https://multimodal-error-diagnosis.vercel.app>（Vercel 构建，Supabase 存云端案例库）
源码仓库：<https://github.com/yyou90144-lgtm/multimodal-error-diagnosis>

## 快速开始

```bash
npm install
npm run dev                    # http://localhost:3000 → 右上角「配置」填 key
```

不填 key 也能跑：纯文本诊断完全不依赖任何外部服务，案例库自动降级到浏览器 localStorage。

## 配置（`/settings`）

给不是你的使用者用的，所以配置放在网页里，不放在 Vercel 环境变量里：

| 项 | 说明 |
| --- | --- |
| 网关地址 | 必须 https，不能指向本机/内网（服务端会拿它发请求，防 SSRF） |
| API key | 存在浏览器，随请求带给服务端，用完即弃 |
| 文本模型 / 视觉模型 | 可留空，自动问网关 `/v1/models` 挑（视觉优先非 mini/flash） |
| 测试连接 | 列模型 + 可选发一次 8 token 的探活，确认模型真能调用 |

同一台电脑共用浏览器的人能看到这个 key，公用机器用完点「清除」。

## 环境变量（可选，只做兜底）

网关上如果有一个人人都能用的 key，可以配在服务端做兜底：使用者自己填了就用他的，没填用环境变量里的。不配也完全正常。

| 变量 | 作用 | 不填的后果 |
| --- | --- | --- |
| `LLM_BASE_URL` | OpenAI 兼容网关地址，默认 `https://api.naoshengyun.com` | 用默认值 |
| `LLM_API_KEY` | 服务端兜底 key（在配置页留空时才用） | 使用者必须自己填 key |
| `LLM_MODEL` | 文本模型 | 留空时自动问网关 `/v1/models` 挑一个 |
| `LLM_VISION_MODEL` | 视觉模型，用于识别报错截图 | 留空时自动挑视觉模型（优先非 mini/flash） |
| `SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_URL` | Supabase 项目地址 | 案例库只存本地 |
| `SUPABASE_SERVICE_ROLE_KEY` | 服务端写入用 | —— |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 浏览器只读用 | —— |

## 它是怎么判的

**位置层**（错在链路的哪一段，10 个）：入站校验 → 鉴权与额度 → 路由与模型映射 → 参数映射与转译 → 素材前置处理 → 上游提交 → 上游执行 → 回传与组装 → 流式转发 → 链路/网络。

**责任层**（该谁改，8 个）：客户参数、客户素材、平台代码、平台文案、上游、链路、双方、待确认。

**置信度**：`strong` 可直接下定论；`medium` 要补一句「待确认」；`pending` 只给方向和下一步。规则里写死了每条规则的确定性等级，`compose` 取最高分命中项的等级，证据不足时强制降级。

**多模态的关键判断**：`code` 为空、`message` 是「Video task failed」这类通用文案、没有上游 Request id、但有任务 ID —— 说明请求根本没到上游，故障在平台前置环节（下载 / 探测 / 审核 / 转码 / 能力开关 / 代码兜底分支）。这种情况只写「平台前置环节 + 待确认」，不直接认「不是内容审核」，因为本地抽帧送审同样不产生上游请求。

### 输出里为什么有「已排除」

排查最贵的不是找到原因，是反复怀疑已经排除过的东西。诊断卡固定带一节「已排除」，每条都写清是靠什么证据排除的（有上游 Request id → 请求没到上游；状态码 < 500 → 不是上游 5xx；401 → 不是额度不足……）。

### 红线

客户版话术会过一遍 `redline.ts`：把「上游 / 渠道 / 账号池 / LiteVar / Ark / 火山 / 字节 / 豆包」替换成「服务提供方」，把「肯定是 / 100% / 保证 / 不是我们的问题」这类不可撤回的说法改软，`pending` 状态禁止出现「已确认 / 根因是」。内部记录不过滤，渠道名照常保留——排查要能对上账。

## 规则怎么维护

全部规则在 `src/lib/rules.json`，54 条，分七组：通用、文本、图片、视频、音频、转译、异步任务。加一条规则最少要写这些字段：

```jsonc
{
  "id": "txt-xxx",                    // 唯一，稳定，别改
  "group": "文本",
  "title": "一句话结论",
  "priority": 90,                     // 分数，越高越优先；通用兜底给低分（20~40）
  "determinism": "strong",            // strong / medium / weak / pending
  "when": { "all": ["关键词"], "any": ["...", "..."], "none": ["排除词"], "regex": "可选正则" },
  "positionLayer": "参数映射与转译",
  "responsibilityLayer": "客户参数",
  "cause": "内部看的完整因果链",
  "customerCause": "客户能听懂的一句话原因",
  "customerFix": "客户该怎么做（命令、代码、控制台路径）",
  "internalAction": "内部还要查什么",
  "excluded": ["这条能顺带排除什么"],
  "next": [{ "action": "对照实验", "ifSuccess": "说明什么", "ifFail": "说明什么" }],
  "pending": ["还缺什么证据"]
}
```

匹配前文本会归一化（剥 base64、URL、request_id、UUID、时间戳、终端色码），关键词比对时两边都去掉引号——否则原文里的 `'temperature'` 和规则里的 `temperature` 对不上，这类「时灵时不灵」很难查。

改完规则跑回归：

```bash
npm test          # 9 条历史样本，覆盖转译 502 / 参数 400 / 包装 502 / 503 / 流式中断 / 缺 model / 413 / 非 JSON 包 502 / 空 code
npm run test:e2e  # 直接调 route handler + 渲染组件，不需要起服务器
```

## 案例库

前端「存入案例库」会双写：先写 localStorage（一定能成），再 POST `/api/cases` 写 Supabase（没配就静默降级）。`/cases` 页合并两边数据，按时间倒序，可按关键词和模态筛选。

### 案例直答：同一个人问第二次，不该再推断一遍

这是给内部用的主路径：一线同事贴上报错，**先看库里有没有现成结论**，规则诊断排在它后面。

- 每次诊断完会自动检索案例库（`src/lib/caseMatch.ts`），打分依据是「错误码相同 > 报错原文重合 > 状态码/模型相同 > 标签命中」，模态不同和「结论已被推翻」会显著降权；
- 相似度 ≥62 显示为「高度相似」，把旧结论放在最上面，可一键采纳；38–62 只作提示，不顶替本次诊断；
- 存案例时可以补三项，专门给后来的人看：
  - **适用条件**：什么情况下这个结论成立（防止被生搬硬套）；
  - **记录人**：结论是谁定的，方便追问；
  - **结论状态**：已确认 / 草稿 / 已推翻——被推翻的案例仍可搜到，但会降权并标注，避免同一个坑踩两次。
- 这条路径**不需要任何模型 key**：检索是纯本地的确定性计算，答得快、结果稳定、可回归。

案例元信息存在 `diagnosis` 这个 jsonb 字段里（`caseMeta`），所以不用改表结构、不用跑迁移。

### 内置案例：Sub2 平台 12 个真实案例

`src/lib/seedCases.json` 里预置了 12 个来自真实排查记录的案例（`ERR-001` ~ `ERR-012`），开箱即搜，不占 Supabase 空间：

| 编号 | 一句话 | 定性 |
| --- | --- | --- |
| ERR-001 | `gpt-5.4` / `codex-auto-review` 稳定 502，换 Key 仍复现 | 上游执行 / 上游 |
| ERR-002 | 「请求模型不属于该分组所在平台」其实是端点用错了 | 入站校验 / 客户参数 |
| ERR-003 | 同一模型在两把 Key 上一个 502 一个 200 | 路由映射 / 待确认 |
| ERR-004 | 上游容量降载：全零 usage + 客户端断开 | 流式转发 / 上游 |
| ERR-005 | `count_tokens` 400「参数解析失败」真因是账号凭据失效 | 上游执行 / 上游 |
| ERR-006 | `anthropic-beta` 透传 Bedrock 触发 400 | 上游提交 / 平台代码 |
| ERR-007 | `thinking.type=disabled` 触发 AMRF 枚举 400 | 参数转译 / 双方 |
| ERR-008 | Claude 5.5 / GPT-6 参数契约偏差 | 参数转译 / 双方 |
| ERR-009 | 真人认证会话稳定 502 | 上游提交 / 待确认 |
| ERR-010 | 视频任务只回 `[VIDEO_TASK_FAILED]`，换 Key 能成功 | 素材前置 / 待确认 |
| ERR-011 | Kiro 上游内容过滤拒绝 | 上游执行 / 上游 |
| ERR-012 | 流式重复 `message_start` | 流式转发 / 待确认 |

两条规则：

1. **标题、位置层、责任层、置信度是人工定的**，来自当时的判断，不随规则变化；
2. **证据和话术由当前规则重新生成**——规则修好了，历史案例的卡片会跟着变好；卡片顶上会提示「这是历史归档案例」，对外前请对照案例备注。

种子数据只读：`/cases` 页不给它「删除」按钮，也不会写进 Supabase。


Supabase 建表：把 `supabase/schema.sql` 贴进 SQL Editor 跑一遍即可，里面已经建了 `diagnosis_cases` 表、三个索引和 anon 读/写策略。

> ⚠️ 上线前必改：schema 里的 anon 写策略等于「拿到 anon key 的人都能写」。如果案例里会出现客户名、请求体、账号信息，请改成 service_role + 服务端鉴权，并关掉 anon 的 insert 策略。

## 复测：把「猜」变成「试」

诊断卡里有「复现」页，除了抄 curl/Python，还能原地复测：

1. 填一个**能调这个接口的 key**（和 `/settings` 里的模型 key 分开存——排障对象和诊断用的模型通常不是同一个渠道；勾了「记住到这台浏览器」才会留，24 小时不用重填）；
2. 点「直接复测」，服务端按 `path` 把 body 打出去，只允许 https、只允许 JSON、路径不能跨域；
3. 拿到的响应（状态码、耗时、Content-Type、Request id、原文）会**自动重新走一遍诊断**，在原卡下面出「复测结果」对比块。

对比块并排看六项：状态码 / 错误码 / 上游 Request id / 位置层 / 责任层 / 置信度，变化的行高亮。它给的是判断，不是数字堆砌：

- 复测**拿到了** Request id → 请求确实到了上游，之前「平台前置环节」的怀疑可以排除；
- 复测前后都**没有** Request id → 失败点在请求提交给上游之前，排查顺序是 本地审核 → 素材探测/转码 → 能力开关 → 上游提交；
- 完全一致 → 稳定复现，不是偶发，别按「再试一次」打发客户。

「以复测结果为准」用新结论替换原卡，「丢弃复测结果」回到原结论——原来那张卡不会丢。

## 测试台（`/test`）

五个场景预设（文本 / 看图 / 图片生成 / 视频 / 音频），改模型 ID 会同步进 body，可以手改 JSON，「发送请求」后能一键「用这段响应去排查」。

输入、模型、body 和**上次的响应**都会存成本机草稿（24 小时），误点离开或刷新页面回来还是原样；顶部会写「已恢复 X 的草稿」，并给一个「清掉这份草稿」。草稿只在这台浏览器里，不会上传。

> 测试台每次都打真实接口、花真实额度，不是 mock。

## 部署到 Vercel

1. 推到 GitHub，Vercel 里 Import 这个仓库（Root Directory 选 `web/` 如果你把仓库根放在上一层）。
2. Environment Variables 里填 Supabase 那几项（模型 key 不用填，使用者自己在 `/settings` 里填）。
3. Deploy。构建命令默认 `next build` 就行。

只给内部几个人用、不想让每个人各填一个 key 时，再把 `LLM_API_KEY` 配上做兜底；配置页里留空的人会用它。

截图走的是 data URL，Vercel 请求体上限 4.5MB，前端已经自动把长边压到 1600、JPEG 0.85；再大的图请让用户直接粘文字。

一次最多 6 张截图（总大小约 3.7MB 上限），多张会一起送进视觉模型当成同一条线索合并抽取，字段冲突写进 `notes`。多张图如果是**不同的报错**，请分几次诊断——合并会得到一张混合卡片。

## 已知限制

- **只看输入，不看后台**。没有接调用日志/上游回执，所以「无上游痕迹」只能判到「平台前置环节、待确认」，判不到具体是哪一步拦截的。想再进一步，需要给诊断台接一个只读查日志的接口。
- **截图需要 key**。没配 key 时截图读不出任何字段，诊断台会直接告诉你「图里的模型名/任务号没被读出来」，并建议手填补充字段——不会假装看过图。
- **OCR 只补空缺**。文字里已经抽到的字段、使用者手填的字段，优先级都高于截图识别，避免图里一个模糊的数字把正确模型名挤掉。
- **测试台是真花钱的**。每次「发送请求」都是一次真实上游调用，不是 mock。
- **规则没命中才调模型**，且模型结论一律标 `pending`、写「（模型建议，待确认）」，不覆盖规则。
- 本机沙箱里 `next dev` / `next build` 会因子进程管道被拦而失败，所以另给了 `npm run dev:sandbox`（进程内起 dev server）。正常机器/Vercel 上用标准命令即可。

## 在这台机器上跑（沙箱受限，非标准命令）

```powershell
# 依赖（沙箱里必须禁用 postinstall 脚本，npm.ps1 还会被执行策略拦）
& "C:\Program Files\nodejs\npm.cmd" install --ignore-scripts --no-audit --no-fund

# 类型检查 / 回归 / 端到端
node node_modules\typescript\bin\tsc --noEmit
node node_modules\typescript\bin\tsc -p tsconfig.test.json; node .test-dist\scripts\regression.js
node node_modules\typescript\bin\tsc -p tsconfig.e2e.json; node scripts/run-e2e.js

# 生产构建（必须开 worker_threads，否则 Next 会 fork 子进程被拦成 EPERM）
$env:SKIP_TYPECHECK="1"; $env:NEXT_WORKER_THREADS="1"
node node_modules\next\dist\bin\next build
node node_modules\next\dist\bin\next start -p 3417
```

`SKIP_TYPECHECK=1` 只影响本机构建（类型由 `tsc --noEmit` 单独保证）；`NEXT_WORKER_THREADS=1` 只在构建时要，运行时不需要。两者都不设时，Vercel 走的是默认配置。

## 目录

```
src/lib/rules.json   规则库（唯一需要经常改的文件）
src/lib/extract.ts   从文本/JSON 里抽字段
src/lib/match.ts     规则匹配与打分
src/lib/clues.ts     结构线索（无上游痕迹、4xx 被包成 5xx、部分成功……）
src/lib/compose.ts   把命中项组装成诊断卡（证据/已排除/下一步/范围提示/话术）
src/lib/redline.ts   客户版话术红线
src/lib/diagnose.ts  编排：抽取 → 匹配 → 线索 → 组装 → 可选模型兜底
src/lib/llm.ts       服务端代理模型（截图识别 + 未命中兜底），支持请求级 override
src/lib/llmConfig.ts 浏览器端配置读写（localStorage）
src/lib/net.ts       网关地址校验（只允许 https，挡内网/本机）
src/app/api/*        三个接口：/api/analyze、/api/cases、/api/llm/test
src/app/settings/    配置页（网关 / key / 模型 / 测通）
```

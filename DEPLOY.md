# 部署到 Vercel + 连接 Supabase

从零到线上的完整流程，大约 15 分钟。仓库：`https://github.com/yyou90144-lgtm/multimodal-error-diagnosis`

---

## 0. 前置

- 一个 GitHub 账号（代码已经推上去了）
- 一个 Vercel 账号（用 GitHub 登录）
- 一个 Supabase 账号（用 GitHub 登录）

本地只需要 Node 20.9+（Vercel 默认满足），不用装数据库。

---

## 1. 建 Supabase 项目

1. 打开 https://supabase.com/dashboard → **New project**
2. 选组织（没有就新建一个）
3. 填：
   - **Name**：`diagnosis`
   - **Database Password**：生成一个强口令，**存进密码管理器**（后面改表结构要用）
   - **Region**：`Asia-Pacific` 区的东京或新加坡（离用户最近）
4. 点 **Create new project**，等 1–2 分钟初始化

---

## 2. 建表（这一步不做，案例只会存在浏览器里）

1. 项目左侧 **SQL Editor** → **New query**
2. 把仓库里的 `supabase/schema.sql` **整段**粘进去（不是粘路径）
3. 点 **Run**，看到 `Success. No rows returned` 即可

验证：

- **Table Editor** 里能看到 `diagnosis_cases` 表
- 或跑一句 `select count(*) from public.diagnosis_cases;` 返回 0

> ⚠️ 两个必踩的坑
> - **Settings → API → `Automatically expose new tables` 必须保持开启**，关掉会变成 `permission denied for table diagnosis_cases`
> - 别把 `supabase/schema.sql` 这个**路径**粘进 SQL Editor（我们踩过），要粘文件内容

---

## 3. 取连接凭据

**Project Settings → API**，复制三个值：

| 名称 | 位置 | 用途 |
|---|---|---|
| Project URL | `https://xxxx.supabase.co` | `SUPABASE_URL` |
| `service_role` secret | 标着 secret 的那把 | `SUPABASE_SERVICE_ROLE_KEY`（推荐，服务端用） |
| `anon` public | 标着 public 的那把 | `NEXT_PUBLIC_SUPABASE_ANON_KEY`（备选） |

> `service_role` 拥有全部权限，**只能放服务端环境变量，绝不能加 `NEXT_PUBLIC_` 前缀**。

---

## 4. 在 Vercel 导入仓库

1. https://vercel.com/new → **Import Git Repository** → 授权后选 `multimodal-error-diagnosis`
2. 配置页保持默认：
   - **Framework Preset**：`Next.js`（自动识别）
   - **Root Directory**：`./`（`package.json` 就在仓库根，不要填 `web`）
   - **Build Command**：`next build`
   - **Install Command**：`npm install`
   - **Node.js Version**：默认即可（20/22 都行）

> 不要在这里设 `SKIP_TYPECHECK` 或 `NEXT_WORKER_THREADS`——那是本机沙箱里绕过限制用的，Vercel 上要保持默认，类型检查才会真正执行。

---

## 5. 配环境变量

同一页展开 **Environment Variables**，逐条添加（Production / Preview / Development 全勾）：

```
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY=eyJhbGciOi...（第 3 步的 secret）
```

可选（不配也能跑，纯文本诊断不需要模型）：

```
LLM_BASE_URL=https://api.naoshengyun.com
LLM_API_KEY=
LLM_MODEL=
LLM_VISION_MODEL=
```

也可以只填前两个，模型 key 让使用者在网页 **配置** 页自己填（存在各自浏览器，服务端不留）。

---

## 6. 部署

点 **Deploy**，等 1–2 分钟。成功后拿到域名：

```
https://<project-name>.vercel.app
```

之后每次 `git push origin main` 会自动重新部署。

---

## 7. 线上自检（三条）

```bash
# ① 页面通
curl -I https://<domain>/            # 200
curl -I https://<domain>/cases       # 200

# ② 数据库通了
curl https://<domain>/api/cases
# 期望：{"ok":true,"storage":"supabase","cases":[...]}

# ③ 诊断通
curl -X POST https://<domain>/api/analyze \
  -H 'Content-Type: application/json' \
  -d '{"text":"{\"error\":{\"message\":\"temperature does not support 0\"}}"}' \
  | head -c 300
# 期望：参数映射与转译 / 客户参数 / strong
```

再打开网页：粘一段报错 → 出诊断卡 → 点「存入案例库」→ 刷新 `/cases` 还能看到 → Supabase **Table Editor** 里多一行。

---

## 8. 常见故障对照

| 现象 | 原因 | 处理 |
|---|---|---|
| `/api/cases` 返回 `"storage":"local"` + `Could not find the table 'public.diagnosis_cases'` | schema.sql 没执行 | 回到第 2 步 |
| `permission denied for table diagnosis_cases` | `Automatically expose new tables` 被关了 | Settings → API 打开 |
| 部署状态 `failure: Deployment was blocked` | Vercel 偶发并发阻塞 | 空提交重推一次：`git commit --allow-empty -m redeploy && git push` |
| 构建报 TypeScript 错 | 本地用 `SKIP_TYPECHECK` 蒙过去了 | 本地 `npm run typecheck` 修到通过 |
| `/api/analyze` 返回 `llmError` | 没配模型 key（预期行为） | 纯文本诊断不受影响；要截图识别就去配置页填 key |
| 想换数据库 | 用的是 `@supabase/supabase-js`，没有 ORM | 改 `src/lib/supabase.ts` 与 `src/app/api/cases/route.ts` |

---

## 9. 上线前建议做的三件事

1. **给写接口加口令门**：现在 RLS 是 anon 可读可写，拿到域名的人都能插案例
2. **加「导出全部案例 JSON」**：Supabase 免费版**没有自动备份**，误删只能手救
3. **给案例里可能出现的客户信息分级**：有敏感信息就把策略改成 `service_role` + 服务端鉴权

---

## 10. 本地开发（可选）

```bash
git clone https://github.com/yyou90144-lgtm/multimodal-error-diagnosis.git
cd multimodal-error-diagnosis
npm install
cp .env.example .env.local     # 填上 Supabase / 模型配置
npm run dev                    # http://localhost:3000
npm test                       # 规则回归 + 种子案例 + 复测
```

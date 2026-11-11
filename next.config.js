/** @type {import('next').NextConfig} */
const nextConfig = {
  /**
   * 本机（DSH 沙箱）里 Next 的类型检查会用子进程 + 管道，被沙箱拦成 spawn EPERM。
   * 所以本地构建用 SKIP_TYPECHECK=1 跳过（类型由 `tsc --noEmit` 单独保证），
   * Vercel / CI 上默认仍然做完整类型检查。
   *
   * 这里用 next.config.js 而不是 next.config.ts：Next 16 装载 .ts 配置要起子进程转译，
   * 沙箱下会直接 EPERM；.js 无需转译，Vercel 上行为一致。
   */
  typescript: { ignoreBuildErrors: process.env.SKIP_TYPECHECK === '1' },

  /**
   * Next 16 默认用 TypeScript CLI 子进程来解析 tsconfig（--showConfig），
   * 沙箱下必然 EPERM。改成用 TypeScript 的进程内 API 解析，结果等价。
   */
  experimental: {
    useTypeScriptCli: false,
    // 本机沙箱只允许 worker_threads，不允许 fork 子进程；Vercel 上保持默认（不开）
    workerThreads: process.env.NEXT_WORKER_THREADS === '1',
  },
};

module.exports = nextConfig;

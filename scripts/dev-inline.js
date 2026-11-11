// 本机沙箱里 `next dev` 会 fork 子进程（IPC 管道被拦成 spawn EPERM），
// 这里跳过 CLI 包装层，直接在进程内启动 Next dev server。
const path = require('path');

const dir = path.resolve(__dirname, '..');
const port = Number(process.env.PORT || 3417);
const hostname = process.env.HOSTNAME || '127.0.0.1';

if (process.env.TRACE_SPAWN === '1') {
  const cp = require('child_process');
  for (const fn of ['spawn', 'fork', 'execFile', 'exec']) {
    const orig = cp[fn];
    cp[fn] = function (...args) {
      console.error(`[spawn-trace] ${fn} ${typeof args[0] === 'string' ? args[0] : JSON.stringify(args[0])}`);
      console.error(new Error('trace').stack.split('\n').slice(2, 8).join('\n'));
      return orig.apply(this, args);
    };
  }
}

process.env.NODE_ENV = 'development';
process.env.__NEXT_DEV_SERVER = '1';
process.env.NEXT_PRIVATE_WORKER = '1';
process.env.NEXT_PRIVATE_START_TIME = String(Date.now());
process.env.PORT = String(port);

const { startServer } = require('next/dist/server/lib/start-server');

startServer({ dir, port, hostname, isDev: true, allowRetry: false })
  .then((r) => {
    console.log(`READY http://${hostname}:${port} distDir=${r && r.distDir}`);
  })
  .catch((e) => {
    console.error('START FAILED', e && e.stack ? e.stack : e);
    process.exit(1);
  });

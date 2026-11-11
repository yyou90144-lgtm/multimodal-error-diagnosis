// e2e 运行器：注册 "@/..." 别名（tsc 不重写路径别名），再加载编译产物。
const path = require('path');
const Module = require('module');

const distRoot = path.resolve(__dirname, '..', '.e2e-dist');
const originalResolve = Module._resolveFilename;

Module._resolveFilename = function (request, parent, isMain, options) {
  if (typeof request === 'string' && request.startsWith('@/')) {
    request = path.join(distRoot, 'src', request.slice(2));
  }
  return originalResolve.call(this, request, parent, isMain, options);
};

require(path.join(distRoot, 'scripts', 'e2e.js'));

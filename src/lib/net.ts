/**
 * 使用者可以在「配置」页自己填网关地址，服务端会拿它去发请求。
 * 这意味着浏览器能把服务器当代理打任意地址（SSRF），所以这里做最小校验：
 * 只允许 https、不许指向内网/本机、不许带账号密码。
 * 够挡住「顺手探测内网」这类误用，不是完整的安全边界。
 */
export type BaseUrlCheck = { ok: true; url: string } | { ok: false; error: string };

const PRIVATE_IPV4 =
  /^(0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;

export function checkBaseUrl(raw: string): BaseUrlCheck {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { ok: false, error: '地址不能为空' };

  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return { ok: false, error: '不是合法 URL，示例：https://api.example.com' };
  }

  if (u.protocol !== 'https:') return { ok: false, error: '只支持 https 地址' };
  if (u.username || u.password) return { ok: false, error: '地址里不要带账号密码，key 请单独填' };
  if (u.search || u.hash) return { ok: false, error: '地址里不要带查询参数' };

  const host = u.hostname.toLowerCase();
  if (!host) return { ok: false, error: '地址缺少域名' };
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, error: '不能指向本机或内网域名' };
  }
  if (PRIVATE_IPV4.test(host)) return { ok: false, error: '不能指向内网 IP' };
  if (host.includes(':')) {
    // IPv6 字面量：只挡回环/链路本地/唯一本地地址
    if (/^\[?::1\]?$/.test(host) || /^\[?(fc|fd|fe80)/.test(host)) {
      return { ok: false, error: '不能指向内网 IPv6' };
    }
  }

  const path = u.pathname.replace(/\/+$/, '');
  return { ok: true, url: `${u.origin}${path}` };
}

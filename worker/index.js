// Cloudflare Worker: serves the static site, plus GET /i -> the one-paste installer for a stack.
// Usage shown on pipelinepass.com: curl -fsSL "https://pipelinepass.com/i?ci=github&lang=python" | bash
import K from '../lib/gen.mjs';

const TEXT = ['ci', 'lang', 'registry', 'deploy', 'envs', 'app', 'port', 'branch', 'namespace', 'start', 'host'];
const BOOL = ['scan', 'lint', 'postgres', 'redis', 'ingress', 'hpa'];

export function config(q) {
  const cfg = {};
  for (const k of TEXT) if (q.has(k)) cfg[k] = q.get(k).slice(0, 200);
  for (const k of BOOL) if (q.has(k)) cfg[k] = q.get(k) === '1';
  return cfg;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/i' && (request.method === 'GET' || request.method === 'HEAD')) {
      return new Response(K.install(K.generate(config(url.searchParams))), {
        headers: { 'content-type': 'text/x-shellscript; charset=utf-8', 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff' }
      });
    }
    return env.ASSETS.fetch(request);
  }
};

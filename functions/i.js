// GET /i?ci=github&lang=python&deploy=helm&...  ->  the one-paste installer for that stack.
// Usage shown on pipelinepass.com: curl -fsSL "https://pipelinepass.com/i?..." | bash
import K from '../lib/gen.mjs';

const TEXT = ['ci', 'lang', 'registry', 'deploy', 'envs', 'app', 'port', 'branch', 'namespace', 'start', 'host'];
const BOOL = ['scan', 'lint', 'postgres', 'redis', 'ingress', 'hpa'];

export function config(q) {
  const cfg = {};
  for (const k of TEXT) if (q.has(k)) cfg[k] = q.get(k).slice(0, 200);
  for (const k of BOOL) if (q.has(k)) cfg[k] = q.get(k) === '1';
  return cfg;
}

export async function onRequestGet({ request }) {
  const q = new URL(request.url).searchParams;
  const body = K.install(K.generate(config(q)));
  return new Response(body, {
    headers: {
      'content-type': 'text/x-shellscript; charset=utf-8',
      'cache-control': 'public, max-age=300',
      'x-content-type-options': 'nosniff'
    }
  });
}

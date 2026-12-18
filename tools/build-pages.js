// Writes one static page per error in errors.js, an index of them, and sitemap.xml.
// Run from the repo root: node tools/build-pages.js
const fs = require('fs'), path = require('path');
const { ERRORS } = require('../errors.js');
const ROOT = path.join(__dirname, '..');
const SITE = 'https://pipelinepass.com';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const css = `:root{color-scheme:dark;--bg:#0d1116;--panel:#121820;--line:#263342;--ink:#eef3f8;--mute:#92a2b3;--red:#e8251a;--acc:#22c55e;--code:#0a0e12;--codeink:#e3e7ea}
body{background:linear-gradient(180deg,#0f151c,#0d1116 400px)!important}
*{box-sizing:border-box;min-width:0}body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.6 Inter,system-ui,sans-serif}
a{color:var(--ink)}.wrap{max-width:860px;margin:0 auto;padding:0 20px}
header{background:var(--panel);border-bottom:1px solid var(--line)}header .wrap{display:flex;align-items:center;gap:16px;min-height:60px}
.logo{display:flex;align-items:center;gap:10px;font:700 20px "Inter Tight",Inter,sans-serif;text-decoration:none}
header nav{margin-left:auto;display:flex;gap:18px;font-weight:500;font-size:15px}header nav a{text-decoration:none}
main{padding:36px 0 56px}.w{font-size:13px;font-weight:600;color:var(--red)}
h1{font:600 clamp(22px,3.2vw,30px)/1.3 "JetBrains Mono",ui-monospace,monospace;margin:6px 0 20px;overflow-wrap:anywhere}
h2{font:700 22px/1.2 "Inter Tight",Inter,sans-serif;margin:28px 0 8px}
pre{background:var(--code);color:var(--codeink);padding:10px 12px;overflow-x:auto;font:14px/1.5 "JetBrains Mono",ui-monospace,monospace}
.ok{margin-top:24px;padding:14px 16px;border:1px solid var(--line);border-left:4px solid var(--red);background:var(--panel)}
.cta{display:inline-block;margin-top:14px;padding:12px 18px;background:var(--red);color:#fff;font-weight:600;text-decoration:none}
ul.list{padding-left:20px}ul.list li{margin:6px 0}ul.list a{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:15px}
footer{background:var(--panel);border-top:1px solid var(--line);padding:20px 0;font-size:14px;color:var(--mute)}
@media(max-width:560px){header nav a:not(:first-child){display:none}}`;

const logo = '<svg width="32" height="34" viewBox="0 0 32 34" aria-hidden="true"><defs><linearGradient id="pp-l" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b3170e"/><stop offset="1" stop-color="#7a0e08"/></linearGradient><linearGradient id="pp-r" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff5f4f"/><stop offset="1" stop-color="#e8251a"/></linearGradient><linearGradient id="pp-t" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#ff7d70"/><stop offset="1" stop-color="#ffb0a7"/></linearGradient><radialGradient id="pp-s"><stop offset="0" stop-color="#000" stop-opacity=".35"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient></defs><ellipse cx="16" cy="31" rx="13" ry="2.6" fill="url(#pp-s)"/><polygon points="16,2 29,9 16,16 3,9" fill="url(#pp-t)"/><polygon points="3,9 16,16 16,30 3,23" fill="url(#pp-l)"/><polygon points="16,16 29,9 29,23 16,30" fill="url(#pp-r)"/><path d="M16,16 16,30" stroke="#5c0a06" stroke-opacity=".35" stroke-width=".8"/><g transform="matrix(1.3,0.7,0,1,3,9)"><path d="M2.6 11.2 V2.8 H5.2 a2.4 2.4 0 0 1 0 4.8 H2.6" fill="none" stroke="#fff" stroke-width="1.9" stroke-linejoin="round"/></g><path d="M18.4,20.4 21.3,23.5 26.6,15" fill="none" stroke="#0b0d0e" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function page({ title, desc, url, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="article">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${SITE}/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.ico?v=2" sizes="48x48">
<link rel="icon" href="/favicon.svg?v=2" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png?v=2" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=2">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@700&family=Inter:wght@400;600&family=JetBrains+Mono:wght@400;600&display=swap">
<style>${css}</style>
</head>
<body>
<header><div class="wrap"><a class="logo" href="/">${logo}<span>Pipeline<b style="color:var(--red)">Pass</b></span></a><nav><a href="/#generator">Generator</a><a href="/errors/">All errors</a></nav></div></header>
<main><div class="wrap">
${body}
</div></main>
<footer><div class="wrap">PipelinePass is in beta. Hit an error that isn't here? <a href="https://github.com/D4LL457297/pipelinepass/issues">Open an issue on GitHub</a>.</div></footer>
</body>
</html>
`;
}

const fixHtml = e => e.fix.map(l => l.startsWith('$ ') ? `<pre>${esc(l.slice(2))}</pre>` : `<p>${esc(l)}</p>`).join('\n');
fs.mkdirSync(path.join(ROOT, 'errors'), { recursive: true });

for (const e of ERRORS) {
  const others = ERRORS.filter(x => x.slug !== e.slug && x.where === e.where).slice(0, 4);
  const body = `<div class="w">${esc(e.where)}</div>
<h1>${esc(e.title)}</h1>
<h2>Why it happens</h2>
<p>${esc(e.cause)}</p>
<h2>How to fix it</h2>
${fixHtml(e)}
<div class="ok">${e.handled
    ? '<strong>Pipelines generated by PipelinePass already avoid this.</strong> Pick your CI platform, language and deploy target and get files with this and the other classic first-run failures handled.'
    : '<strong>Setting up a new pipeline?</strong> PipelinePass generates the CI file, Dockerfile and Helm chart with the classic first-run failures handled, plus a checklist of what to configure first.'}
<br><a class="cta" href="/#generator">Generate a pipeline</a></div>
${others.length ? `<h2>Related errors</h2><ul class="list">${others.map(o => `<li><a href="/errors/${o.slug}">${esc(o.title)}</a></li>`).join('')}</ul>` : ''}`;
  fs.writeFileSync(path.join(ROOT, 'errors', e.slug + '.html'), page({
    title: e.title + ' – cause and fix',
    desc: (e.cause.length > 155 ? e.cause.slice(0, 152) + '…' : e.cause),
    url: `${SITE}/errors/${e.slug}`,
    body
  }));
}

const groups = {};
for (const e of ERRORS) (groups[e.where] = groups[e.where] || []).push(e);
fs.writeFileSync(path.join(ROOT, 'errors', 'index.html'), page({
  title: 'CI/CD and Kubernetes errors: causes and fixes – PipelinePass',
  desc: 'Common GitLab CI, GitHub Actions, Jenkins, Bitbucket, Docker, Helm and Kubernetes errors, why they happen and exactly how to fix them.',
  url: `${SITE}/errors/`,
  body: `<h1 style="font-family:'Inter Tight',Inter,sans-serif;font-weight:700;font-size:clamp(30px,4vw,44px);line-height:1.1">CI/CD and Kubernetes errors, explained and fixed</h1>
<p>Each page gives the cause and the exact fix. You can also paste a log into the <a href="/#fix">error lookup</a>.</p>
${Object.entries(groups).map(([w, list]) => `<h2>${esc(w)}</h2><ul class="list">${list.map(e => `<li><a href="/errors/${e.slug}">${esc(e.title)}</a></li>`).join('')}</ul>`).join('\n')}`
}));

const urls = [`${SITE}/`, `${SITE}/errors/`].concat(ERRORS.map(e => `${SITE}/errors/${e.slug}`));
fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url><loc>${u}</loc></url>`).join('\n')}
</urlset>
`);
fs.writeFileSync(path.join(ROOT, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE}/sitemap.xml\n`);
console.log('wrote', ERRORS.length, 'error pages, errors/index.html, sitemap.xml');

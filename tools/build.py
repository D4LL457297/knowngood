# Builds the site from src/index.src.html, gen.js and errors.js.
#   python3 tools/build.py        -> index.html (the live site; loads gen.js and errors.js)
#                                    build/claude-page.html (single file with everything inlined)
# Then run: node tools/build-pages.js   (error pages + sitemap)
import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
rd = lambda p: open(os.path.join(ROOT, p), encoding='utf-8').read()
src, g, e = rd('src/index.src.html'), rd('gen.js'), rd('errors.js')
assert '</script' not in g and '</script' not in e

# Single-file version (used for the Claude page preview)
import base64
def data_uri(p):
    return 'data:image/png;base64,' + base64.b64encode(open(os.path.join(ROOT, p), 'rb').read()).decode()
one = src.replace('<script>/*GEN*/</script>', '<script>' + g + '</script>').replace('<script>/*ERR*/</script>', '<script>' + e + '</script>')
import re as _re
for p in _re.findall(r"'(assets/logos/[a-z]+\.png)'", one):
    one = one.replace("'" + p + "'", "'" + data_uri(p) + "'")
one = one.replace("brand: 'favicon.svg'", "brand: 'data:image/svg+xml;base64," + base64.b64encode(open(os.path.join(ROOT, 'favicon.svg'), 'rb').read()).decode() + "'")
os.makedirs(os.path.join(ROOT, 'build'), exist_ok=True)
open(os.path.join(ROOT, 'build/claude-page.html'), 'w', encoding='utf-8').write(one)

# Live site: plain download link instead of the Claude downloads capability; no claude.hot
s = src.replace("""window.claude?.hot?.snapshot?.(() => ({S, ui}));
const start = d => { if (d && d.S) { S = Object.assign({}, D, d.S); ui = Object.assign(ui, d.ui || {}); } syncForm(); render(); };
window.claude?.hot?.ready ? window.claude.hot.ready(start) : start(window.claude?.hot?.data ?? {});
window.claude?.use?.('downloads').then(x => { dl = x; $('b-zip').hidden = !x; }).catch(() => {});""",
"""syncForm(); render();
if (window.JSZip) { dl = {save: async ({filename, data}) => { const a = document.createElement('a'); a.href = URL.createObjectURL(data); a.download = filename; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); }}; $('b-zip').hidden = false; }""")
assert s != src
s = s.replace('<script>/*GEN*/</script>', '<script src="gen.js"></script>').replace('<script>/*ERR*/</script>', '<script src="errors.js"></script>')
s = s.replace('<link rel="preconnect"', '<link rel="canonical" href="https://pipelinepass.com/">\n<meta property="og:type" content="website">\n<meta property="og:url" content="https://pipelinepass.com/">\n<meta property="og:title" content="PipelinePass: pipelines that pass on the first push">\n<meta property="og:description" content="Generate GitLab CI, GitHub Actions, Jenkins or Bitbucket pipelines with a Dockerfile, Helm chart and a preflight checklist. The classic first-run failures are already handled. Free, runs in your browser.">\n<meta property="og:image" content="https://pipelinepass.com/og.png">\n<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">\n<meta name="twitter:card" content="summary_large_image">\n<meta name="twitter:image" content="https://pipelinepass.com/og.png">\n<link rel="icon" href="favicon.svg">\n<meta name="description" content="Generate CI pipelines, Dockerfiles, Helm charts and local environments that pass on the first push, with a preflight checklist of everything to set up first. Runs entirely in your browser.">\n<link rel="preconnect"')
s = '\n'.join(l for l in s.split('\n') if not l.startswith('<meta name="claude:search"'))
out = ROOT
open(out + '/index.html', 'w').write(s)

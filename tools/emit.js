// Writes generated files for the real-runner checks in .github/workflows/verify.yml.
//   node tools/emit.js <node|python|go|java> <outdir>  -> Dockerfile + .dockerignore into examples/<lang>, test.sh + meta.env into <outdir>
//   node tools/emit.js lint <outdir>                   -> generated workflows and Dockerfiles for actionlint / hadolint
const KG = require('../gen.js');
const fs = require('fs'), path = require('path');
const [what, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });

if (what === 'lint') {
  fs.mkdirSync(path.join(out, 'gh'), { recursive: true });
  fs.mkdirSync(path.join(out, 'docker'), { recursive: true });
  let i = 0;
  for (const lang of Object.keys(KG.LANGS)) {
    fs.writeFileSync(path.join(out, 'docker', 'Dockerfile.' + lang), KG.generate({ ci: 'github', lang }).files['Dockerfile']);
    for (const registry of ['builtin', 'generic']) for (const deploy of ['helm', 'none']) for (const scan of [true, false]) {
      const g = KG.generate({ ci: 'github', lang, registry, deploy, scan });
      fs.writeFileSync(path.join(out, 'gh', `${++i}-${lang}-${registry}-${deploy}-${scan ? 'scan' : 'noscan'}.yml`), g.files['.github/workflows/ci.yml']);
    }
  }
  console.log('wrote', i, 'workflows');
} else {
  const lang = what;
  const g = KG.generate({ ci: 'gitlab', lang, app: 'kg-sample', deploy: 'helm', ingress: true, hpa: true });
  const dir = path.join(__dirname, '..', 'examples', lang);
  fs.writeFileSync(path.join(dir, 'Dockerfile'), g.files['Dockerfile']);
  fs.writeFileSync(path.join(dir, '.dockerignore'), g.files['.dockerignore']);
  // Take the test commands straight from the generated .gitlab-ci.yml test job.
  const lines = g.files['.gitlab-ci.yml'].split('\n');
  const start = lines.indexOf('test:');
  const cmds = [];
  let inScript = false;
  for (const l of lines.slice(start + 1)) {
    if (l === '') break;
    if (l === '  script:') { inScript = true; continue; }
    if (inScript && l.startsWith('    - ')) cmds.push(l.slice(6));
  }
  const image = (lines.slice(start).find(l => l.startsWith('  image: ')) || '').slice(9);
  for (const [p, body] of Object.entries(g.files)) if (p.startsWith('chart/')) {
    fs.mkdirSync(path.join(out, path.dirname(p)), { recursive: true });
    fs.writeFileSync(path.join(out, p), body);
  }
  fs.writeFileSync(path.join(out, 'test.sh'), 'set -e\n' + cmds.join('\n') + '\n');
  fs.writeFileSync(path.join(out, 'meta.env'), [
    'TEST_IMAGE=' + image, 'PORT=' + g.config.port,
    'TRIVY_VERSION=' + KG.VERSIONS.trivy, 'TRIVY_FLAGS="' + KG.TRIVY_FLAGS + '"', ''].join('\n'));
  console.log(lang, '->', image, 'port', g.config.port, '\n' + cmds.join('\n'));
}

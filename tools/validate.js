// Checks every generator combination: YAML parses, shell lines parse, rendered chart.
const KG = require('../gen.js');
const yaml = require('js-yaml');
const fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync, spawnSync } = require('child_process');

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kgv-'));
const fails = [], lintNotes = new Set(), seenDocker = new Set(), seenGh = new Set();
let n = 0, chartN = 0;
const bad = (c, m) => fails.push(JSON.stringify(c) + ' :: ' + m);
const sub = s => s.replace(/\$\{\{[^}]*\}\}/g, 'X');
function shCheck(c, label, script) {
  const r = spawnSync('bash', ['-n'], { input: script });
  if (r.status) bad(c, label + ' shell syntax: ' + r.stderr + '\n' + script);
}

for (const combo of KG.combos()) {
  const cfg = Object.assign({ app: 'My Cool_App!' }, combo);
  const { ci, deploy, postgres } = cfg;
  n++;
  const g = KG.generate(cfg), f = g.files, c = g.config;

  // Setup helper and one-paste installer: parse, no leftover template markers, secrets never on a command line.
  const up = f['pipelinepass-up.sh'];
  if (!up) bad(cfg, 'pipelinepass-up.sh missing');
  else {
    shCheck(cfg, 'pipelinepass-up.sh', up);
    if (/@[A-Z]+@|#@if|#@end|\$\\\{|\\`/.test(up)) bad(cfg, 'up.sh has template leftovers');
    if (/--docker-password|--body "\$PP_REGISTRY_PASSWORD|-u "\$PP_BB/.test(up)) bad(cfg, 'up.sh puts a secret on a command line');
  }
  if (n % 16 === 1) shCheck(cfg, 'install', KG.install(g));
  for (const [p, body] of Object.entries(f)) {
    if (/\.ya?ml$/.test(p) && !p.includes('templates/')) {
      try { yaml.load(body); } catch (e) { bad(cfg, p + ': ' + e.message); }
    }
  }

  if (ci === 'gitlab') {
    const y = yaml.load(f['.gitlab-ci.yml']);
    for (const [k, j] of Object.entries(y)) {
      if (k === 'stages' || k === 'variables' || k.startsWith('.')) continue;
      if (!y.stages.includes(j.stage)) bad(cfg, 'gitlab stage missing ' + k);
      if (j.extends && !y[j.extends]) bad(cfg, 'gitlab extends missing');
      shCheck(cfg, 'gitlab ' + k, j.script.join('\n'));
    }
  }

  if (ci === 'bitbucket') {
    const y = yaml.load(f['bitbucket-pipelines.yml']);
    if (cfg.lang === 'go' && !y.definitions.caches.gomod) bad(cfg, 'bb go cache');
    y.pipelines.branches.main.forEach(s => s.step.script
      ? shCheck(cfg, 'bb ' + s.step.name, s.step.script.join('\n')) : bad(cfg, 'bb step without script'));
    if (!y.pipelines['pull-requests']['**'][0].step.name) bad(cfg, 'bb anchor');
  }

  if (ci === 'github') {
    const y = yaml.load(f['.github/workflows/ci.yml']);
    for (const [k, j] of Object.entries(y.jobs)) j.steps.forEach(s => s.run && shCheck(cfg, 'gh ' + k, sub(s.run)));
  }

  if (ci === 'jenkins') {
    const j = f['Jenkinsfile'];
    const stripped = j.replace(/'''[\s\S]*?'''/g, '').replace(/'[^'\n]*'/g, '').replace(/"[^"\n]*"/g, '').replace(/\/\/.*$/gm, '');
    let depth = 0;
    for (const ch of stripped) { if (ch === '{') depth++; if (ch === '}') depth--; }
    if (depth !== 0) bad(cfg, 'jenkins braces ' + depth);
    (j.match(/'''([\s\S]*?)'''/g) || []).forEach(b => shCheck(cfg, 'jenkins block', b.slice(3, -3)));
    (j.match(/sh '([^'\n]*)'/g) || []).forEach(b => shCheck(cfg, 'jenkins line', b.slice(4, -1)));
  }

  if (deploy === 'helm') {
    chartN++;
    const values = yaml.load(f['chart/values.yaml']);
    const dir = path.join(T, 'chart' + chartN);
    fs.mkdirSync(dir);
    const fl = ['deployment.yaml', 'service.yaml', 'ingress.yaml', 'hpa.yaml'].map(x => { const p = path.join(dir, x); fs.writeFileSync(p, f['chart/templates/' + x]); return p; });
    try {
      const out = execFileSync(process.env.TPL || '/tmp/bin/tpl', [JSON.stringify({ Values: values, Release: { Name: c.app, Service: 'Helm' } }), ...fl]).toString();
      const docs = yaml.loadAll(out).filter(Boolean);
      const dep = docs.find(d => d.kind === 'Deployment'), svc = docs.find(d => d.kind === 'Service');
      const ct = dep.spec.template.spec.containers[0];
      if (ct.ports[0].containerPort !== c.port) bad(cfg, 'port');
      if (dep.spec.selector.matchLabels['app.kubernetes.io/name'] !== dep.spec.template.metadata.labels['app.kubernetes.io/name']) bad(cfg, 'selector');
      if (svc.spec.selector['app.kubernetes.io/name'] !== c.app) bad(cfg, 'service selector');
      if (typeof ct.env[0].value !== 'string') bad(cfg, 'env value not a string');
      if (!dep.spec.template.spec.imagePullSecrets[0].name) bad(cfg, 'pull secret');
      if (!ct.resources.limits.memory) bad(cfg, 'resources');
      const ing = docs.find(d => d.kind === 'Ingress'), hpa = docs.find(d => d.kind === 'HorizontalPodAutoscaler');
      if (!!ing !== c.ingress) bad(cfg, 'ingress presence');
      if (ing && (ing.spec.rules[0].host !== c.host || ing.spec.tls[0].hosts[0] !== c.host || ing.spec.rules[0].http.paths[0].backend.service.name !== c.app)) bad(cfg, 'ingress content');
      if (!!hpa !== c.hpa) bad(cfg, 'hpa presence');
      if (hpa && (hpa.spec.scaleTargetRef.name !== c.app || 'replicas' in dep.spec)) bad(cfg, 'hpa/replicas');
      if (!hpa && dep.spec.replicas !== 2) bad(cfg, 'replicas');
      if (chartN === 1) fs.writeFileSync(path.join(T, 'rendered.yaml'), out);
    } catch (e) { bad(cfg, 'chart render: ' + e.message); }
    if (yaml.load(f['chart/Chart.yaml']).name !== c.app || !/^[a-z0-9-]+$/.test(c.app)) bad(cfg, 'chart name');
  }

  if (deploy === 'helm') {
    const want = c.envs === 'staging' ? 2 : 1;
    const ciFile = f[KG.CIS[ci].file];
    const n = (ciFile.match(/helm upgrade --install/g) || []).length;
    if (n !== want) bad(cfg, 'deploy count ' + n);
    if (c.envs === 'staging' && !ciFile.includes(c.ns + '-staging')) bad(cfg, 'staging namespace');
    if (c.ingress && !ciFile.includes('ingress.host=staging.') && c.envs === 'staging') bad(cfg, 'staging host');
  }
  const comp = yaml.load(f['docker-compose.yml']);
  if (postgres && comp.services.app.depends_on.db.condition !== 'service_healthy') bad(cfg, 'compose depends_on');
}

console.log('dir:', T);
console.log('combinations:', n, 'charts rendered:', chartN, 'failures:', fails.length);
console.log([...new Set(fails.map(x => x.split(' :: ')[1]))].slice(0, 12).join('\n-----\n'));
if (fails.length) process.exitCode = 1;

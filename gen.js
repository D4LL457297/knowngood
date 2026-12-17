/* PipelinePass generator engine — pure functions, runs in the browser and in Node. */
(function (root) {
  'use strict';

  const V = { trivy: '0.57.1', helm: 'v3.16.2', helmImage: 'alpine/helm:3.16.2', docker: '27' };
  const TRIVY_FLAGS = '--exit-code 1 --severity CRITICAL --ignore-unfixed --no-progress ' +
    '--db-repository public.ecr.aws/aquasecurity/trivy-db --java-db-repository public.ecr.aws/aquasecurity/trivy-java-db';

  const CIS = {
    gitlab: { label: 'GitLab CI', file: '.gitlab-ci.yml', builtin: 'GitLab Container Registry' },
    github: { label: 'GitHub Actions', file: '.github/workflows/ci.yml', builtin: 'GitHub Container Registry (ghcr.io)' },
    jenkins: { label: 'Jenkins', file: 'Jenkinsfile', builtin: null },
    bitbucket: { label: 'Bitbucket Pipelines', file: 'bitbucket-pipelines.yml', builtin: null }
  };

  const LANGS = {
    node: {
      label: 'Node.js 24', port: 3000, image: 'node:24-alpine', hasStart: true,
      setup: () => ['npm ci'], lint: ['npm run lint --if-present'], test: ['npm run test --if-present'],
      defaultStart: () => 'node server.js',
      gh: ['      - uses: actions/setup-node@v5', '        with:', '          node-version: 24', '          cache: npm'],
      bbCache: 'node',
      jenkinsVols: ['pipelinepass-npm:/root/.npm'],
      glCache: { vars: [], key: 'package-lock.json', paths: ['.npm/'], swap: ['npm ci', 'npm ci --cache .npm --prefer-offline'] }
    },
    python: {
      label: 'Python 3.12', port: 8000, image: 'python:3.12-slim', hasStart: true,
      setup: c => ['pip install -r requirements.txt', 'pip install pytest' + (c.lint ? ' ruff' : '')],
      lint: ['ruff check .'], test: ['pytest || [ $? -eq 5 ]'],
      defaultStart: p => 'gunicorn --bind 0.0.0.0:' + p + ' app:app',
      gh: ['      - uses: actions/setup-python@v6', '        with:', '          python-version: "3.12"', '          cache: pip'],
      bbCache: 'pip',
      jenkinsVols: ['pipelinepass-pip:/root/.cache/pip'],
      glCache: { vars: ['PIP_CACHE_DIR: "$CI_PROJECT_DIR/.cache/pip"'], key: 'requirements.txt', paths: ['.cache/pip/'] }
    },
    go: {
      label: 'Go 1.26', port: 8080, image: 'golang:1.26', hasStart: false,
      setup: () => ['go mod download'], lint: ['go vet ./...'], test: ['go test ./...'],
      defaultStart: () => '',
      gh: ['      - uses: actions/setup-go@v6', '        with:', '          go-version: "1.26"'],
      bbCache: 'gomod',
      jenkinsVols: ['pipelinepass-gomod:/go/pkg/mod', 'pipelinepass-gobuild:/root/.cache/go-build'],
      glCache: { vars: ['GOPATH: "$CI_PROJECT_DIR/.go"', 'GOCACHE: "$CI_PROJECT_DIR/.cache/go-build"'], key: 'go.sum', paths: ['.go/pkg/mod/', '.cache/go-build/'] }
    },
    java: {
      label: 'Java 21 (Maven)', port: 8080, image: 'maven:3.9-eclipse-temurin-21', hasStart: false,
      setup: () => [], lint: [], test: ['mvn -B verify'],
      defaultStart: () => '',
      gh: ['      - uses: actions/setup-java@v5', '        with:', '          distribution: temurin', '          java-version: "21"', '          cache: maven'],
      bbCache: 'maven',
      jenkinsVols: ['pipelinepass-m2:/root/.m2'],
      glCache: { vars: ['MAVEN_OPTS: "-Dmaven.repo.local=$CI_PROJECT_DIR/.m2/repository"'], key: 'pom.xml', paths: ['.m2/repository/'] }
    }
  };

  function slug(s, fallback) {
    const out = String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
    return out || fallback;
  }

  function normalize(cfg) {
    cfg = cfg || {};
    const lang = LANGS[cfg.lang] ? cfg.lang : 'node';
    const ci = CIS[cfg.ci] ? cfg.ci : 'gitlab';
    const L = LANGS[lang];
    let port = parseInt(cfg.port, 10);
    if (!(port > 0 && port < 65536)) port = L.port;
    const app = slug(cfg.app, 'my-app');
    const branch = String(cfg.branch || 'main').trim().replace(/[^A-Za-z0-9._\/-]/g, '') || 'main';
    const registry = (CIS[ci].builtin && cfg.registry !== 'generic') ? 'builtin' : 'generic';
    let start = L.hasStart ? String(cfg.start || '').trim() : '';
    if (L.hasStart && !start) start = L.defaultStart(port);
    return {
      app, ci, lang, port, branch, registry, start,
      ns: slug(cfg.namespace, app),
      deploy: cfg.deploy === 'none' ? 'none' : 'helm',
      scan: cfg.scan !== false, lint: cfg.lint !== false,
      postgres: !!cfg.postgres, redis: !!cfg.redis,
      envs: cfg.deploy !== 'none' && cfg.envs === 'staging' ? 'staging' : 'prod',
      ingress: cfg.deploy !== 'none' && !!cfg.ingress,
      hpa: cfg.deploy !== 'none' && !!cfg.hpa,
      host: String(cfg.host || '').toLowerCase().replace(/[^a-z0-9.-]/g, '').replace(/^[.-]+|[.-]+$/g, '') || (app + '.example.com')
    };
  }

  function testCmds(c) {
    const L = LANGS[c.lang];
    return [].concat(L.setup(c), c.lint ? L.lint : [], L.test);
  }

  // One target, or staging (automatic) then production (manual approval).
  function targets(c) {
    const prod = { env: 'production', ns: c.ns, host: c.host, manual: c.envs === 'staging' };
    if (c.envs !== 'staging') return [prod];
    return [{ env: 'staging', ns: c.ns + '-staging', host: 'staging.' + c.host, manual: false }, prod];
  }

  function helmCmd(c, repo, tag, t) {
    t = t || targets(c)[targets(c).length - 1];
    return 'helm upgrade --install ' + c.app + ' ./chart --namespace ' + t.ns + ' --create-namespace' +
      ' --set image.repository=' + repo + ' --set image.tag=' + tag +
      (c.ingress ? ' --set ingress.host=' + t.host : '') + ' --atomic --wait --timeout 5m';
  }

  function header(c, comment) {
    comment = comment || '#';
    return [
      comment + ' Generated by PipelinePass — ' + CIS[c.ci].label + ' · ' + LANGS[c.lang].label +
        (c.deploy === 'helm' ? ' · Helm → Kubernetes' : ' · build & push'),
      comment + ' Read PREFLIGHT.md before your first push: it lists every variable/secret this file expects.'
    ];
  }

  // ---------------------------------------------------------------- GitLab
  function gitlab(c) {
    const L = LANGS[c.lang];
    const b = c.registry === 'builtin';
    const user = b ? '$CI_REGISTRY_USER' : '$REGISTRY_USER';
    const pass = b ? '$CI_REGISTRY_PASSWORD' : '$REGISTRY_PASSWORD';
    const host = b ? '$CI_REGISTRY' : '$REGISTRY';
    const T = c.deploy === 'helm' ? targets(c) : [];
    const stages = ['test', 'build'].concat(c.scan ? ['scan'] : [], T.length === 1 ? ['deploy'] : T.map(t => t.env));
    const o = header(c);
    o.push('', 'stages:');
    stages.forEach(s => o.push('  - ' + s));
    o.push('', 'variables:');
    o.push(b ? '  IMAGE: $CI_REGISTRY_IMAGE' : '  IMAGE: $REGISTRY_IMAGE  # e.g. docker.io/your-org/' + c.app);
    o.push('  TAG: $CI_COMMIT_SHORT_SHA');
    o.push('', '# Build, scan and deploy only run on the default branch.');
    o.push('.on_default_branch:', '  rules:', '    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH');
    const gc = L.glCache;
    o.push('', 'test:', '  stage: test', '  image: ' + L.image);
    if (gc.vars.length) { o.push('  variables:'); gc.vars.forEach(v => o.push('    ' + v)); }
    o.push('  cache:  # dependencies cached between pipelines, refreshed when ' + gc.key + ' changes',
      '    key:', '      files:', '        - ' + gc.key, '    paths:');
    gc.paths.forEach(x => o.push('      - ' + x));
    o.push('  script:');
    testCmds(c).forEach(x => o.push('    - ' + (gc.swap && x === gc.swap[0] ? gc.swap[1] : x)));
    o.push('', 'build:', '  stage: build', '  extends: .on_default_branch',
      '  image: docker:' + V.docker, '  services:', '    - docker:' + V.docker + '-dind',
      '  variables:', '    DOCKER_TLS_CERTDIR: "/certs"', '  script:',
      '    - echo "' + pass + '" | docker login "' + host + '" -u "' + user + '" --password-stdin',
      '    - docker build --pull -t "$IMAGE:$TAG" .',
      '    - docker push "$IMAGE:$TAG"');
    if (c.scan) {
      o.push('', 'scan:', '  stage: scan', '  extends: .on_default_branch',
        '  image:', '    name: aquasec/trivy:' + V.trivy, '    entrypoint: [""]',
        '  variables:', '    GIT_STRATEGY: none', '    TRIVY_USERNAME: ' + user, '    TRIVY_PASSWORD: ' + pass,
        '  script:', '    - trivy image ' + TRIVY_FLAGS + ' "$IMAGE:$TAG"');
    }
    T.forEach(t => {
      const one = T.length === 1;
      o.push('', (one ? 'deploy' : 'deploy_' + t.env) + ':', '  stage: ' + (one ? 'deploy' : t.env));
      if (t.manual) o.push('  rules:  # waits for someone to press Run on the pipeline', '    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH', '      when: manual');
      else o.push('  extends: .on_default_branch');
      o.push('  image:', '    name: ' + V.helmImage, '    entrypoint: [""]', '  environment:', '    name: ' + t.env);
      if (c.ingress) o.push('    url: https://' + t.host);
      o.push('  resource_group: ' + t.env + '  # one deploy at a time',
        '  # KUBECONFIG must be a CI/CD variable of type "File".',
        '  script:', '    - ' + helmCmd(c, '"$IMAGE"', '"$TAG"', t));
    });
    return o.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- GitHub
  function github(c) {
    const L = LANGS[c.lang];
    const b = c.registry === 'builtin';
    const o = header(c);
    o.push('name: ci', '', 'on:', '  push:', '    branches: [' + c.branch + ']', '  pull_request:', '',
      'permissions:', '  contents: read', '  packages: write', '',
      'concurrency:', '  group: ci-${{ github.ref }}', "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}  # never cancel a running deploy", '', 'jobs:');
    o.push('  test:', '    runs-on: ubuntu-latest', '    steps:', '      - uses: actions/checkout@v5');
    L.gh.forEach(x => o.push(x));
    testCmds(c).forEach(x => o.push('      - run: ' + x));
    o.push('', '  build:', '    needs: test',
      "    if: github.event_name == 'push' && github.ref == 'refs/heads/" + c.branch + "'",
      '    runs-on: ubuntu-latest', '    outputs:',
      '      repo: ${{ steps.meta.outputs.repo }}', '      tag: ${{ steps.meta.outputs.tag }}',
      '    steps:', '      - uses: actions/checkout@v5',
      '      - name: Compute image name', '        id: meta', '        run: |');
    if (b) o.push('          echo "repo=ghcr.io/${GITHUB_REPOSITORY,,}" >> "$GITHUB_OUTPUT"');
    else o.push('          echo "repo=${{ vars.REGISTRY_IMAGE }}" >> "$GITHUB_OUTPUT"');
    o.push('          echo "tag=${GITHUB_SHA::7}" >> "$GITHUB_OUTPUT"');
    o.push('      - name: Log in to registry');
    if (b) o.push('        run: echo "${{ secrets.GITHUB_TOKEN }}" | docker login ghcr.io -u "${{ github.actor }}" --password-stdin');
    else o.push('        run: echo "${{ secrets.REGISTRY_PASSWORD }}" | docker login "${{ vars.REGISTRY }}" -u "${{ secrets.REGISTRY_USER }}" --password-stdin');
    const img = '"${{ steps.meta.outputs.repo }}:${{ steps.meta.outputs.tag }}"';
    o.push('      - name: Build', '        run: docker build --pull -t ' + img + ' .');
    if (c.scan) {
      o.push('      - name: Scan with Trivy (fails on fixable CRITICAL CVEs)',
        '        run: docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:' + V.trivy + ' image ' + TRIVY_FLAGS + ' ' + img);
    }
    o.push('      - name: Push', '        run: docker push ' + img);
    if (c.deploy === 'helm') {
      const T = targets(c);
      T.forEach((t, i) => {
        const job = T.length === 1 ? 'deploy' : 'deploy-' + t.env;
        o.push('', '  ' + job + ':', '    needs: ' + (i === 0 ? 'build' : '[build, deploy-' + T[i - 1].env + ']'), '    runs-on: ubuntu-latest');
        if (t.manual) o.push('    # Approval: add a required reviewer to the "production" environment (see PREFLIGHT.md)');
        o.push('    environment:', '      name: ' + t.env);
        if (c.ingress) o.push('      url: https://' + t.host);
        o.push('    steps:', '      - uses: actions/checkout@v5',
          '      - uses: azure/setup-helm@v4', '        with:', '          version: ' + V.helm,
          '      - name: Write kubeconfig', '        run: |',
          '          mkdir -p ~/.kube',
          '          echo "${{ secrets.KUBECONFIG_B64 }}" | base64 -d > ~/.kube/config',
          '          chmod 600 ~/.kube/config',
          '      - name: Deploy to ' + t.env + ' with Helm',
          '        run: ' + helmCmd(c, '"${{ needs.build.outputs.repo }}"', '"${{ needs.build.outputs.tag }}"', t));
      });
    }
    return o.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- Jenkins
  function jenkins(c) {
    const L = LANGS[c.lang];
    const br = "      when { branch '" + c.branch + "' }";
    const o = header(c, '//');
    o.push('// Use a *Multibranch Pipeline* job: `when { branch }` is always false in a plain Pipeline job.',
      'pipeline {', '  agent any', '',
      '  options {', '    disableConcurrentBuilds()',
      c.deploy === 'helm' && c.envs === 'staging' ? "    timeout(time: 5, unit: 'HOURS')  // leaves room for the production approval" : "    timeout(time: 30, unit: 'MINUTES')",
      '  }', '',
      '  environment {',
      "    REGISTRY = 'docker.io'                        // change me",
      "    IMAGE    = 'docker.io/your-org/" + c.app + "'   // change me",
      '    TAG      = "build-${env.BUILD_NUMBER}"',
      '  }', '', '  stages {');
    o.push("    stage('Test') {", '      steps {',
      '        // Runs in a throwaway ' + L.image + ' container. Named volumes cache dependencies between builds;',
      '        // files are chowned back so the workspace stays cleanable.',
      "        sh '''",
      '          docker run --rm -v "$WORKSPACE":/src -w /src ' + L.jenkinsVols.map(v => '-v ' + v + ' ').join('') + '-e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" ' + L.image + " sh -ec '",
      '            trap "chown -R $HOST_UID:$HOST_GID /src" EXIT');
    testCmds(c).forEach(x => o.push('            ' + x));
    o.push("          '", "        '''", '      }', '    }', '');
    o.push("    stage('Build') {", br, '      steps {', '        sh \'docker build --pull -t "$IMAGE:$TAG" .\'', '      }', '    }', '');
    if (c.scan) {
      o.push("    stage('Scan') {", br, '      steps {',
        "        sh 'docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:" + V.trivy + ' image ' + TRIVY_FLAGS + ' "$IMAGE:$TAG"\'',
        '      }', '    }', '');
    }
    o.push("    stage('Push') {", br, '      steps {',
      "        withCredentials([usernamePassword(credentialsId: 'registry-creds', usernameVariable: 'REG_USER', passwordVariable: 'REG_PASS')]) {",
      "          sh '''",
      '            echo "$REG_PASS" | docker login "$REGISTRY" -u "$REG_USER" --password-stdin',
      '            docker push "$IMAGE:$TAG"',
      "          '''", '        }', '      }', '    }');
    if (c.deploy === 'helm') {
      const T = targets(c);
      T.forEach(t => {
        o.push('', "    stage('" + (T.length === 1 ? 'Deploy' : 'Deploy ' + t.env) + "') {");
        if (t.manual) {
          o.push('      when {', '        beforeInput true  // ask for approval only on ' + c.branch, "        branch '" + c.branch + "'", '      }',
            '      options {', "        timeout(time: 4, unit: 'HOURS')", '      }',
            '      input {', "        message 'Deploy this build to production?'", "        ok 'Deploy'", '      }');
        } else o.push(br);
        o.push('      steps {',
          "        withCredentials([file(credentialsId: 'kubeconfig', variable: 'KUBECONFIG')]) {",
          "          sh '" + helmCmd(c, '"$IMAGE"', '"$TAG"', t) + "'",
          '        }', '      }', '    }');
      });
    }
    o.push('  }', '', '  post {', '    always {', '      sh \'docker logout "$REGISTRY" || true\'', '    }', '  }', '}');
    return o.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- Bitbucket
  function bitbucket(c) {
    const L = LANGS[c.lang];
    const big = c.lang === 'java';
    const o = header(c);
    o.push('image: atlassian/default-image:4', '', 'definitions:');
    if (c.lang === 'go') o.push('  caches:', '    gomod: /go/pkg/mod');
    if (big) o.push('  services:', '    docker:', '      memory: 3072  # Maven inside docker build needs more than the 1 GB default');
    o.push('  steps:', '    - step: &test', '        name: Test', '        image: ' + L.image);
    if (L.bbCache) o.push('        caches:', '          - ' + L.bbCache);
    o.push('        script:');
    testCmds(c).forEach(x => o.push('          - ' + x));
    o.push('', 'pipelines:', '  pull-requests:', "    '**':", '      - step: *test',
      '  branches:', '    ' + c.branch + ':', '      - step: *test', '      - step:',
      '          name: Build' + (c.scan ? ', scan' : '') + ' & push');
    if (big) o.push('          size: 2x');
    o.push('          services:', '            - docker', '          script:',
      '            - export IMAGE="$REGISTRY_IMAGE:${BITBUCKET_COMMIT:0:7}"',
      '            - docker build -t "$IMAGE" .');
    if (c.scan) {
      o.push('            - docker save -o image.tar "$IMAGE"',
        '            - curl -sfL https://raw.githubusercontent.com/aquasecurity/trivy/main/contrib/install.sh | sh -s -- -b /usr/local/bin v' + V.trivy,
        '            - trivy image ' + TRIVY_FLAGS + ' --input image.tar');
    }
    o.push('            - echo "$REGISTRY_PASSWORD" | docker login "$REGISTRY" -u "$REGISTRY_USER" --password-stdin',
      '            - docker push "$IMAGE"');
    if (c.deploy === 'helm') {
      targets(c).forEach(t => {
        o.push('      - step:', '          name: Deploy to ' + t.env, '          deployment: ' + t.env);
        if (t.manual) o.push('          trigger: manual  # press Deploy in the pipeline view');
        o.push('          script:',
          '            - curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | DESIRED_VERSION=' + V.helm + ' bash',
          '            - echo "$KUBECONFIG_B64" | base64 -d > kubeconfig && chmod 600 kubeconfig',
          '            - export KUBECONFIG="$PWD/kubeconfig"',
          '            - ' + helmCmd(c, '"$REGISTRY_IMAGE"', '"${BITBUCKET_COMMIT:0:7}"', t));
      });
    }
    return o.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- Docker
  function dockerfile(c) {
    const p = c.port;
    const cmd = c.start ? JSON.stringify(c.start.split(/\s+/)).replace(/","/g, '", "') : '';
    switch (c.lang) {
      case 'node': return [
        '# syntax=docker/dockerfile:1',
        'FROM node:24-alpine AS deps', 'WORKDIR /app', 'COPY package.json package-lock.json ./',
        '# mkdir: an app with no runtime dependencies gets no node_modules, which breaks the COPY below',
        'RUN npm ci --omit=dev && mkdir -p node_modules', '',
        'FROM node:24-alpine', 'ENV NODE_ENV=production PORT=' + p, 'WORKDIR /app',
        'COPY --from=deps /app/node_modules ./node_modules', 'COPY . .',
        '# Numeric UID so Kubernetes runAsNonRoot can verify it (uid 1000 = "node")', 'USER 1000',
        'EXPOSE ' + p, 'CMD ' + cmd, ''].join('\n');
      case 'python': return [
        '# syntax=docker/dockerfile:1',
        'FROM python:3.12-slim', 'ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=' + p, 'WORKDIR /app',
        'RUN useradd --create-home --uid 10001 app',
        'COPY requirements.txt .', 'RUN pip install --no-cache-dir -r requirements.txt', 'COPY . .',
        '# Numeric UID so Kubernetes runAsNonRoot can verify it', 'USER 10001',
        'EXPOSE ' + p, '# Must bind 0.0.0.0 — binding 127.0.0.1 makes the container unreachable', 'CMD ' + cmd, ''].join('\n');
      case 'go': return [
        '# syntax=docker/dockerfile:1',
        'FROM golang:1.26 AS build', 'WORKDIR /src', 'COPY go.mod go.sum* ./', 'RUN go mod download', 'COPY . .',
        'RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/app .', '',
        'FROM gcr.io/distroless/static-debian12:nonroot', 'ENV PORT=' + p, 'COPY --from=build /out/app /app',
        'USER 65532:65532', 'EXPOSE ' + p, 'ENTRYPOINT ["/app"]', ''].join('\n');
      case 'java': return [
        '# syntax=docker/dockerfile:1',
        'FROM maven:3.9-eclipse-temurin-21 AS build', 'WORKDIR /src', 'COPY pom.xml .',
        'RUN mvn -B -q dependency:go-offline', 'COPY src ./src', 'RUN mvn -B -q package -DskipTests', '',
        'FROM eclipse-temurin:21-jre', 'WORKDIR /app', 'RUN useradd --system --uid 10001 app',
        'ENV JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75" PORT=' + p,
        'COPY --from=build /src/target/*.jar app.jar', 'USER 10001', 'EXPOSE ' + p,
        'ENTRYPOINT ["java", "-jar", "/app/app.jar"]', ''].join('\n');
    }
  }

  function dockerignore(c) {
    const common = ['.git', '.env', '*.log', 'chart/', 'docker-compose.yml', 'PREFLIGHT.md', '.cache', '.go', '.m2'];
    const extra = {
      node: ['node_modules', 'coverage', '.npm'],
      python: ['__pycache__', '*.pyc', '.venv', 'venv', '.pytest_cache', '.ruff_cache'],
      go: ['bin/', 'vendor/'],
      java: ['target/', '.mvn/wrapper/maven-wrapper.jar']
    }[c.lang];
    return common.concat(extra).join('\n') + '\n';
  }

  // ---------------------------------------------------------------- Helm
  function chart(c) {
    const java = c.lang === 'java';
    const files = {};
    files['chart/Chart.yaml'] = ['apiVersion: v2', 'name: ' + c.app, 'description: Helm chart for ' + c.app + ' (generated by PipelinePass)',
      'type: application', 'version: 0.1.0', 'appVersion: "0.1.0"', ''].join('\n');
    files['chart/values.yaml'] = [
      'replicaCount: 2', '',
      'image:', '  repository: set-by-ci  # overridden with --set image.repository', '  tag: set-by-ci         # overridden with --set image.tag (commit SHA, never "latest")', '',
      'containerPort: ' + c.port, '',
      'service:', '  type: ClusterIP', '  port: 80', '',
      '# Needed when the registry is private. A missing secret is harmless for public images.',
      'imagePullSecrets:', '  - name: regcred', '',
      '# Autoscaling needs metrics-server. When enabled, the Deployment leaves replicas to the autoscaler.',
      'autoscaling:', '  enabled: ' + c.hpa, '  minReplicas: 2', '  maxReplicas: 6', '  targetCPUUtilizationPercentage: 70', '',
      '# Needs an NGINX ingress controller; cert-manager issues the TLS certificate.',
      'ingress:', '  enabled: ' + c.ingress, '  className: nginx', '  host: ' + c.host + '  # overridden per environment with --set ingress.host',
      '  tls: true', '  annotations:', '    cert-manager.io/cluster-issuer: letsencrypt-prod', '',
      'env: []', '#  - name: LOG_LEVEL', '#    value: info', '',
      'resources:', '  requests:', '    cpu: 100m', '    memory: ' + (java ? '384Mi' : '128Mi'),
      '  limits:', '    memory: ' + (java ? '768Mi' : '256Mi'), ''].join('\n');
    files['chart/templates/deployment.yaml'] = [
      'apiVersion: apps/v1', 'kind: Deployment', 'metadata:', '  name: {{ .Release.Name }}', '  labels:',
      '    app.kubernetes.io/name: {{ .Release.Name }}', '    app.kubernetes.io/managed-by: {{ .Release.Service }}',
      'spec:', '  {{- if not .Values.autoscaling.enabled }}', '  replicas: {{ .Values.replicaCount }}', '  {{- end }}', '  selector:', '    matchLabels:', '      app.kubernetes.io/name: {{ .Release.Name }}',
      '  template:', '    metadata:', '      labels:', '        app.kubernetes.io/name: {{ .Release.Name }}',
      '    spec:', '      {{- with .Values.imagePullSecrets }}', '      imagePullSecrets:', '        {{- toYaml . | nindent 8 }}', '      {{- end }}',
      '      securityContext:', '        runAsNonRoot: true',
      '      containers:', '        - name: app', '          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"',
      '          imagePullPolicy: IfNotPresent',
      '          securityContext:', '            allowPrivilegeEscalation: false',
      '          ports:', '            - name: http', '              containerPort: {{ .Values.containerPort }}',
      '          env:', '            - name: PORT', '              value: {{ .Values.containerPort | quote }}',
      '            {{- with .Values.env }}', '            {{- toYaml . | nindent 12 }}', '            {{- end }}',
      '          # TCP probes work for any app. Switch to httpGet once you have a /healthz endpoint.',
      '          readinessProbe:', '            tcpSocket:', '              port: http', '            initialDelaySeconds: 5', '            periodSeconds: 10',
      '          livenessProbe:', '            tcpSocket:', '              port: http', '            initialDelaySeconds: ' + (java ? 30 : 15), '            periodSeconds: 20',
      '          resources:', '            {{- toYaml .Values.resources | nindent 12 }}', ''].join('\n');
    files['chart/templates/service.yaml'] = [
      'apiVersion: v1', 'kind: Service', 'metadata:', '  name: {{ .Release.Name }}', '  labels:', '    app.kubernetes.io/name: {{ .Release.Name }}',
      'spec:', '  type: {{ .Values.service.type }}', '  selector:', '    app.kubernetes.io/name: {{ .Release.Name }}',
      '  ports:', '    - name: http', '      port: {{ .Values.service.port }}', '      targetPort: http', ''].join('\n');
    files['chart/templates/ingress.yaml'] = [
      '{{- if .Values.ingress.enabled }}', 'apiVersion: networking.k8s.io/v1', 'kind: Ingress', 'metadata:', '  name: {{ .Release.Name }}',
      '  labels:', '    app.kubernetes.io/name: {{ .Release.Name }}',
      '  {{- with .Values.ingress.annotations }}', '  annotations:', '    {{- toYaml . | nindent 4 }}', '  {{- end }}',
      'spec:', '  ingressClassName: {{ .Values.ingress.className }}',
      '  {{- if .Values.ingress.tls }}', '  tls:', '    - hosts:', '        - {{ .Values.ingress.host | quote }}', '      secretName: {{ .Release.Name }}-tls', '  {{- end }}',
      '  rules:', '    - host: {{ .Values.ingress.host | quote }}', '      http:', '        paths:', '          - path: /', '            pathType: Prefix',
      '            backend:', '              service:', '                name: {{ .Release.Name }}', '                port:', '                  name: http',
      '{{- end }}', ''].join('\n');
    files['chart/templates/hpa.yaml'] = [
      '{{- if .Values.autoscaling.enabled }}', 'apiVersion: autoscaling/v2', 'kind: HorizontalPodAutoscaler', 'metadata:', '  name: {{ .Release.Name }}',
      '  labels:', '    app.kubernetes.io/name: {{ .Release.Name }}',
      'spec:', '  scaleTargetRef:', '    apiVersion: apps/v1', '    kind: Deployment', '    name: {{ .Release.Name }}',
      '  minReplicas: {{ .Values.autoscaling.minReplicas }}', '  maxReplicas: {{ .Values.autoscaling.maxReplicas }}',
      '  metrics:', '    - type: Resource', '      resource:', '        name: cpu', '        target:', '          type: Utilization',
      '          averageUtilization: {{ .Values.autoscaling.targetCPUUtilizationPercentage }}', '{{- end }}', ''].join('\n');
    return files;
  }

  // ---------------------------------------------------------------- Local env
  function compose(c) {
    const o = ['# Local environment: docker compose up --build', 'services:', '  app:', '    build: .',
      '    ports:', '      - "' + c.port + ':' + c.port + '"',
      '    env_file:', '      - path: .env', '        required: false', '    environment:', '      PORT: "' + c.port + '"'];
    if (c.postgres) o.push('      DATABASE_URL: postgres://app:app@db:5432/app');
    if (c.redis) o.push('      REDIS_URL: redis://redis:6379');
    if (c.postgres || c.redis) {
      o.push('    depends_on:');
      if (c.postgres) o.push('      db:', '        condition: service_healthy');
      if (c.redis) o.push('      redis:', '        condition: service_healthy');
    }
    if (c.postgres) {
      o.push('', '  db:', '    image: postgres:16-alpine', '    environment:', '      POSTGRES_USER: app', '      POSTGRES_PASSWORD: app', '      POSTGRES_DB: app',
        '    ports:', '      - "5432:5432"', '    healthcheck:', '      test: ["CMD-SHELL", "pg_isready -U app -d app"]',
        '      interval: 5s', '      timeout: 3s', '      retries: 10', '    volumes:', '      - db-data:/var/lib/postgresql/data');
    }
    if (c.redis) {
      o.push('', '  redis:', '    image: redis:7-alpine', '    ports:', '      - "6379:6379"', '    healthcheck:', '      test: ["CMD", "redis-cli", "ping"]',
        '      interval: 5s', '      timeout: 3s', '      retries: 10');
    }
    if (c.postgres) o.push('', 'volumes:', '  db-data:');
    return o.join('\n') + '\n';
  }

  function envExample(c) {
    const o = ['# Copy to .env for local overrides (never commit .env)', 'PORT=' + c.port];
    if (c.postgres) o.push('DATABASE_URL=postgres://app:app@db:5432/app');
    if (c.redis) o.push('REDIS_URL=redis://redis:6379');
    return o.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- Preflight
  function preflight(c) {
    const items = [];
    const add = (area, title, detail, cmd) => items.push({ area, title, detail, cmd: cmd || null });
    const b = c.registry === 'builtin';
    const helm = c.deploy === 'helm';

    // Code
    if (c.lang === 'node') {
      add('Code', 'Commit package-lock.json', '`npm ci` refuses to run without a lockfile, and the Docker build copies it explicitly.', 'npm install && git add package-lock.json');
      add('Code', 'Start command exists: ' + c.start, 'The container runs `' + c.start + '`. Your server must listen on 0.0.0.0 and port ' + c.port + ' (process.env.PORT is set for you).');
    }
    if (c.lang === 'python') {
      add('Code', 'requirements.txt includes what the start command needs', 'The container runs `' + c.start + '`' + (c.start.indexOf('gunicorn') === 0 ? ', so gunicorn must be in requirements.txt' : '') + '. Bind 0.0.0.0, not 127.0.0.1.');
    }
    if (c.lang === 'go') add('Code', 'go.mod and the main package are at the repo root', 'The build runs `go build .` from the root. Listen on port ' + c.port + ' (env PORT is set).');
    if (c.lang === 'java') add('Code', 'Maven produces exactly one jar in target/', 'The Dockerfile copies target/*.jar to app.jar. Spring Boot projects already do this. Listen on port ' + c.port + ' (env PORT is set; for Spring use server.port=${PORT:' + c.port + '}).');

    // CI
    if (c.ci === 'gitlab') {
      add('CI', 'Runner can run Docker-in-Docker', 'GitLab.com shared runners work as-is. Self-hosted: set `privileged = true` under [runners.docker] in config.toml, or the build job fails with "Cannot connect to the Docker daemon".');
      if (b) add('Registry', 'Container Registry is enabled for the project', 'Settings → General → Visibility → Container registry. No credentials to add: the job uses the built-in CI_REGISTRY_* variables.');
      else add('Registry', 'Add CI/CD variables: REGISTRY, REGISTRY_IMAGE, REGISTRY_USER, REGISTRY_PASSWORD', 'Settings → CI/CD → Variables. Example: REGISTRY=docker.io, REGISTRY_IMAGE=docker.io/your-org/' + c.app + '. Mark REGISTRY_PASSWORD as Masked. If you mark them Protected, keep ' + c.branch + ' a protected branch.');
      if (helm) add('Cluster', 'Add KUBECONFIG as a variable of type File', 'Settings → CI/CD → Variables → Type: File, Key: KUBECONFIG, Value: the full kubeconfig. Type "Variable" will not work: Helm expects a path.');
    }
    if (c.ci === 'github') {
      if (b) add('Registry', 'Nothing to add for GHCR', 'The workflow logs in with GITHUB_TOKEN and has `packages: write`. The image name is lowercased for you (ghcr.io rejects uppercase owners).');
      else add('Registry', 'Add REGISTRY_USER and REGISTRY_PASSWORD secrets, REGISTRY and REGISTRY_IMAGE variables', 'Settings → Secrets and variables → Actions. Example: REGISTRY=docker.io, REGISTRY_IMAGE=docker.io/your-org/' + c.app + '.');
      if (helm) add('Cluster', 'Add the KUBECONFIG_B64 secret', 'Base64-encode the kubeconfig on one line and save it as a repository (or production environment) secret.', 'base64 -w0 ~/.kube/config   # macOS: base64 -i ~/.kube/config');
      add('CI', 'Default branch is "' + c.branch + '"', 'Builds and deploys only run on pushes to ' + c.branch + '. Pull requests run tests only (forks get no secrets, so this avoids red PRs).');
    }
    if (c.ci === 'jenkins') {
      add('CI', 'Create a Multibranch Pipeline job', 'The `when { branch \'' + c.branch + '\' }` conditions only work in multibranch jobs. In a plain Pipeline job those stages are silently skipped.');
      add('CI', 'Agent has docker CLI + daemon access' + (helm ? ', and helm 3' : ''), 'Tests run in throwaway containers, so the agent needs no language toolchain. If Jenkins itself runs in Docker with the host socket mounted, mount the workspace at the same path on host and container, or the test container sees an empty folder.');
      add('Registry', 'Edit REGISTRY and IMAGE at the top of the Jenkinsfile, add credential "registry-creds"', 'Manage Jenkins → Credentials → Username with password, ID: registry-creds.');
      if (helm) add('Cluster', 'Add credential "kubeconfig" of kind Secret file', 'Manage Jenkins → Credentials → Secret file, ID: kubeconfig.');
    }
    if (c.ci === 'bitbucket') {
      add('CI', 'Enable Pipelines', 'Repository settings → Pipelines → Settings → Enable Pipelines.');
      add('Registry', 'Add repository variables REGISTRY, REGISTRY_IMAGE, REGISTRY_USER, REGISTRY_PASSWORD (Secured)', 'Repository settings → Pipelines → Repository variables. Example: REGISTRY=docker.io, REGISTRY_IMAGE=docker.io/your-org/' + c.app + '.');
      if (helm) add('Cluster', 'Add KUBECONFIG_B64 (Secured)', 'Secured variables can\'t hold newlines, so base64 it onto one line.', 'base64 -w0 ~/.kube/config   # macOS: base64 -i ~/.kube/config');
      if (c.lang === 'java') add('CI', 'Build step uses size: 2x', 'Maven inside docker build needs more than the default 1 GB for the Docker service. 2x steps count double build minutes.');
    }

    if (helm) {
      if (c.ci !== 'jenkins') add('Cluster', 'The cluster API is reachable from hosted runners', 'Cloud runners connect over the internet. A private-only API endpoint (private EKS/GKE/AKS) needs a self-hosted runner inside the network.');
      const nss = targets(c).map(t => t.ns);
      add('Cluster', 'Create the image pull secret "regcred" in ' + (nss.length > 1 ? 'namespaces ' + nss.join(' and ') : 'namespace ' + c.ns), 'Private registries (GitLab and GHCR are private by default) need it, or pods sit in ImagePullBackOff and the --atomic deploy rolls back.',
        nss.map(n => 'kubectl create namespace ' + n + ' --dry-run=client -o yaml | kubectl apply -f -\nkubectl -n ' + n + ' create secret docker-registry regcred --docker-server=<registry> --docker-username=<user> --docker-password=<token>').join('\n'));
      if (c.envs === 'staging') {
        const how = {
          gitlab: ['Production is a manual job', 'After staging deploys, press Run (▶) on the deploy_production job in the pipeline. Anyone who can run pipelines can press it; GitLab Premium\'s Protected environments restrict who.'],
          github: ['Add a required reviewer to the "production" environment', 'Settings → Environments → production → Required reviewers. Without it, production deploys straight after staging. GitHub Free offers this on public repositories only.'],
          jenkins: ['Production waits for approval in Jenkins', 'After staging, the build pauses at "Deploy this build to production?" for up to 4 hours. Restrict who can approve with the input step\'s submitter option if needed.'],
          bitbucket: ['Production is a manual step', 'Press Deploy on the "Deploy to production" step. Use deployment variables (Repository settings → Deployments) if staging and production use different clusters.']
        }[c.ci];
        add('CI', how[0], how[1]);
      }
      if (c.ingress) {
        const hosts = targets(c).map(t => t.host);
        add('Cluster', 'An NGINX ingress controller is installed', 'The Ingress uses ingressClassName: nginx. Without a controller it is created but never serves traffic.',
          'helm upgrade --install ingress-nginx ingress-nginx --repo https://kubernetes.github.io/ingress-nginx --namespace ingress-nginx --create-namespace');
        add('Cluster', 'cert-manager with a ClusterIssuer named letsencrypt-prod', 'cert-manager requests the TLS certificate for ' + hosts.join(' and ') + '. Put your email in the issuer.',
          'helm upgrade --install cert-manager cert-manager --repo https://charts.jetstack.io --namespace cert-manager --create-namespace --set crds.enabled=true\n' +
          'kubectl apply -f - <<EOF\napiVersion: cert-manager.io/v1\nkind: ClusterIssuer\nmetadata:\n  name: letsencrypt-prod\nspec:\n  acme:\n    server: https://acme-v02.api.letsencrypt.org/directory\n    email: you@example.com\n    privateKeySecretRef:\n      name: letsencrypt-prod\n    solvers:\n      - http01:\n          ingress:\n            ingressClassName: nginx\nEOF');
        add('Cluster', 'DNS for ' + hosts.join(' and ') + ' points at the ingress controller', 'Create A (or CNAME) records to the controller\'s external address. Let\'s Encrypt can only issue the certificate once the name resolves.',
          'kubectl -n ingress-nginx get service ingress-nginx-controller -o jsonpath="{.status.loadBalancer.ingress[0]}"');
      }
      if (c.hpa) add('Cluster', 'metrics-server is running', 'The autoscaler reads CPU from metrics-server. Most managed clusters include it; if `kubectl top pods` fails, install it.',
        'kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml');
      add('Cluster', 'Deploy identity can manage the namespace', 'The kubeconfig user needs rights to create Deployments, Services and Secrets (Helm stores releases as Secrets) in ' + c.ns + '.');
    }
    add('Local', 'Docker Compose v2.24+', 'Needed for the optional `.env` file in docker-compose.yml. Check with `docker compose version`.', 'cp .env.example .env && docker compose up --build');
    return items;
  }

  function handled(c) {
    const h = [
      ['Image tagged by commit, never :latest', 'Every deploy is traceable and rollbacks pull the exact image.'],
      ['Non-root container with a numeric UID', 'A named USER makes Kubernetes runAsNonRoot fail with "cannot verify user is non-root".'],
      ['.dockerignore included', 'Stops `COPY . .` from shipping .git, secrets and host-built dependencies into the image.'],
      ['Registry passwords via --password-stdin', 'Secrets never appear in the process list or job logs.'],
      ['Build & deploy gated to ' + c.branch, 'Feature branches and PRs run tests only.'],
      ['Supported runtimes only', 'Node 24, Python 3.12, Go 1.26 and Java 21. End-of-life images fail security scans on fixable CVEs.']
    ];
    if (c.lang === 'node') h.push(['Apps with no runtime dependencies build too', '`npm ci --omit=dev` creates no node_modules for them, which breaks the Dockerfile COPY; the folder is created up front.']);
    if (c.lang === 'node') h.push(['`--if-present` on lint/test', 'A project without a lint or test script doesn\'t fail the pipeline on day one.']);
    if (c.lang === 'python') h.push(['pytest exit code 5 tolerated', 'pytest exits 5 when it finds no tests, which turns a new repo red.']);
    if (c.lang === 'java') h.push(['JVM sized to the container', 'MaxRAMPercentage=75 plus a 768Mi limit avoids the classic OOMKilled loop.']);
    if (c.lang === 'go') h.push(['Static binary on distroless', 'CGO_ENABLED=0 avoids the "no such file or directory" crash of glibc binaries on minimal images.']);
    if (c.scan) h.push(['Trivy DB pulled from a mirror', 'The default ghcr.io DB download is rate-limited (TOOMANYREQUESTS); the AWS ECR mirror is not.'],
      ['Scan fails only on fixable CRITICALs', '--ignore-unfixed keeps the gate meaningful instead of permanently red.']);
    if (c.ci === 'github' && c.registry === 'builtin') h.push(['GHCR name lowercased', 'ghcr.io rejects repository names with uppercase letters.']);
    if (c.ci === 'gitlab') h.push(['dind TLS configured', 'DOCKER_TLS_CERTDIR="/certs" matches the docker:' + V.docker + '-dind defaults, avoiding the "connection refused :2375" hang.']);
    if (c.ci === 'jenkins') h.push(['Workspace ownership restored', 'Test containers run as root; files are chowned back so the next checkout doesn\'t fail with "permission denied".']);
    if (c.ci === 'bitbucket' && c.scan) h.push(['Scan via docker save', 'Bitbucket blocks mounting the Docker socket, so the image is scanned from a tarball.']);
    if (c.deploy === 'helm') h.push(['helm --atomic --wait', 'A deploy that never becomes ready rolls back automatically instead of leaving a broken release.'],
      ['One deploy at a time', 'Overlapping deploys cause Helm\'s "another operation is in progress" lock-up; the pipeline serialises them.'],
      ['TCP probes by default', 'No dependency on a /health endpoint you may not have yet.'],
      ['Pinned tool versions', 'Trivy ' + V.trivy + ' and Helm ' + V.helm + ' are pinned, so the pipeline doesn\'t change under you.']);
    h.push(['Dependency caching', 'Packages are cached between runs and keyed on ' + LANGS[c.lang].glCache.key + ', so pipelines stay fast without serving stale dependencies.']);
    if (c.envs === 'staging') h.push(['Build once, promote the same image', 'Production gets the exact image staging ran, by commit tag. Nothing is rebuilt between environments.']);
    if (c.envs === 'staging' && c.ci === 'jenkins') h.push(['Approval asked only on ' + c.branch, 'beforeInput makes Jenkins check the branch before pausing, so feature branches never wait for a click.']);
    if (c.hpa) h.push(['No tug-of-war with the autoscaler', 'replicas is left out of the Deployment when autoscaling is on, so each helm upgrade doesn\'t reset the pod count.']);
    if (c.ingress) h.push(['TLS issued automatically', 'cert-manager requests and renews the certificate from the Ingress annotation; no manual certificate handling.']);
    if (c.postgres || c.redis) h.push(['Services wait for healthchecks', 'The app starts after the database answers, and connects to the service name, not localhost.']);
    return h.map(x => ({ title: x[0], detail: x[1] }));
  }

  function readme(c, items) {
    const o = ['# Preflight for ' + c.app, '', 'Generated by PipelinePass for ' + CIS[c.ci].label + ' · ' + LANGS[c.lang].label + '.', '',
      'Tick these off before your first push.', ''];
    items.forEach(i => {
      o.push('- [ ] **' + i.area + ' — ' + i.title + '**  ', '  ' + i.detail);
      if (i.cmd) o.push('', '  ```sh', i.cmd.split('\n').map(l => '  ' + l).join('\n'), '  ```');
      o.push('');
    });
    return o.join('\n');
  }

  function generate(cfg) {
    const c = normalize(cfg);
    const files = {};
    files[CIS[c.ci].file] = ({ gitlab, github, jenkins, bitbucket })[c.ci](c);
    files['Dockerfile'] = dockerfile(c);
    files['.dockerignore'] = dockerignore(c);
    if (c.deploy === 'helm') Object.assign(files, chart(c));
    files['docker-compose.yml'] = compose(c);
    files['.env.example'] = envExample(c);
    const checklist = preflight(c);
    files['PREFLIGHT.md'] = readme(c, checklist);
    return { config: c, files, checklist, handled: handled(c) };
  }

  // Every distinct stack the generator can produce.
  function combos() {
    const out = [];
    for (const ci of Object.keys(CIS)) for (const lang of Object.keys(LANGS))
    for (const registry of CIS[ci].builtin ? ['builtin', 'generic'] : ['generic'])
    for (const scan of [true, false]) for (const lint of [true, false])
    for (const postgres of [true, false]) for (const redis of [true, false]) {
      const base = { ci, lang, registry, scan, lint, postgres, redis };
      out.push(Object.assign({ deploy: 'none' }, base));
      for (const envs of ['prod', 'staging']) for (const ingress of [true, false]) for (const hpa of [true, false])
        out.push(Object.assign({ deploy: 'helm', envs, ingress, hpa }, base));
    }
    return out;
  }

  const api = { generate, normalize, combos, LANGS, CIS, VERSIONS: V, TRIVY_FLAGS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PipelinePass = api;
})(this);

/* PipelinePass error library: real CI/CD and Kubernetes failures, their cause and the fix.
   Each entry: slug, title (the message people see), match (regexes tried against a pasted log),
   where, cause, fix (paragraphs; lines starting with "$ " are shown as commands), handled (PipelinePass output avoids it). */
(function (root) {
  'use strict';
  const E = [
    {
      slug: 'cannot-connect-to-docker-daemon',
      title: 'Cannot connect to the Docker daemon at tcp://docker:2375. Is the docker daemon running?',
      match: ['cannot connect to the docker daemon', 'docker:2375', 'docker:2376.*(refused|no such host)', 'error during connect'],
      where: 'GitLab CI with Docker-in-Docker',
      cause: 'The build job can\'t reach the docker:dind service. Either the runner isn\'t privileged (dind can\'t start), or the client and the dind service disagree about TLS: dind 19.03+ serves TLS on port 2376 when DOCKER_TLS_CERTDIR is set, while the client still talks plain HTTP to 2375.',
      fix: ['Set DOCKER_TLS_CERTDIR: "/certs" on the job and use matching docker and docker-dind versions (for example docker:27 with docker:27-dind). GitLab.com shared runners are already privileged.',
        'On a self-hosted runner, enable privileged mode in config.toml under [runners.docker]:',
        '$ privileged = true',
        'Then restart the runner.'],
      handled: true
    },
    {
      slug: 'imagepullbackoff',
      title: 'ImagePullBackOff / ErrImagePull',
      match: ['imagepullbackoff', 'errimagepull', 'failed to pull image', 'pull access denied', 'unauthorized: authentication required', 'manifest unknown'],
      where: 'Kubernetes',
      cause: 'The kubelet can\'t pull the image. The usual reasons: the registry is private and the pod has no imagePullSecret in its namespace, the tag doesn\'t exist (a typo or a push that failed), or the node can\'t reach the registry.',
      fix: ['Read the exact reason in the pod events:',
        '$ kubectl -n <namespace> describe pod <pod>',
        '"unauthorized" or "pull access denied" means credentials: create a pull secret in the same namespace and reference it in the pod spec (imagePullSecrets).',
        '$ kubectl -n <namespace> create secret docker-registry regcred --docker-server=<registry> --docker-username=<user> --docker-password=<token>',
        '"manifest unknown" or "not found" means the tag is wrong. Deploy the tag your pipeline actually pushed, such as the commit SHA.'],
      handled: true
    },
    {
      slug: 'runasnonroot-non-numeric-user',
      title: 'container has runAsNonRoot and image has non-numeric user (node), cannot verify user is non-root',
      match: ['non-numeric user', 'cannot verify user is non-root', 'createcontainerconfigerror.*nonroot'],
      where: 'Kubernetes',
      cause: 'The pod sets securityContext.runAsNonRoot: true, but the image\'s USER is a name like "node" or "app". The kubelet can\'t tell whether a name maps to UID 0, so it refuses to start the container.',
      fix: ['Use a numeric UID in the Dockerfile, for example:',
        '$ USER 1000',
        'Or set runAsUser in the pod\'s securityContext. The official node images use UID 1000 for "node".'],
      handled: true
    },
    {
      slug: 'runasnonroot-image-will-run-as-root',
      title: 'container has runAsNonRoot and image will run as root',
      match: ['image will run as root', 'runasnonroot and image will run as root'],
      where: 'Kubernetes',
      cause: 'The image has no USER instruction, so it runs as root, and the pod forbids that.',
      fix: ['Create an unprivileged user in the Dockerfile and switch to it with a numeric UID:',
        '$ RUN useradd --create-home --uid 10001 app',
        '$ USER 10001',
        'Make sure files the app writes to are owned by that user.'],
      handled: true
    },
    {
      slug: 'npm-ci-requires-package-lock',
      title: 'The `npm ci` command can only install with an existing package-lock.json',
      match: ['npm ci.*can only install', 'existing package-lock\\.json', 'package\\.json and package-lock\\.json.*in sync', 'npm-shrinkwrap'],
      where: 'Any CI running Node.js',
      cause: 'npm ci installs exactly what the lockfile says. With no package-lock.json in the repository, or one that doesn\'t match package.json, it stops instead of guessing.',
      fix: ['Generate the lockfile locally, commit it, and keep it in sync whenever dependencies change:',
        '$ npm install',
        '$ git add package-lock.json && git commit -m "Add lockfile"'],
      handled: false
    },
    {
      slug: 'copy-node-modules-not-found',
      title: 'COPY --from=deps /app/node_modules: "/app/node_modules": not found',
      match: ['/node_modules.*not found', 'failed to calculate checksum.*node_modules'],
      where: 'Docker multi-stage builds',
      cause: 'npm ci --omit=dev creates no node_modules folder when the app has no runtime dependencies, so the later COPY of that folder has nothing to copy.',
      fix: ['Create the folder in the install stage so it always exists:',
        '$ RUN npm ci --omit=dev && mkdir -p node_modules'],
      handled: true
    },
    {
      slug: 'pytest-exit-code-5',
      title: 'pytest: no tests ran (exit code 5)',
      match: ['no tests ran', 'exit code 5', 'collected 0 items'],
      where: 'Any CI running Python',
      cause: 'pytest exits with code 5 when it collects no tests. CI treats any non-zero code as a failure, so a new repository with no tests yet goes red.',
      fix: ['Treat "no tests" as success until you have tests:',
        '$ pytest || [ $? -eq 5 ]',
        'Or add one test file named test_*.py.'],
      handled: true
    },
    {
      slug: 'repository-name-must-be-lowercase',
      title: 'invalid reference format: repository name must be lowercase',
      match: ['repository name must be lowercase', 'invalid reference format'],
      where: 'docker build / push, often with ghcr.io',
      cause: 'Image names can\'t contain uppercase letters. On GitHub, building the name from ${{ github.repository }} breaks when the owner or repository has capitals.',
      fix: ['Lowercase the name in the shell before using it:',
        '$ echo "IMAGE=ghcr.io/${GITHUB_REPOSITORY,,}" >> "$GITHUB_ENV"'],
      handled: true
    },
    {
      slug: 'trivy-toomanyrequests',
      title: 'Trivy: failed to download vulnerability DB: TOOMANYREQUESTS',
      match: ['toomanyrequests', 'failed to download.*(vulnerability )?db', 'db download error', 'trivy-db.*rate'],
      where: 'Trivy in any CI',
      cause: 'Trivy downloads its vulnerability database from ghcr.io by default, and that endpoint rate-limits busy shared CI IP addresses.',
      fix: ['Point Trivy at a mirror:',
        '$ trivy image --db-repository public.ecr.aws/aquasecurity/trivy-db --java-db-repository public.ecr.aws/aquasecurity/trivy-java-db <image>',
        'For heavy use, cache the database between jobs as well.'],
      handled: true
    },
    {
      slug: 'helm-another-operation-in-progress',
      title: 'Error: UPGRADE FAILED: another operation (install/upgrade/rollback) is in progress',
      match: ['another operation \\(install/upgrade/rollback\\) is in progress', 'another operation.*in progress', 'pending-upgrade', 'pending-install'],
      where: 'Helm',
      cause: 'A previous helm upgrade was interrupted (a cancelled CI job, two deploys at once, a timeout) and left the release in a pending state. Helm refuses to touch it until that is resolved.',
      fix: ['Check the release history and roll back to the last good revision:',
        '$ helm -n <namespace> history <release>',
        '$ helm -n <namespace> rollback <release> <last-deployed-revision>',
        'To prevent it, allow only one deploy per environment at a time (GitLab resource_group, a GitHub concurrency group) and never cancel a running deploy job.'],
      handled: true
    },
    {
      slug: 'helm-has-no-deployed-releases',
      title: 'Error: UPGRADE FAILED: "<release>" has no deployed releases',
      match: ['has no deployed releases'],
      where: 'Helm',
      cause: 'The very first install of the release failed, so there\'s no successful revision for an upgrade to build on.',
      fix: ['Delete the failed release and install again:',
        '$ helm -n <namespace> uninstall <release>',
        'helm upgrade --install --atomic avoids this in future: a failed first install is removed automatically.'],
      handled: true
    },
    {
      slug: 'readiness-probe-connection-refused',
      title: 'Readiness probe failed: dial tcp <ip>:<port>: connect: connection refused',
      match: ['probe failed.*connection refused', 'readiness probe failed', 'liveness probe failed', 'connect: connection refused'],
      where: 'Kubernetes',
      cause: 'Nothing is listening where the probe checks. Most often the app listens on 127.0.0.1 or localhost instead of 0.0.0.0, listens on a different port than containerPort, or is still starting up.',
      fix: ['Make the server bind 0.0.0.0 and the port from the PORT environment variable, and make sure containerPort matches.',
        'For slow starters (JVM apps), raise initialDelaySeconds or add a startupProbe.',
        '$ kubectl -n <namespace> logs <pod>'],
      handled: true
    },
    {
      slug: 'oomkilled-exit-137',
      title: 'OOMKilled (exit code 137)',
      match: ['oomkilled', 'exit code 137', 'exitcode: 137', 'out of memory'],
      where: 'Kubernetes and Docker',
      cause: 'The container used more memory than its limit and the kernel killed it. Older or misconfigured JVMs are the classic case: they size the heap from the node\'s memory, not the container limit.',
      fix: ['Size the JVM to the container and give it a realistic limit:',
        '$ JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75"',
        'Then check real usage with kubectl top pod and set the memory limit about 30% above it.'],
      handled: true
    },
    {
      slug: 'exec-format-error',
      title: 'exec /usr/local/bin/docker-entrypoint.sh: exec format error',
      match: ['exec format error'],
      where: 'Kubernetes and Docker',
      cause: 'The image was built for a different CPU architecture than the node, typically on an Apple Silicon Mac (arm64) and run on amd64 nodes.',
      fix: ['Build for the target platform:',
        '$ docker buildx build --platform linux/amd64 -t <image> --push .',
        'Building in CI on amd64 runners avoids it altogether.'],
      handled: false
    },
    {
      slug: 'go-binary-no-such-file-or-directory',
      title: 'exec /app: no such file or directory (Go binary on Alpine or distroless)',
      match: ['exec /app: no such file or directory', 'exec .*: no such file or directory'],
      where: 'Docker with Go',
      cause: 'The binary was built with CGO enabled and links against glibc, which minimal images like Alpine and distroless static don\'t have. The "file" that\'s missing is the dynamic loader, not your binary.',
      fix: ['Build a static binary:',
        '$ CGO_ENABLED=0 go build -o /out/app .'],
      handled: true
    },
    {
      slug: 'jenkins-stage-skipped-when-branch',
      title: 'Jenkins: Stage "Deploy" skipped due to when conditional',
      match: ['skipped due to when conditional'],
      where: 'Jenkins declarative pipelines',
      cause: 'when { branch \'main\' } only works in Multibranch Pipeline jobs, where Jenkins knows the branch name. In a plain Pipeline job BRANCH_NAME is unset, so the condition is always false.',
      fix: ['Create the job as a Multibranch Pipeline, or compare GIT_BRANCH instead:',
        '$ when { expression { env.GIT_BRANCH == \'origin/main\' } }'],
      handled: true
    },
    {
      slug: 'bitbucket-docker-exceeded-memory',
      title: 'Bitbucket: Container \'docker\' exceeded memory limit',
      match: ["container 'docker' exceeded memory limit", 'exceeded memory limit'],
      where: 'Bitbucket Pipelines',
      cause: 'The Docker service gets 1 GB by default. Builds that compile inside docker build (Maven, Gradle, large npm installs) need more.',
      fix: ['Double the step size and give the Docker service more memory:',
        '$ size: 2x',
        '$ definitions: services: docker: memory: 3072'],
      handled: true
    },
    {
      slug: 'bitbucket-volume-not-allowed',
      title: 'Bitbucket: authorization denied by plugin pipelines: -v only supports $BITBUCKET_CLONE_DIR and its subdirectories',
      match: ['authorization denied by plugin pipelines', 'only supports \\$bitbucket_clone_dir'],
      where: 'Bitbucket Pipelines',
      cause: 'Bitbucket\'s Docker service blocks bind mounts outside the clone directory, including the Docker socket, so tools that mount /var/run/docker.sock can\'t run.',
      fix: ['Save the image to a file and point the tool at it, for example with Trivy:',
        '$ docker save -o image.tar "$IMAGE"',
        '$ trivy image --input image.tar'],
      handled: true
    },
    {
      slug: 'gitlab-identity-verification',
      title: 'GitLab: Identity verification is required in order to run CI jobs',
      match: ['identity verification is required', 'verify your identity', 'user validation required'],
      where: 'GitLab.com shared runners',
      cause: 'GitLab asks new accounts to verify their identity before they can use free shared runners, to stop crypto-mining abuse.',
      fix: ['Follow the verification prompt in GitLab (phone number or card), then press Run pipeline again. Your own runners aren\'t affected.'],
      handled: false
    },
    {
      slug: 'kubernetes-cluster-unreachable',
      title: 'Error: Kubernetes cluster unreachable: dial tcp <ip>:443: i/o timeout',
      match: ['kubernetes cluster unreachable', 'dial tcp .*:443: i/o timeout', 'unable to connect to the server'],
      where: 'Helm or kubectl in CI',
      cause: 'The runner can\'t reach the cluster\'s API server. Hosted runners connect over the public internet, so a private-only endpoint (private EKS, GKE or AKS), or an IP allowlist that doesn\'t include the runners, blocks them.',
      fix: ['Run deploy jobs on a self-hosted runner inside the network, or add the runners\' IP ranges to the API server allowlist.',
        'Check from the runner with:',
        '$ kubectl cluster-info'],
      handled: false
    },
    {
      slug: 'kubeconfig-exec-plugin-not-found',
      title: 'exec: executable aws not found / gke-gcloud-auth-plugin not found',
      match: ['executable aws not found', 'gke-gcloud-auth-plugin', 'exec plugin.*not found', 'getting credentials: exec'],
      where: 'Helm or kubectl in CI',
      cause: 'Kubeconfigs for EKS and GKE call an external program (aws, gke-gcloud-auth-plugin) to get a token. Slim images like alpine/helm don\'t contain it.',
      fix: ['Use a kubeconfig built on a service account token for CI, which needs no plugin:',
        '$ kubectl -n <namespace> create serviceaccount ci-deployer',
        '$ kubectl -n <namespace> create token ci-deployer --duration=8760h',
        'Bind it to a Role that can manage the namespace, or use an image that includes the cloud CLI.'],
      handled: false
    },
    {
      slug: 'helm-forbidden-secrets',
      title: 'Error: query: failed to query with labels: secrets is forbidden: User cannot list resource "secrets"',
      match: ['secrets is forbidden', 'cannot list resource "secrets"', 'is forbidden: user'],
      where: 'Helm',
      cause: 'Helm 3 stores release history as Secrets in the release namespace. The deploy identity can manage Deployments but not Secrets.',
      fix: ['Grant the CI identity rights to Secrets (and everything the chart creates) in that namespace, for example by binding the built-in admin ClusterRole to it in that namespace:',
        '$ kubectl -n <namespace> create rolebinding ci-deployer --clusterrole=admin --serviceaccount=<namespace>:ci-deployer'],
      handled: false
    },
    {
      slug: 'ghcr-permission-denied-write-package',
      title: 'denied: permission_denied: write_package',
      match: ['permission_denied: write_package', 'installation not allowed to create organization package', 'denied: permission_denied'],
      where: 'GitHub Actions pushing to ghcr.io',
      cause: 'The workflow\'s GITHUB_TOKEN has no packages: write permission, or the package already exists and isn\'t linked to this repository.',
      fix: ['Grant the permission in the workflow:',
        '$ permissions: { contents: read, packages: write }',
        'If the package already exists, open its settings on GitHub and give this repository write access under Manage Actions access.'],
      handled: true
    },
    {
      slug: 'hpa-unable-to-get-metrics',
      title: 'HPA: unable to get metrics for resource cpu: no metrics returned from resource metrics API',
      match: ['unable to get metrics for resource', 'failed to get cpu utilization', 'missing request for cpu', 'no metrics returned'],
      where: 'Kubernetes autoscaling',
      cause: 'The HorizontalPodAutoscaler can\'t compute CPU utilisation: metrics-server isn\'t installed, or the containers have no CPU request to compare against.',
      fix: ['Install metrics-server if kubectl top pods fails:',
        '$ kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml',
        'And give every container a CPU request in resources.requests.'],
      handled: true
    },
    {
      slug: 'go-stdlib-critical-cve',
      title: 'Trivy: stdlib CRITICAL vulnerability in an end-of-life Go version',
      match: ['stdlib.*critical', 'critical.*stdlib'],
      where: 'Trivy scans of Go images',
      cause: 'The binary was built with a Go release that no longer gets security fixes. Trivy reports CVEs in the standard library that are only fixed in supported releases.',
      fix: ['Build with a supported Go version (the two newest releases), for example:',
        '$ FROM golang:1.26 AS build'],
      handled: true
    }
  ];

  function norm(s) { return String(s || '').toLowerCase(); }

  // Rank entries for a pasted log or a few words. Regex hits count most; plain word overlap breaks ties.
  function lookup(text) {
    const t = norm(text);
    if (!t.trim()) return [];
    const words = t.split(/[^a-z0-9]+/).filter(w => w.length > 2);
    return E.map(e => {
      let score = 0;
      for (const m of e.match) { try { if (new RegExp(m, 'i').test(t)) score += 10; } catch (x) {} }
      const hay = norm(e.title + ' ' + e.where + ' ' + e.cause);
      for (const w of new Set(words)) if (hay.includes(w)) score += 1;
      return { e, score };
    }).filter(x => x.score >= 2).sort((a, b) => b.score - a.score).slice(0, 5).map(x => x.e);
  }

  const api = { ERRORS: E, lookup };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PipelinePassErrors = api;
})(this);

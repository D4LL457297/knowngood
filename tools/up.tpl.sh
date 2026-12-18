#!/usr/bin/env bash
# PipelinePass setup helper for @APP@ (@LABEL@)
# Does the one-time setup your pipeline needs, so the first push goes green.
# Safe to run again. Nothing is sent anywhere except your own @CINAME@@HELMNAME@.
#   ./pipelinepass-up.sh            run it
#   ./pipelinepass-up.sh --dry-run  only show what it would change
# Answers can be preset as environment variables (PP_REGISTRY, PP_REGISTRY_PASSWORD, ...) to run it unattended.
# shellcheck disable=SC2043,SC2034  # single-namespace loops and values used only in some stacks
set -euo pipefail

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1
cd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
umask 077
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if [ -t 1 ]; then B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; N=$'\033[0m'; else B=; G=; Y=; R=; N=; fi
LEFT=()
step() { printf '\n%s▸ %s%s\n' "$B" "$*" "$N"; }
ok()   { printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*"; }
todo() { LEFT+=("$*"); warn "$*"; }
die()  { printf '\n%s✗ %s%s\n' "$R" "$*" "$N" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is not installed. $2"; }
run()  { if [ "$DRY" = 1 ]; then printf '  %s·%s would run: %s\n' "$Y" "$N" "$*"; else "$@"; fi; }
TTY=/dev/tty
{ : <"$TTY"; } 2>/dev/null || TTY=/dev/stdin
# ask VAR "Question" "default": uses $VAR if already set, otherwise asks.
ask() {
  local var="$1" q="$2" d="${3:-}" a
  if [ -n "${!var:-}" ]; then return 0; fi
  printf '  %s%s: ' "$q" "${d:+ [$d]}" >&2
  IFS= read -r a <"$TTY" || true
  printf -v "$var" '%s' "${a:-$d}"
}
# secret VAR "Question": hidden input, never echoed or passed as a command argument.
secret() {
  local var="$1" q="$2" a
  if [ -n "${!var:-}" ]; then return 0; fi
  printf '  %s (hidden): ' "$q" >&2
  IFS= read -rs a <"$TTY" || true
  printf '\n' >&2
  printf -v "$var" '%s' "$a"
}
jesc() { local s="$1"; s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; printf '%s' "$s"; }
confirm() {
  local a
  if [ "${PP_YES:-}" = 1 ]; then return 0; fi
  printf '  %s [Y/n]: ' "$1" >&2
  IFS= read -r a <"$TTY" || true
  case "$a" in [nN]*) return 1 ;; *) return 0 ;; esac
}

printf '%sPipelinePass setup for @APP@%s\n%s\n' "$B" "$N" "@LABEL@"
[ "$DRY" = 1 ] && printf '%sDry run: nothing will be changed.%s\n' "$Y" "$N"

# ------------------------------------------------------------------ 1. project
step "Checking your project"
[ -f "@CIFILE@" ] || die "@CIFILE@ is missing. Run this from your repository root after adding the PipelinePass files."
#@if node
[ -f package.json ] || die "No package.json here. Run this from your Node.js project's root folder."
if [ -f package-lock.json ]; then ok "package-lock.json is there"
else
  need npm "Install Node.js 24 from https://nodejs.org"
  run npm install --package-lock-only --no-audit --no-fund >/dev/null && ok "Created package-lock.json"
fi
grep -q '"start"' package.json 2>/dev/null || [ -f server.js ] || warn "The container starts your app with \"@START@\". Check that file exists, or change the start command on pipelinepass.com."
#@end
#@if python
[ -f requirements.txt ] || die "No requirements.txt here. Create one (pip freeze > requirements.txt) and run this again."
#@if gunicorn
if grep -qi '^gunicorn' requirements.txt; then ok "gunicorn is in requirements.txt"
else
  if [ "$DRY" = 1 ]; then printf '  · would add gunicorn to requirements.txt\n'; else printf '\ngunicorn\n' >> requirements.txt; fi
  ok "Added gunicorn to requirements.txt (it starts your app in the container)"
fi
#@end
ok "requirements.txt is there"
#@end
#@if go
[ -f go.mod ] || die "No go.mod here. Run this from your Go module's root folder (go mod init your/module)."
ok "go.mod is there"
#@end
#@if java
[ -f pom.xml ] || die "No pom.xml here. Run this from your Maven project's root folder."
ok "pom.xml is there"
#@end
ok "Your app should listen on 0.0.0.0, port @PORT@ (the PORT variable is set for you)"

#@if generic
# ------------------------------------------------------------------ 2. registry
step "Your container registry (where the app's image is stored)"
printf '  Docker Hub works: use an access token from https://app.docker.com/settings/personal-access-tokens\n'
ask PP_REGISTRY "Registry" "docker.io"
ask PP_REGISTRY_USER "Registry username" "$(whoami)"
ask PP_REGISTRY_IMAGE "Image name" "$PP_REGISTRY/$PP_REGISTRY_USER/@APP@"
secret PP_REGISTRY_PASSWORD "Registry password or access token"
[ -n "$PP_REGISTRY_PASSWORD" ] || die "A registry password or token is needed."
if command -v docker >/dev/null 2>&1 && [ "$DRY" = 0 ]; then
  if printf '%s' "$PP_REGISTRY_PASSWORD" | docker login "$PP_REGISTRY" -u "$PP_REGISTRY_USER" --password-stdin >/dev/null 2>&1; then
    ok "Logged in to $PP_REGISTRY, the credentials work"; docker logout "$PP_REGISTRY" >/dev/null 2>&1 || true
  else die "Logging in to $PP_REGISTRY as $PP_REGISTRY_USER failed. Check the username and token."; fi
fi
PULL_SERVER="$PP_REGISTRY"; PULL_USER="$PP_REGISTRY_USER"; PULL_PASS="$PP_REGISTRY_PASSWORD"
#@end

#@if github
# ------------------------------------------------------------------ GitHub CLI
need gh "Install the GitHub CLI: https://cli.github.com, then run: gh auth login"
gh auth status >/dev/null 2>&1 || die "Sign in first: gh auth login"
REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null)" || die "This folder isn't linked to a GitHub repository. Push it to GitHub first."
#@end
#@if gitlab
# ------------------------------------------------------------------ GitLab CLI
need glab "Install the GitLab CLI: https://gitlab.com/gitlab-org/cli, then run: glab auth login"
glab auth status >/dev/null 2>&1 || die "Sign in first: glab auth login"
GL_PROJECT="$(glab api projects/:fullpath 2>/dev/null)" || die "This folder isn't linked to a GitLab project. Push it to GitLab first."
#@end

#@if helm
# ------------------------------------------------------------------ 3. cluster
step "Your Kubernetes cluster"
need kubectl "Install kubectl: https://kubernetes.io/docs/tasks/tools/"
need helm "Install Helm 3: https://helm.sh/docs/intro/install/"
CTX="$(kubectl config current-context 2>/dev/null)" || die "kubectl has no current cluster. Connect to your cluster first (for example: aws eks update-kubeconfig, gcloud container clusters get-credentials, az aks get-credentials)."
confirm "Set up the cluster \"$CTX\"?" || die "Switch with: kubectl config use-context <name>, then run this again."
kubectl version >/dev/null 2>&1 || die "Can't reach the cluster \"$CTX\". Check your VPN or credentials."
SERVER="$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')"
#@if !jenkins
case "$SERVER" in
  *://10.*|*://192.168.*|*://172.1[6-9].*|*://172.2[0-9].*|*://172.3[01].*|*://127.*|*://localhost*|*.internal*|*.local:*|*.local/*)
    todo "The cluster address $SERVER looks private. Hosted @CINAME@ runners can't reach it: use a self-hosted runner inside your network, or enable the cluster's public endpoint." ;;
esac
#@end
for ns in @NSS@; do
  if kubectl get namespace "$ns" >/dev/null 2>&1; then ok "Namespace $ns exists"
  else run kubectl create namespace "$ns" >/dev/null && ok "Created namespace $ns"; fi
done

# A dedicated deploy account that can only manage these namespaces. Works on EKS/GKE/AKS too,
# where your own kubeconfig uses a login plugin that CI doesn't have.
cat > "$TMP/deployer.yaml" <<EOF
apiVersion: v1
kind: ServiceAccount
metadata:
  name: pipelinepass-deployer
  namespace: @NS@
---
apiVersion: v1
kind: Secret
type: kubernetes.io/service-account-token
metadata:
  name: pipelinepass-deployer-token
  namespace: @NS@
  annotations:
    kubernetes.io/service-account.name: pipelinepass-deployer
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: pipelinepass-namespaces
rules:
  - apiGroups: [""]
    resources: [namespaces]
    verbs: [get, create]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: pipelinepass-deployer-@NS@
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: pipelinepass-namespaces
subjects:
  - kind: ServiceAccount
    name: pipelinepass-deployer
    namespace: @NS@
EOF
for ns in @NSS@; do
  cat >> "$TMP/deployer.yaml" <<EOF
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: pipelinepass-deployer
  namespace: $ns
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: admin
subjects:
  - kind: ServiceAccount
    name: pipelinepass-deployer
    namespace: @NS@
EOF
done
run kubectl apply -f "$TMP/deployer.yaml" >/dev/null
ok "Deploy account pipelinepass-deployer can manage: @NSS@"
KCFG="$TMP/deploy-kubeconfig"
if [ "$DRY" = 1 ]; then printf 'dry-run\n' > "$KCFG"
else
  TOKEN=""
  for _ in $(seq 1 20); do
    TOKEN="$(kubectl -n @NS@ get secret pipelinepass-deployer-token -o jsonpath='{.data.token}' 2>/dev/null || true)"
    [ -n "$TOKEN" ] && break; sleep 1
  done
  [ -n "$TOKEN" ] || die "The cluster didn't issue a token for pipelinepass-deployer."
  CA="$(kubectl -n @NS@ get secret pipelinepass-deployer-token -o jsonpath='{.data.ca\.crt}')"
  TOKEN="$(printf '%s' "$TOKEN" | base64 -d 2>/dev/null || printf '%s' "$TOKEN" | base64 -D)"
  cat > "$KCFG" <<EOF
apiVersion: v1
kind: Config
clusters:
  - name: cluster
    cluster:
      server: $SERVER
      certificate-authority-data: $CA
users:
  - name: pipelinepass-deployer
    user:
      token: $TOKEN
contexts:
  - name: deploy
    context:
      cluster: cluster
      user: pipelinepass-deployer
      namespace: @NS@
current-context: deploy
EOF
  KUBECONFIG="$KCFG" kubectl -n @NS@ auth can-i create deployments >/dev/null 2>&1 && ok "Deploy kubeconfig works" || die "The deploy kubeconfig was created but can't create deployments."
fi

#@if gitlab&builtin
step "Pull access to GitLab's registry for the cluster"
if [ "$DRY" = 1 ]; then printf '  · would create a read-only deploy token\n'; PULL_USER=x; PULL_PASS=x; PULL_SERVER=registry.gitlab.com
else
  PULL_SERVER="$(printf '%s' "$GL_PROJECT" | sed -n 's/.*"container_registry_image_prefix":"\([^/"]*\).*/\1/p')"
  [ -n "$PULL_SERVER" ] || PULL_SERVER=registry.gitlab.com
  DT="$(glab api --method POST projects/:fullpath/deploy_tokens -f name="pipelinepass-pull-$(date +%s)" -f 'scopes[]=read_registry' 2>/dev/null || true)"
  PULL_USER="$(printf '%s' "$DT" | sed -n 's/.*"username":"\([^"]*\)".*/\1/p')"
  PULL_PASS="$(printf '%s' "$DT" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
  if [ -n "$PULL_PASS" ]; then ok "Created a read-only deploy token ($PULL_USER)"
  else
    warn "Couldn't create a deploy token (you need the Maintainer role). Create one with read_registry scope:"
    warn "Settings → Repository → Deploy tokens. Then enter it here."
    ask PULL_USER "Deploy token username"; secret PULL_PASS "Deploy token"
  fi
fi
#@end
#@if github&builtin
step "Pull access to GitHub's registry (ghcr.io) for the cluster"
printf '  Create a token with only the read:packages scope: https://github.com/settings/tokens/new?scopes=read:packages&description=pipelinepass-pull\n'
PULL_SERVER=ghcr.io
PULL_USER="$(gh api user -q .login)"
secret PP_GHCR_TOKEN "Paste the read:packages token (leave empty if the package is public)"
PULL_PASS="${PP_GHCR_TOKEN:-}"
#@end
if [ -n "${PULL_PASS:-}" ]; then
  for ns in @NSS@; do
    if [ "$DRY" = 1 ]; then printf '  · would create pull secret regcred in %s\n' "$ns"; continue; fi
    # Built from a file so the token never shows up in the process list.
    AUTH="$(printf '%s:%s' "$PULL_USER" "$PULL_PASS" | base64 | tr -d '\n')"
    printf '{"auths":{"%s":{"username":"%s","password":"%s","auth":"%s"}}}' "$(jesc "$PULL_SERVER")" "$(jesc "$PULL_USER")" "$(jesc "$PULL_PASS")" "$AUTH" > "$TMP/dockerconfig.json"
    kubectl -n "$ns" create secret generic regcred --type=kubernetes.io/dockerconfigjson \
      --from-file=.dockerconfigjson="$TMP/dockerconfig.json" --dry-run=client -o yaml > "$TMP/regcred.yaml"
    kubectl apply -f "$TMP/regcred.yaml" >/dev/null && ok "Pull secret regcred is in $ns"
  done
else
  warn "No pull token, so no regcred: fine for a public image, otherwise pods wait in ImagePullBackOff."
fi

#@if ingress
step "Web address with HTTPS"
# No --wait: on clusters without a cloud load balancer it would wait forever for an external IP.
run helm upgrade --install traefik traefik --repo https://traefik.github.io/charts --namespace traefik --create-namespace >/dev/null
ok "Traefik (the front door for web traffic) is installed"
run helm upgrade --install cert-manager cert-manager --repo https://charts.jetstack.io --namespace cert-manager --create-namespace --set crds.enabled=true --wait >/dev/null
ok "cert-manager (free HTTPS certificates) is installed"
ask PP_EMAIL "Email for Let's Encrypt certificate notices" "$(git config user.email 2>/dev/null || true)"
cat > "$TMP/issuer.yaml" <<EOF
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-prod
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: $PP_EMAIL
    privateKeySecretRef:
      name: letsencrypt-prod
    solvers:
      - http01:
          ingress:
            ingressClassName: traefik
EOF
if [ "$DRY" = 1 ]; then run kubectl apply -f "$TMP/issuer.yaml"
else  # cert-manager's webhook can take a few seconds to accept requests after install
  for i in $(seq 1 12); do kubectl apply -f "$TMP/issuer.yaml" >/dev/null 2>&1 && break; [ "$i" = 12 ] && die "cert-manager didn't accept the certificate issuer."; sleep 5; done
fi
ok "Certificate issuer letsencrypt-prod is ready"
ADDR=""
if [ "$DRY" = 0 ]; then
  for _ in $(seq 1 "${PP_LB_TRIES:-36}"); do
    ADDR="$(kubectl -n traefik get service traefik -o jsonpath='{.status.loadBalancer.ingress[0].ip}{.status.loadBalancer.ingress[0].hostname}' 2>/dev/null || true)"
    [ -n "$ADDR" ] && break; sleep 5
  done
fi
for h in @HOSTS@; do
  if [ -z "$ADDR" ]; then todo "Point $h at Traefik's address once it has one: kubectl -n traefik get service traefik"
  elif command -v dig >/dev/null 2>&1 && grep -qxF "$ADDR" <<< "$(dig +short "$h")"; then ok "$h already points at $ADDR"
  else
    case "$ADDR" in *[a-z]*) todo "Add a DNS record where you bought your domain: $h  CNAME  $ADDR" ;;
                    *)      todo "Add a DNS record where you bought your domain: $h  A  $ADDR" ;; esac
  fi
done
#@end
#@if hpa
step "Autoscaling"
if kubectl top nodes >/dev/null 2>&1; then ok "metrics-server is running"
else
  run kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml >/dev/null
  ok "Installed metrics-server (the autoscaler reads CPU from it)"
fi
#@end
#@end

# ------------------------------------------------------------------ 4. CI
step "Connecting @CINAME@"
#@if github
ok "Repository $REPO"
DEF="$(gh repo view --json defaultBranchRef -q .defaultBranchRef.name 2>/dev/null || true)"
if [ -n "$DEF" ] && [ "$DEF" != "@BRANCH@" ]; then todo "Your default branch is $DEF but the pipeline deploys from @BRANCH@. Rename it, or change the branch on pipelinepass.com."; else ok "Deploys run on pushes to @BRANCH@"; fi
ghsecret() { if [ "$DRY" = 1 ]; then printf '  · would set secret %s\n' "$1"; else printf '%s' "$2" | gh secret set "$1" >/dev/null; fi; ok "Secret $1 saved"; }
ghvar() { run gh variable set "$1" --body "$2" >/dev/null; ok "Variable $1 = $2"; }
#@if generic
ghvar REGISTRY "$PP_REGISTRY"
ghvar REGISTRY_IMAGE "$PP_REGISTRY_IMAGE"
ghsecret REGISTRY_USER "$PP_REGISTRY_USER"
ghsecret REGISTRY_PASSWORD "$PP_REGISTRY_PASSWORD"
#@end
#@if builtin
ok "Images go to ghcr.io with the built-in GITHUB_TOKEN, nothing to add"
#@end
#@if helm
ghsecret KUBECONFIG_B64 "$(base64 < "$KCFG" | tr -d '\n')"
#@end
#@if staging
if [ "$DRY" = 1 ]; then printf '  · would require your approval on the production environment\n'
else
  UID_="$(gh api user -q .id)"
  if printf '{"reviewers":[{"type":"User","id":%s}]}' "$UID_" | gh api -X PUT "repos/$REPO/environments/production" --input - >/dev/null 2>&1; then
    ok "Production waits for your approval after staging"
  else todo "Couldn't add you as a required reviewer of the production environment (private repos need GitHub Pro or Team). Without it, production deploys right after staging."; fi
fi
#@end
#@end
#@if gitlab
case "$GL_PROJECT" in *'"web_url":"https://gitlab.com/'*) ok "GitLab.com runners can build images, nothing to change" ;;
  *) todo "Self-hosted GitLab: the runner must allow Docker-in-Docker (privileged = true under [runners.docker] in config.toml)." ;; esac
glvar() {  # glvar KEY VALUE [flags]: replaces the variable, value goes through stdin
  local k="$1" v="$2"; shift 2
  if [ "$DRY" = 1 ]; then printf '  · would set CI/CD variable %s\n' "$k"; return; fi
  glab variable delete "$k" >/dev/null 2>&1 || true
  printf '%s' "$v" > "$TMP/val"
  glab variable set "$k" "$@" < "$TMP/val" >/dev/null 2>&1 || {
    [ "${1:-}" = "--masked" ] && shift && glab variable set "$k" "$@" < "$TMP/val" >/dev/null && warn "$k couldn't be masked (too short or has special characters), saved unmasked" && return
    die "Couldn't save the CI/CD variable $k. You need the Maintainer role."; }
  ok "CI/CD variable $k saved"
}
#@if builtin
run glab api --method PUT projects/:fullpath -f container_registry_access_level=enabled >/dev/null
ok "Container registry is switched on"
#@end
#@if generic
glvar REGISTRY "$PP_REGISTRY"
glvar REGISTRY_IMAGE "$PP_REGISTRY_IMAGE"
glvar REGISTRY_USER "$PP_REGISTRY_USER"
glvar REGISTRY_PASSWORD "$PP_REGISTRY_PASSWORD" --masked
#@end
#@if helm
glvar KUBECONFIG "$(cat "$KCFG")" --type file
#@end
#@if staging
ok "Production is a manual job: press ▶ on deploy_production after checking staging"
#@end
#@end
#@if bitbucket
REMOTE="$(git remote get-url origin 2>/dev/null || true)"
PP_BB_REPO="${PP_BB_REPO:-$(printf '%s' "$REMOTE" | sed -n 's#.*bitbucket.org[:/]\([^/]*/[^/]*\)$#\1#p' | sed 's/\.git$//')}"
ask PP_BB_REPO "Bitbucket workspace/repository (like acme/my-app)"
case "$PP_BB_REPO" in */*) ok "Repository $PP_BB_REPO" ;; *) die "Give the repository as workspace/repository." ;; esac
printf '  Create an API token with Pipelines and Repository write scopes: https://id.atlassian.com/manage-profile/security/api-tokens\n'
ask PP_BB_USER "Your Atlassian account email (or Bitbucket username for an app password)"
secret PP_BB_TOKEN "API token (or app password)"
printf 'user = "%s:%s"\n' "$PP_BB_USER" "$PP_BB_TOKEN" > "$TMP/curlrc"
BBR="https://api.bitbucket.org/2.0/repositories/$PP_BB_REPO"
bb() { curl -sS -K "$TMP/curlrc" -H 'Content-Type: application/json' -o "$TMP/resp" -w '%{http_code}' "$@"; }
bbvar() {  # bbvar KEY VALUE secured(true|false)
  if [ "$DRY" = 1 ]; then printf '  · would set repository variable %s\n' "$1"; return; fi
  printf '{"key":"%s","value":"%s","secured":%s}' "$1" "$(jesc "$2")" "$3" > "$TMP/body"
  local code; code="$(bb -X POST "$BBR/pipelines_config/variables/" -d @"$TMP/body")"
  if [ "$code" = 409 ] || grep -q 'already exists' "$TMP/resp" 2>/dev/null; then
    bb "$BBR/pipelines_config/variables/?pagelen=100" >/dev/null
    local uuid; uuid="$(python3 -c 'import json,sys; print(next((v["uuid"] for v in json.load(open(sys.argv[1]))["values"] if v["key"]==sys.argv[2]), ""))' "$TMP/resp" "$1" 2>/dev/null || true)"
    [ -n "$uuid" ] && code="$(bb -X PUT "$BBR/pipelines_config/variables/$uuid" -d @"$TMP/body")"
  fi
  case "$code" in 2*) ok "Repository variable $1 saved" ;; *) die "Bitbucket refused to save $1 (HTTP $code). Check the token's scopes." ;; esac
}
if [ "$DRY" = 1 ]; then printf '  · would enable Pipelines\n'
else
  code="$(bb -X PUT "$BBR/pipelines_config" -d '{"enabled":true}')"
  case "$code" in 2*) ok "Pipelines are enabled" ;; 401|403) die "Bitbucket rejected the token (HTTP $code)." ;; *) die "Couldn't enable Pipelines (HTTP $code)." ;; esac
fi
bbvar REGISTRY "$PP_REGISTRY" false
bbvar REGISTRY_IMAGE "$PP_REGISTRY_IMAGE" false
bbvar REGISTRY_USER "$PP_REGISTRY_USER" false
bbvar REGISTRY_PASSWORD "$PP_REGISTRY_PASSWORD" true
#@if helm
bbvar KUBECONFIG_B64 "$(base64 < "$KCFG" | tr -d '\n')" true
#@end
#@if staging
ok "Production is a manual step: press Deploy after checking staging"
#@end
#@end
#@if jenkins
need curl "Install curl."
need java "The Jenkins CLI needs Java 17+ on this computer."
ask PP_JENKINS_URL "Jenkins address (like https://jenkins.example.com)"
PP_JENKINS_URL="${PP_JENKINS_URL%/}"
ask PP_JENKINS_USER "Your Jenkins username"
printf '  Make an API token in Jenkins: your name (top right) → Security → API Token → Add new token\n'
secret PP_JENKINS_TOKEN "Jenkins API token"
printf '%s:%s' "$PP_JENKINS_USER" "$PP_JENKINS_TOKEN" > "$TMP/auth"
curl -fsSL "$PP_JENKINS_URL/jnlpJars/jenkins-cli.jar" -o "$TMP/cli.jar" || die "Couldn't reach $PP_JENKINS_URL from this computer."
jcli() { java -jar "$TMP/cli.jar" -s "$PP_JENKINS_URL" -auth @"$TMP/auth" "$@"; }
jcli who-am-i >/dev/null 2>&1 || die "Jenkins didn't accept that username and token."
ok "Connected to $PP_JENKINS_URL"
xesc() { local s="$1"; s="${s//&/&amp;}"; s="${s//</&lt;}"; s="${s//>/&gt;}"; s="${s//\"/&quot;}"; printf '%s' "$s"; }
jcred() {  # jcred ID FILE: creates or updates a global credential
  if [ "$DRY" = 1 ]; then printf '  · would save credential %s\n' "$1"; return; fi
  jcli create-credentials-by-xml system::system::jenkins _ < "$2" >/dev/null 2>&1 \
    || jcli update-credentials-by-xml system::system::jenkins _ "$1" < "$2" >/dev/null 2>&1 \
    || die "Couldn't save the credential $1. Your Jenkins user needs Credentials/Create rights."
  ok "Credential $1 saved"
}
cat > "$TMP/reg.xml" <<EOF
<com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>registry-creds</id>
  <description>PipelinePass: push to $(xesc "$PP_REGISTRY")</description>
  <username>$(xesc "$PP_REGISTRY_USER")</username>
  <password>$(xesc "$PP_REGISTRY_PASSWORD")</password>
</com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
EOF
jcred registry-creds "$TMP/reg.xml"
#@if helm
cat > "$TMP/kube.xml" <<EOF
<org.jenkinsci.plugins.plaincredentials.impl.FileCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>kubeconfig</id>
  <description>PipelinePass: deploy account for @NSS@</description>
  <fileName>kubeconfig</fileName>
  <secretBytes>$(base64 < "$KCFG" | tr -d '\n')</secretBytes>
</org.jenkinsci.plugins.plaincredentials.impl.FileCredentialsImpl>
EOF
jcred kubeconfig "$TMP/kube.xml"
#@end
if [ "$DRY" = 1 ]; then printf '  · would set REGISTRY and IMAGE in Jenkinsfile\n'
else
  sed -e "s#^\(    REGISTRY = \)'[^']*'#\1'$PP_REGISTRY'#" -e "s#^\(    IMAGE    = \)'[^']*'#\1'$PP_REGISTRY_IMAGE'#" Jenkinsfile > "$TMP/Jenkinsfile" && cat "$TMP/Jenkinsfile" > Jenkinsfile
fi
ok "Jenkinsfile pushes to $PP_REGISTRY_IMAGE"
PP_GIT_URL="${PP_GIT_URL:-$(git remote get-url origin 2>/dev/null || true)}"
ask PP_GIT_URL "Git URL Jenkins should clone"
[ -n "$PP_GIT_URL" ] || die "Jenkins needs the repository's git URL."
GIT_URL="$PP_GIT_URL"
ask PP_JENKINS_GIT_CRED "Jenkins credential ID for cloning (leave empty for a public repo)" ""
cat > "$TMP/job.xml" <<EOF
<org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject plugin="workflow-multibranch">
  <description>@APP@, set up by PipelinePass</description>
  <sources class="jenkins.branch.MultiBranchProject\$BranchSourceList">
    <data>
      <jenkins.branch.BranchSource>
        <source class="jenkins.plugins.git.GitSCMSource">
          <id>pipelinepass-@APP@</id>
          <remote>$(xesc "$GIT_URL")</remote>
          <credentialsId>$(xesc "$PP_JENKINS_GIT_CRED")</credentialsId>
          <traits><jenkins.plugins.git.traits.BranchDiscoveryTrait/></traits>
        </source>
      </jenkins.branch.BranchSource>
    </data>
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
  </sources>
  <factory class="org.jenkinsci.plugins.workflow.multibranch.WorkflowBranchProjectFactory">
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
    <@SP@>Jenkinsfile</@SP@>
  </factory>
</org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject>
EOF
if [ "$DRY" = 1 ]; then printf '  · would create the Multibranch Pipeline job @APP@\n'
elif jcli get-job "@APP@" >/dev/null 2>&1; then jcli update-job "@APP@" < "$TMP/job.xml" >/dev/null && ok "Updated the Multibranch Pipeline job @APP@"
else jcli create-job "@APP@" < "$TMP/job.xml" >/dev/null && ok "Created the Multibranch Pipeline job @APP@"; fi
todo "Check that the Jenkins agent has Docker@JKHELM@ (docker version@JKHELMCMD@ in a test job)."
#@end

# ------------------------------------------------------------------ 5. ship it
step "First push"
FILES=(@FILES@)
if [ "$DRY" = 1 ]; then printf '  · would offer to commit and push the PipelinePass files\n'
elif ! git rev-parse --git-dir >/dev/null 2>&1; then todo "This folder isn't a git repository yet. Commit the files and push to @BRANCH@."
elif [ -z "$(git status --porcelain -- "${FILES[@]}" requirements.txt package-lock.json Jenkinsfile 2>/dev/null)" ]; then ok "Files are already committed"
elif confirm "Commit the PipelinePass files and push now? This starts your first pipeline."; then
  git add -- "${FILES[@]}" 2>/dev/null || true
  git add -- requirements.txt package-lock.json 2>/dev/null || true
  git commit -m "Add PipelinePass pipeline" >/dev/null && ok "Committed"
  BR="$(git rev-parse --abbrev-ref HEAD)"
  git push -u origin HEAD && ok "Pushed $BR"
  [ "$BR" = "@BRANCH@" ] || todo "You pushed $BR. Deploys only run from @BRANCH@: merge it there when you're ready."
else todo "Commit the files and push to @BRANCH@ when you're ready."; fi

printf '\n'
if [ "${#LEFT[@]}" -eq 0 ]; then
  printf '%s%s✓ All set.%s Every push to @BRANCH@ now tests, builds@SHIPS@.\n' "$B" "$G" "$N"
else
  printf '%sAlmost there. Left for you:%s\n' "$B" "$N"
  i=1; for t in "${LEFT[@]}"; do printf '  %d. %s\n' "$i" "$t"; i=$((i+1)); done
fi

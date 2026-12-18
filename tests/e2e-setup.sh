#!/usr/bin/env bash
# End-to-end test of pipelinepass-up.sh against a real Kubernetes cluster (kind in CI).
# The CI platform (gh) is a recording stub; kubectl and helm are real. Then the pipeline's own
# deploy step is run with the kubeconfig the helper uploaded, to prove the deploy account works.
#   tests/e2e-setup.sh <path-to-kind-loaded-image:tag>
set -euo pipefail
IMAGE_REPO="${1%%:*}"; IMAGE_TAG="${1##*:}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="$(mktemp -d)"; STUB="$W/stub"; LOG="$W/gh.log"; mkdir -p "$STUB" "$W/repo" "$W/captured"
fail() { echo "FAIL: $*"; exit 1; }
pass() { echo "PASS: $*"; }

# gh stub: answers the helper's questions and records every secret it is given
cat > "$STUB/gh" <<STUBEOF
#!/usr/bin/env bash
echo "gh \$*" >> "$LOG"
case "\$*" in
  "auth status") exit 0 ;;
  *nameWithOwner*) echo acme/kg-sample ;;
  *defaultBranchRef*) echo main ;;
  "api user -q .login") echo acme-bot ;;
  "api user -q .id") echo 4242 ;;
  "secret set "*) cat > "$W/captured/\$3" ;;
  *environments/production*) cat > "$W/captured/environment.json" ;;
esac
STUBEOF
chmod +x "$STUB/gh"

# A sample repo with a bare "origin", so the helper's commit + push step runs for real
git init -q --bare "$W/origin.git"
cp -R "$ROOT/examples/node/." "$W/repo/"
cd "$W/repo"
git init -q -b main && git config user.email ci@example.com && git config user.name ci && git remote add origin "$W/origin.git"
git add -A && git commit -qm "sample app"

CFG="{ci:'github',lang:'node',app:'kg-sample',deploy:'helm',envs:'staging',ingress:true,hpa:true,host:'kg.example.com'}"
node -e "const K=require('$ROOT/gen.js');process.stdout.write(K.install(K.generate($CFG)))" > "$W/install.sh"
PP_NO_RUN=1 bash "$W/install.sh"

run_helper() {
  PATH="$STUB:$PATH" PP_YES=1 PP_GHCR_TOKEN=dummy-read-token PP_EMAIL=ci@example.com PP_LB_TRIES=2 \
    bash ./pipelinepass-up.sh </dev/null 2>&1 | tee "$W/out-$1.txt"
}
echo "::group::First run"; run_helper 1; echo "::endgroup::"

# ---- what the helper created in the cluster
for ns in kg-sample kg-sample-staging; do
  kubectl get namespace "$ns" >/dev/null || fail "namespace $ns missing"
  [ "$(kubectl -n "$ns" get secret regcred -o jsonpath='{.type}')" = kubernetes.io/dockerconfigjson ] || fail "regcred missing in $ns"
  kubectl -n "$ns" get secret regcred -o jsonpath='{.data.\.dockerconfigjson}' | base64 -d | grep '"ghcr.io"' >/dev/null || fail "regcred in $ns doesn't point at ghcr.io"
done
pass "namespaces and pull secrets"
kubectl -n kg-sample get serviceaccount pipelinepass-deployer >/dev/null || fail "deploy account missing"
kubectl -n traefik rollout status deploy/traefik --timeout=180s >/dev/null || fail "Traefik not running"
kubectl -n cert-manager rollout status deploy/cert-manager-webhook --timeout=180s >/dev/null || fail "cert-manager not running"
kubectl get clusterissuer letsencrypt-prod -o jsonpath='{.spec.acme.email}' | grep -x ci@example.com >/dev/null || fail "ClusterIssuer missing"
kubectl get ingressclass traefik >/dev/null || fail "IngressClass traefik missing"
kubectl -n kube-system get deploy metrics-server >/dev/null || fail "metrics-server not installed"
pass "Traefik, cert-manager + issuer, metrics-server"

# ---- what it sent to GitHub
[ -s "$W/captured/KUBECONFIG_B64" ] || fail "KUBECONFIG_B64 was not uploaded"
grep -q '"id":4242' "$W/captured/environment.json" || fail "production reviewer not set"
grep -q "secret set REGISTRY_PASSWORD" "$LOG" && fail "built-in registry should not upload registry secrets"
pass "CI secrets and production approval"

# ---- the uploaded kubeconfig, used exactly like the generated pipeline uses it
base64 -d < "$W/captured/KUBECONFIG_B64" > "$W/deploy-kubeconfig"
export KUBECONFIG="$W/deploy-kubeconfig"
kubectl auth can-i create deployments -n kg-sample | grep -x yes >/dev/null || fail "deploy account can't deploy to kg-sample"
kubectl auth can-i create deployments -n kg-sample-staging | grep -x yes >/dev/null || fail "deploy account can't deploy to staging"
[ "$(kubectl auth can-i create deployments -n kube-system || true)" = no ] || fail "deploy account can touch kube-system"
[ "$(kubectl auth can-i delete nodes || true)" = no ] || fail "deploy account has cluster-wide rights"
pass "deploy account is limited to the app's namespaces"
for env in staging production; do
  if [ "$env" = staging ]; then ns=kg-sample-staging; host=staging.kg.example.com; else ns=kg-sample; host=kg.example.com; fi
  helm upgrade --install kg-sample ./chart --namespace "$ns" --create-namespace \
    --set image.repository="$IMAGE_REPO" --set image.tag="$IMAGE_TAG" --set ingress.host="$host" --atomic --wait --timeout 5m >/dev/null \
    || { unset KUBECONFIG; kubectl -n "$ns" get pods,events; fail "helm deploy to $env with the deploy account failed"; }
  kubectl -n "$ns" get ingress kg-sample -o jsonpath='{.spec.ingressClassName}' | grep -x traefik >/dev/null || fail "Ingress in $ns isn't using Traefik"
  kubectl -n "$ns" get hpa kg-sample >/dev/null || fail "no autoscaler in $ns"
done
unset KUBECONFIG
kubectl -n kg-sample run probe --rm -i --restart=Never --image=curlimages/curl:8.11.1 -- curl -fsS --retry 5 --retry-connrefused http://kg-sample/ >/dev/null || fail "app doesn't answer"
kubectl -n kg-sample-staging run probe --rm -i --restart=Never --image=curlimages/curl:8.11.1 -- curl -fsS --retry 5 --retry-connrefused http://kg-sample/ >/dev/null || fail "staging app doesn't answer"
pass "deployed staging and production with the uploaded kubeconfig; both answer"

# ---- git and the summary
git -C "$W/origin.git" log --oneline main | grep "Add PipelinePass pipeline" >/dev/null || fail "files were not committed and pushed"
grep -q "Left for you" "$W/out-1.txt" || fail "no summary of what's left"
grep -q "kg.example.com" "$W/out-1.txt" || fail "summary doesn't mention the DNS record"
pass "committed, pushed, and listed what's left (DNS)"

# ---- safe to run again
echo "::group::Second run"; run_helper 2; echo "::endgroup::"
grep -q "Files are already committed" "$W/out-2.txt" || fail "second run didn't notice the files are committed"
pass "second run is clean"
echo "ALL PASSED"

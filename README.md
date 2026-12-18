# PipelinePass (beta)

Pipelines that pass on the first push. Pick a CI platform, language, registry and deploy target, and get the CI file, Dockerfile, Helm chart, local docker compose environment and a preflight checklist of everything to set up before the first push.

Everything runs in the browser. Nothing is uploaded.

## Layout

| Path | What it is |
| --- | --- |
| `src/index.src.html` | Page source: edit this, then build |
| `index.html` | The built site Cloudflare serves (static, no build step on Cloudflare) |
| `tools/build.py` | Builds `index.html` from the source (and `build/claude-page.html`, a single-file copy) |
| `gen.js` | The generator engine: pure functions, runs in the browser and in Node |
| `tools/up.tpl.sh` | Template for `pipelinepass-up.sh`, the setup helper every stack gets (CI secrets, deploy account, pull secret, Traefik, cert-manager, metrics-server, Jenkins job, first push). `#@if` lines pick the steps per stack; `build.py` copies it into `gen.js` |
| `worker/index.js`, `lib/gen.mjs`, `wrangler.jsonc` | Cloudflare Worker behind the one-line install: `curl -fsSL "https://pipelinepass.com/i?ci=github&lang=python" \| bash`. `lib/gen.mjs` is built from `gen.js` |
| `.assetsignore` | Source and tooling files that are not served |
| `errors.js` | The error library behind "Fix an error" |
| `errors/`, `sitemap.xml` | One page per error, built by `node tools/build-pages.js` (rerun after editing `errors.js`) |
| `tools/validate.js` | Checks every stack the generator can produce: YAML parses, shell lines parse, Helm templates render |
| `tools/emit.js` | Writes generated files for the real-runner checks |
| `examples/` | Tiny sample apps (Node, Python, Go, Java) the checks build and run |
| `.github/workflows/verify.yml` | Runs all of the above on every push |

## Change the site

```sh
# edit src/index.src.html, gen.js, errors.js or tools/up.tpl.sh, then:
python3 tools/build.py
node tools/build-pages.js
```

Commit and push: Cloudflare deploys `main` automatically.

## Run locally

```sh
python3 -m http.server   # then open http://localhost:8000
```

## Checks

```sh
cd tools && npm install
(cd tpl && go build -o /tmp/tpl .)
TPL=/tmp/tpl node validate.js
```

On every push, `verify.yml` also lints the generated GitHub workflows (actionlint) and Dockerfiles (hadolint), then for each language runs the generated test commands, builds the generated Dockerfile, checks the image runs as a numeric non-root user, checks the container answers on its port, runs the Trivy gate, and deploys the generated Helm chart (with Ingress and autoscaling) to a throwaway kind cluster and calls the app through its Service.

## Deploy

Cloudflare → Workers & Pages → this repo (Workers Builds). No build command. Cloudflare Workers Builds reads `wrangler.jsonc`: static files from the root, `worker/index.js` answers `/i`.

## Found a failure the generator doesn't handle?

Open an issue with the stack you picked and the error. Every fix becomes another entry on the site's "failures you won't hit" list.

## Branches and releases

- `dev`: all work lands here first. The verify workflow runs on every push, and Cloudflare builds a preview
  link for the branch, so changes can be checked before they reach pipelinepass.com.
- `main`: production. A release is: bump `VERSION` and add its `CHANGELOG.md` section on `dev`, then merge `dev`
  into `main` once it has been checked on the preview. The release workflow then tags `vX.Y.Z` and publishes the
  GitHub Release with those notes.
- Versions are `0.x.y` while in beta: new features bump the minor number, fixes bump the patch number.


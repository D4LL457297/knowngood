# Changelog

Versions follow `MAJOR.MINOR.PATCH`. While PipelinePass is in beta the major version stays `0`:
new features bump the middle number, fixes bump the last one. Every release is a git tag and a
GitHub Release; the live site shows its version in the footer.

## Unreleased

- Quick start: the first picker now reads "Your pipeline runs on" (GitHub Actions, GitLab CI/CD,
  Bitbucket Pipelines, Jenkins), since Jenkins runs pipelines but doesn't host code.
- The browser tab, bookmarks and iPhone home screen now show the new box logo (PNG and ICO icons
  alongside the SVG, which Safari ignores).

## 0.1.0 (2026-12-18)

First versioned release of the beta.

- Generator for GitLab CI, GitHub Actions, Jenkins and Bitbucket × Node.js, Python, Go and Java:
  CI file, hardened Dockerfile, Helm chart, docker-compose and a preflight list (3,456 stacks, all checked).
- Quick start: tap your tools, copy one command (`curl -fsSL pipelinepass.com/i?... | bash`).
- `pipelinepass-up.sh` setup helper: CI secrets, a deploy account limited to your namespaces, pull secrets,
  Traefik + cert-manager for HTTPS, metrics-server, the Jenkins job, then commit and push.
- Customize mode with every setting, the files, and a manual setup list.
- Fix an error: 25 common pipeline errors with causes and fixes, plus static error pages.
- Verified on real runners: GitHub Actions per language, the Helm chart on a kind cluster, and the setup
  helper end to end on a real cluster.
- Control room design, always dark; animated factory with the developer, live Line Status screen; burger menu on small screens.
- Official, unmodified logos; Jenkins shown as text only.

# Plan: fork image pipeline (issue #22)

Goal: ghcr.io/rafarc21/{api,web} built from this fork's main, for Railway to pull. Railway building Dockerfiles itself failed (secret-mount syntax Railway's builder rejects; vite-plus runner spawn fails in Railway sandbox). GitHub Actions already has reusable workflow build-images.yml (workflow_call), pushes ghcr.io/${owner}/{kaneo,web,api}. 3 existing callers: docker.yml (manual, released tag), nightly.yml (cron, nightly mode), release.yml (release flow). None run on push to main.

## New file: .github/workflows/fork-images.yml

Minimal caller. Trigger: push to main + workflow_dispatch (no inputs, coordinator just runs it). source_mode: nightly (no release tag needed, just builds current SHA — verify-release-source.mjs requires version=="" for nightly mode, satisfied by omitting the version input). platforms: linux/amd64 only (Railway target, skips arm64 QEMU work). tags: latest + sha-<short> (docker/metadata-action: type=raw,value=latest + type=sha,prefix=sha-). Secrets: GH_PACKAGE_TOKEN required by build-images.yml — pass secrets.GITHUB_TOKEN (automatic, zero-config) instead of a new custom secret, matching task's "no new secrets, packages:write via GITHUB_TOKEN" instruction. Needs job-level permissions: contents: read, packages: write so GITHUB_TOKEN has packages:write scope for the ghcr.io login+push inside build-images.yml. SENTRY_AUTH_TOKEN passed through as optional (secrets.SENTRY_AUTH_TOKEN, empty-safe since build-images.yml declares it required: false).

Builds all 3 images (kaneo combined, web, api) since build-images.yml's matrix is hardcoded, not parameterized for a subset — changing that reusable workflow would risk the 3 other existing callers (docker/nightly/release), out of proportion for this task. Railway only needs api+web; the extra kaneo image is harmless.

## Guard 3 push-to-main workflows with no path filter (fork-only noise/failure prevention)

Scope: ONLY workflows whose push-to-main trigger has no path filter (fires on every commit) and would be noisy or outright fail in a fork lacking upstream's configured secrets/purpose. Narrow, path-filtered push triggers (publish-cli.yml, publish-mcp.yml, publish-planka-import.yml, update-contributors.yml, contribution-eligibility.yml) are left untouched — minimal footprint, they won't fire unless their specific narrow paths change. ci.yml (push+pull_request, no filter) is the real CI gate — left running, that's wanted, not spam.

Guard mechanism: add `&& github.repository == 'usekaneo/kaneo'` to each job's existing `if:` condition. One-line diff per job, fully reversible, and if this fork is ever upstream-merged the diff disappears cleanly. NOT removing the push trigger blocks themselves — workflow_dispatch/schedule stay available for manual/scheduled use upstream, just no-op in a fork.

1. browserstack.yml (`smoke` job): push, no path filter, runs full BrowserStack E2E suite, hard-fails without BROWSERSTACK_USERNAME/ACCESS_KEY secrets this fork won't have configured.
2. dependency-graph.yml (`submit` job): push, no path filter, submits to GitHub's Dependency Graph — harmless but pointless noise in a fork.
3. deploy-site.yml (`build` AND `deploy` jobs — both need the guard since `deploy`'s own explicit `if:` overrides the implicit needs-success skip cascade): push with a broad-ish path filter (apps/site, apps/docs, i18n/**, packages/**, lockfiles) that THIS fork's own recent work (i18n changes) will likely trigger — deploys a public docs site to this fork's GitHub Pages, clearly not wanted for a private fork.

## Verification

actionlint + zizmor locally (same pinned versions ci.yml's own `workflows` job uses — that job runs on every PR via ci.yml's `pull_request:` trigger, so it WILL gate this PR): both must be clean (zizmor: zero High-severity+High-confidence findings). YAML must parse. No app code touched — boundaries are `.github/workflows/** only`.

## Amendment: self-contained runner (issue #24)

Bug: build-images.yml job pinned `runs-on: blacksmith-4vcpu-ubuntu-2404`. Blacksmith = upstream's paid runner app, not installed on this fork. Job queues forever, never starts. Confirmed: PR #23 checks stuck `pending` since open.

Fix: fork-images.yml stops calling build-images.yml (the `uses: ./.github/workflows/build-images.yml` reusable-workflow call) entirely. Inlines same build steps directly in its own job, `runs-on: ubuntu-latest` instead. build-images.yml itself untouched — docker.yml/nightly.yml/release.yml still call it, still run upstream where Blacksmith exists.

Only builds web+api (matrix drops `kaneo` combined image build-images.yml also does) — Railway target only needs api+web, and dropping it keeps the plain ubuntu-latest runner faster without Blacksmith's extra vCPUs.

Action pins reused verbatim from elsewhere in this same repo, not freshly sourced: `actions/checkout`, `docker/setup-buildx-action`, `docker/build-push-action` match browserstack.yml; `docker/login-action`, `docker/metadata-action` match build-images.yml. No Sentry handling — web Dockerfile's SENTRY_AUTH_TOKEN secret mount is `required=false`, tolerates total absence, nothing to pass.

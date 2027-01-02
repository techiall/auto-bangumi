---
name: merge-dependency-prs
description: Review open Auto Bangumi dependency PRs and merge compatible Dependabot or Renovate updates when requested.
---

# Dependency PRs

Read `AGENTS.md`. For inspection only, report findings without merging.

1. Check the target repo and default branch. Use `gh pr list` and inspect diffs, bot identity, base, head SHA, checks and peer ranges. Deduplicate by package, workspace and version. Prefer manifest updates for equivalent changes. Skip uncertain majors and runtime changes unless requested.
2. In a fresh temporary clone of the current base, merge reviewed heads in order. Record each SHA and resulting tree. On conflict abort that merge and skip it. Leave bot branches untouched.
3. From the clone root, run both clean installs and `npm run check` with fail-fast execution. Follow deployment checks when relevant. Isolate failures and retest the reduced set before merging.
4. Recheck each PR in order. Require the tested head, intended base, non-draft, CLEAN and MERGEABLE with no pending or failed checks. Allow up to 60 seconds for UNKNOWN to settle. Use `gh pr merge NUMBER --squash --match-head-commit TESTED_SHA`. Revalidate remaining changes if a head changes, a PR is skipped or the base tree diverges.
5. Verify merged numbers and triggered workflows. Report updates, checks and skipped PRs with reasons.

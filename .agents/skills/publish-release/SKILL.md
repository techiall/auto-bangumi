---
name: publish-release
description: Draft bilingual Auto Bangumi release notes, publish GitHub releases or verify versioned GHCR images.
---

# Release

Read `AGENTS.md` and `.github/workflows/docker-images.yml`. Keep drafting and verification read-only. Base user-facing notes on the previous release and changes actually shipped.

1. Confirm repo, fetched target and version. Check local and remote tags and GitHub releases before writing. Resume a partial release only if the existing tag points to the verified commit. Never move a tag or overwrite published notes without authorization.
2. For a new version, run `npm version X.Y.Z --no-git-tag-version` in a clean checkout. Verify only the root manifest and both root lockfile version fields changed. Run clean installs and project checks before committing and pushing.
3. Verify the published commit SHA, accounting for squash merges. Push only its annotated `vX.Y.Z` tag. Keep Compose on `latest`.
4. Match the Docker Images push run by tag and commit SHA. Use `gh run watch RUN_ID --exit-status` and verify all three image jobs succeeded. On failure report the tag and run URL for recovery.
5. Recheck the remote tag and run `gh release create vX.Y.Z --verify-tag --title vX.Y.Z --notes-file NOTES.md`. Verify the published notes and report the release URL, commit, image tags and workflow result.

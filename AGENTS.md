# Auto Bangumi

## Development

- Use Node 26 via `mise install`. Install both dependency trees with `npm ci` and `npm --prefix agent ci`. Keep root npm scripts focused on build, dev, check and targeted helpers.
- Use `import type` for type-only imports (NodeNext). Run `npm run build` for server-only changes, `npm run build:web` for web-only changes, or `npm run check` across packages.

## Download lifecycle

- `src/server/` and `src/web/` manage downloads. Use `db/state.sqlite` exclusively for subscriptions and download state. Keep legacy JSON, YAML and seasons/manager storage out.
- Default omitted API `season` to 1. Preserve enough active metadata to create move jobs and enough job metadata for `agent/` to copy files.
- After a successful copy, clean up with `removeTorrent(hash, true)`. Keep completed history compact and omit `enclosureUrl`.

## Deployment

- Keep both root and agent `.env.example` safe to copy. Single-host setup stays `cp .env.example .env` then `docker compose up -d` with prebuilt images. Split deployments live in `deploy/{server,agent}/`.
- Keep qBittorrent ports internal unless requested. Never send qBittorrent credentials or server Basic Auth passwords to the browser.
- Keep `docker/*.Dockerfile` on Node 26 where applicable. Check deployment changes with `docker compose --env-file .env.example config -q` and `docker compose build qbittorrent server agent`.

## Releases

Follow the public v1.0.0 style, English first then equivalent Chinese. For maintenance releases include a short summary, `## What's Changed`, `## Quick Start` and `## Docker Images` in both languages. List versioned GHCR tags for server, agent and qbittorrent. Avoid changelog-only notes.

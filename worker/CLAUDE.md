# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

`worker/` is an Express-based Kafka consumer service (port 8001). It handles:
- **Vulnerability Fetcher** — consumes `package.scan`, queries OSV.dev, produces `vulnerability.fetched`.
- **Vulnerability Notification pipeline** — consumes `vulnerability.notification.pending` (upserts per-package tracking state), plus a daily cron digest sweep (`runNotificationDigestSweep`) that resolves recipients and sends one combined digest email per recipient per service via its own SMTP client.
- Aspirational (not implemented): Test Executor Worker, generic Notifier Worker.

Uses **Prisma + PostgreSQL** (not TypeORM/Mongo — that was removed; see `worker/README.md`). Shares the `@aba/database` schema in `packages/database`. Workers consume Kafka + one internal HTTP endpoint (`POST /internal/notifications/sweep`, guarded by `INTERNAL_API_KEY`); they do not mutate the DB outside the documented boundary.

See the root `CLAUDE.md` for the full architecture, data flows, and env-var table.

## Code execution and deployment
This service uses a plain `.env` (gitignored); `.env.example` is the committed template. **Whenever you add, rename, or remove an env var here (in code or in `.env`), update `worker/.env.example` in the same change — and if the var is shared/injected by the compose files, update the root `.env.example` too.** Any change to a docker-compose file must be mirrored across `docker-compose.dev.yml` and `docker-compose.prod.yml`. Full rules: see "Environment & compose parity rules" in the root `CLAUDE.md`.

## Documentation
Keep `worker/README.md` current. When a change alters customer-visible behaviour (notification digest rules, cadence), flag it in the console and update the Help & Support articles in `aba-web/src/modules/help/constants/helpArticles.ts` (see "Help & Support page" in the root and `aba-web/CLAUDE.md`).

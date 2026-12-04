# CLAUDE.md

print-bridge: the one service between Bambuddy and everything else of 3dbruckner.de (orders in `src/tracker.ts`, live picture
in `src/live.ts`, colours and costs in `src/inventory.ts`, measured values for the planner in `src/planner.ts`, HTTP in `src/server.ts`, the signed-in page in `src/page.ts`). A plain Node/TypeScript service, no framework. Follows Marceltov/engineering-conventions; the rules here win. Decisions:
`docs/adr/` (specs and plans are not committed).

## Commands

`npm test` (Vitest), `npm run lint`, `npm run typecheck`, `npm run format` / `format:check` (Prettier, 160), `npm run build`. CI
(`.github/workflows/ci.yml`): `check`, then `image` builds, starts and pushes `ghcr.io/3d-bruckner/print-bridge`. Release: bump
package.json's version, merge, tag `vX.Y.Z`.

## Rules

- Purchase costs are served by `/costs` alone. A job's name, a brand, a weight, a price or a note is never in a public answer; the page (`/control`) is for someone signed in.
- The camera token is never logged. Never run two bridges at once.
- Never starts a print or sends anything to a customer; Invoice Ninja only gets Druckstatus, a notes line and its own conversion into
  a draft.
- Every step is stored before the next (`src/db`), and its event (`src/events.ts`) in the same transaction, so a retry writes nothing twice. The first start acts on nothing it finds (ADR 0008).
- Code and logs English; Invoice Ninja's notes and the pushes German.
- `src/config.ts` (`VARIABLES`) and `.env.example` list the same variables (`config.test.ts`). Only `src/db/` touches the database.
- Tests never reach the network (`src/testing/services.ts` fakes Bambuddy, Invoice Ninja, NoticeBox and ntfy).
- Invoice Ninja gets only the calls `allowed` in `src/invoiceninja.ts` lists, and an invoice is written to only as a draft (ADR 0007).
- NoticeBox gets only the calls `allowed` in `src/noticebox.ts` lists: an approved quote's case is read and moved to `angenommen` (ADR 0011).
- Without its key and token the bridge starts, answers /health and waits. 30 failed minutes in a row push once.
- Merge only when Marcel says so.

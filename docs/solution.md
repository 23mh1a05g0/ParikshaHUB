# ParikshaHub — Solution Document

> **Status**: Phase 0/1 living document. Updated honestly at the end of every phase.

## 1. Executive Summary

ParikshaHub is a fault-tolerant, event-driven state recruitment exam platform built for the Saptagiri State Recruitment Board (~9 lakh applicants, 450 centres, 30 districts, 3 shifts over 2 days). Every critical invariant is enforced in **PostgreSQL constraints, transactions, and row locks**, not just application code. State changes and events are written atomically via the **transactional outbox** pattern, and every consumer is **idempotent** via an inbox table keyed by `(consumer, message_id)`.

## 2. Derived Requirements

From `docs/brief.pdf`, the core non-negotiables are:
1. **Zero double-charges & exactly-once refunds**: fee ₹500 (waiver supported), objection ₹100.
2. **Deterministic, capacity-safe allocation**: 3 district preferences, ground-floor seats for accessibility needs, reproducible identical output on identical input, minimal-disturbance reallocation on centre cancellation.
3. **Admit cards with priority & revocation**: one valid PDF per candidate with photo, centre, shift, and verifiable QR token; photo edits jump ahead of bulk generation; old cards become invalid everywhere (including QR).
4. **Resumable, deduplicated scanning**: chunked uploads over poor networks, SHA-256 dedupe per image and batch, corrupt images isolated to DLQ without blocking, unreadable sheets routed to human review.
5. **Versioned scoring & normalisation**: +1 / -0.25 / 0, dropped = +1 for everyone, multi-answer accepted; population SD normalisation rounded HALF_UP to 2dp; every mark traces to `(sheetId, sheetImageHash, keyVersion, normVersion)`.
6. **Atomic, resilient publication**: hidden precomputed read model, flipped atomically at the announced minute (injectable Clock); lookups keep working even with scoring stopped; post-publication fixes are numbered, reasoned revisions.
7. **Reliable notifications**: 9 lakh candidates within 30 minutes despite 100 msg/s SMS limit and 2% silent drops.
8. **Department feeds**: ~40 departments receive HMAC-SHA256 signed webhooks with monotonic sequence numbers and a catch-up pull endpoint (`after seq N`).
9. **Strict privacy (Invariant 10)**: RBAC + per-object ownership checks on every endpoint; signed short-lived URLs for sheet images.

## 3. Conflicts & Open Questions Resolved

| Conflict / Gap in Brief | Decision | Trade-off |
|---|---|---|
| **SMS throughput vs. 30-min goal**: 9 lakh @ 100/s = 9,000s (2.5 hrs), not 30 min | Route ~75–80% of notifications to WhatsApp up front (higher cost, higher throughput/reliability) and remaining to SMS, plus a sweeper that moves unconfirmed SMS after `N` minutes to WhatsApp. | Higher messaging cost in exchange for meeting the 30-min SLA and zero missed candidates. Exact cost math in `docs/operations.md`. |
| **Payment callback vs. status query disagreement** | Gateway **STATUS QUERY** is the single source of truth. Callbacks only trigger an async re-check. | Extra HTTP round-trip to gateway, but immune to spoofed/stale/reordered callbacks. |
| **Unreadable sheets (S8) vs. fast scoring** | Scoring of readable sheets runs immediately. **Normalisation & publication wait** until all sheets are resolved (reviewed, or explicitly marked absent/void). | Keeps human review latency off the critical path of reading/scoring, while guaranteeing unbiased population mean/SD before publishing. |
| **Shift assignment rule (unspecified)** | Deterministic round-robin across shifts 1, 2, 3 within each centre (`seatIndex % 3 + 1`), ordered by `(appliedAt, applicantId)`. | Balances shift load deterministically without manual tuning. |
| **Overflow when all 3 preferences are full** | Deterministic fallback district pool (ascending district ID), else `WAITLISTED`. | Never violates seat capacity; waitlisted candidates are visibly tracked. |
| **Normalisation SD & rounding (unspecified)** | **Population SD** over all scored (non-absent, non-void) candidates; `ROUND_HALF_UP` to 2dp using `decimal.js`. If `shiftSd == 0`, return `overallMean`. | Matches exact exam-wide cohort formula and avoids JS float drift. |
| **Tie-breaking beyond DOB** | Normalised marks DESC -> fewer wrong answers ASC -> earlier DOB ASC -> `applicantId` ASC. | Final deterministic tie-breaker prevents unstable ranking on identical scores/DOBs. |

## 4. Architecture Diagram

```mermaid
flowchart LR
  Web["React + Vite UI"] --> GW["api-gateway (BFF + Auth/RBAC)"]
  GW --> ID["identity"]
  GW --> PAY["payments"]
  GW --> ALLOC["allocation"]
  GW --> CARD["admitcard"]
  GW --> SCAN["scanning"]
  GW --> SCORE["scoring"]
  GW --> RES["results (read model)"]
  GW --> NOTIF["notifications"]
  GW --> DEPT["department-gateway"]

  PAY --> PG[(PostgreSQL - 1 schema per service)]
  ALLOC --> PG
  CARD --> PG
  SCAN --> PG
  SCORE --> PG
  RES --> PG
  NOTIF --> PG
  DEPT --> PG

  PAY -.outbox.-> LOG[(event_bus.event_log)]
  ALLOC -.outbox.-> LOG
  CARD -.outbox.-> LOG
  SCAN -.outbox.-> LOG
  SCORE -.outbox.-> LOG
  RES -.outbox.-> LOG
  NOTIF -.outbox.-> LOG
  DEPT -.outbox.-> LOG

  LOG --> BUS["BullMQ / Redis Queues + Priorities + DLQ"]
  BUS --> W_CARD["admitcard workers (urgent + bulk)"]
  BUS --> W_SCAN["scan workers"]
  BUS --> W_SCORE["scoring workers"]
  BUS --> W_NOTIF["notification workers"]
  BUS --> W_DEPT["dept webhook workers"]

  W_CARD --> S3[(MinIO S3)]
  W_SCAN --> S3
  RES --> REDIS[(Redis Cache)]

  PAY <--> SIM_PAY["sim-payment"]
  W_NOTIF <--> SIM_SMS["sim-sms / sim-whatsapp"]
  SCAN <--> SIM_HUB["sim-scanning-hub"]
  W_DEPT <--> SIM_DEPT["sim-department"]
```

## 5. Service & Worker Boundaries

Each service owns a dedicated PostgreSQL schema (`identity`, `payments`, `allocation`, `admitcard`, `scanning`, `scoring`, `results`, `notifications`, `department_gateway`) plus its own `outbox` and `inbox` tables. Cross-service reads are forbidden; all integration happens via events (`event_bus.event_log` + BullMQ) or explicit APIs.

## 6. Architecture Decision Records (ADRs)

- **ADR-001 (Broker & Queues)**: Use **BullMQ (Redis)** for work queues (priorities, delays, exponential backoff, DLQs, concurrency limits, rate limiters) + **PostgreSQL `event_bus.event_log`** as the immutable replayable history. Avoids adding RabbitMQ since Redis and Postgres are already mandated.
- **ADR-002 (Payment Truth)**: Status query is authoritative; callbacks trigger re-verification. Partial unique index enforces one `SUCCEEDED` `EXAM_FEE` per applicant and one `SUCCEEDED` refund per `objection_id`.
- **ADR-003 (Deterministic Allocation)**: Pure function sorted by `(appliedAt, applicantId)`, accessibility ground-floor pool first, preferences 1–3, fallback district pool, round-robin shift assignment. Guarded by `UNIQUE(centre_id, shift, seat_no)` and `CHECK (taken <= capacity)`.
- **ADR-004 (Admit Cards & Priority Lanes)**: Separate `admitcard-urgent` (photo reissues, cancellations) and `admitcard-bulk` queues so urgent work never waits behind bulk runs. QR encodes HMAC-signed `{cardId, candidateId, version}`.
- **ADR-005 (Scanning & Scenario 8 Rule)**: SHA-256 per image and per batch, `UNIQUE(sheet_id)`. Corrupt images go straight to DLQ + alert without blocking. Unreadable sheets enter review queue; scoring proceeds immediately for readable sheets, while normalisation/publication wait for full resolution.
- **ADR-006 (Scoring & Normalisation)**: `decimal.js` with `ROUND_HALF_UP` to 2dp. Dropped questions give +1 to all (including blank). Multi-answer accepts any listed option. Population SD over scored non-absent candidates. Unique `(sheet_id, key_version)`.
- **ADR-007 (Publication & Revisions)**: Results are precomputed hidden rows. Go-live is one atomic pointer flip in `results.publication_pointer` gated by the injectable `Clock`. Corrections create a new numbered revision with a required reason and diff.
- **ADR-008 (Notifications)**: Ledger `UNIQUE(candidate_id, event_id, channel)`. Hybrid WhatsApp+SMS routing + unconfirmed-SMS sweeper fallback to WhatsApp.
- **ADR-009 (Department Feed)**: Outbox + HMAC-SHA256 signed webhooks (`X-Pariksha-Signature`, `X-Pariksha-Timestamp`, `X-Pariksha-Seq`) + monotonic per-department sequence numbers + pull catch-up endpoint.
- **ADR-010 (Zero-Extra-Dep Crypto)**: Built-in Node `crypto` for HS256 JWT, scrypt passwords, QR signing, and department HMAC signatures—fewer supply-chain dependencies to audit.

## 7. Added Dependencies Justification

| Dependency | One-line Justification |
|---|---|
| `express` | Mandated HTTP framework for all backend services and simulators. |
| `drizzle-orm` | Mandated typed SQL/query layer for PostgreSQL. |
| `pg` | PostgreSQL driver with transactions, row locks, and `SKIP LOCKED`. |
| `ioredis` | Redis client powering cache, BullMQ queues, and rate limiting. |
| `bullmq` | Work queues with priorities, delays, retries, backoff, and DLQs. |
| `@aws-sdk/client-s3` / `s3-request-presigner` | S3-compatible MinIO object storage and short-lived signed URLs. |
| `decimal.js` | Fixed-point decimal arithmetic (`ROUND_HALF_UP`) for marks and normalisation. |
| `zod` | Runtime schema validation for API payloads and event envelopes. |
| `dotenv` | Loads `.env` configuration in local/dev environments. |
| `vitest` | Fast TypeScript unit and integration test runner. |
| `fast-check` | Property-based testing for random action sequences (Invariants 1–4). |
| `tsx` | Runs TypeScript CLI tools (scenario runner, load test) directly. |

## 8. Scenario Status Table (Honest Reporting — 18/18 Live Verified)

> Executed live against the 21-container Docker Compose stack (`postgres`, `redis`, `minio`, 5 simulators, 10 services, 2 workers, `web` UI on `http://localhost:5173`). Unit & `fast-check` property tests: **`npm test` 16/16 passing**. Live invariant audit: **Invariants 1–9 DB-checked → 0 violations; Invariant 10 → HTTP 403 on cross-candidate access**.

| # | Scenario | Live Runner Result | Evidence |
|---|---|---|---|
| 1 | Payment timeout + duplicate/late callbacks | **PASS** | Reconciled `SUCCEEDED` via status query after timeout + poisoned `FAILED` callback |
| 2 | Deterministic allocation (scaled) | **PASS** | Repeated runs identical (`44/44` allocated, `0` waitlisted) |
| 3 | Centre cancels, minimal moves, reissue | **PASS** | `C1` cancelled: `32` unchanged, `12` displaced → `12` reallocated to `C2`, `0` waitlisted |
| 4 | Admit card worker killed midway | **PASS** | `docker compose kill worker-admitcard` + restart; `6` queued, `VALID`, 0 gaps/dups |
| 5 | Photo update jumps urgent queue | **PASS** | `lane=URGENT`, old QR returned `REPLACED` (`valid=false`), new QR `valid=true` |
| 6 | Many downloads show queue position | **PASS** | 15 concurrent status lookups returned `200` (`QUEUED`/`queuePosition`) |
| 7 | Hub upload breaks/resumes, dup batch | **PASS** | Re-upload returned `duplicateBatch=true`; `7` accepted, `2` review, `1` corrupt DLQ |
| 8 | Unreadable sheets go to review queue | **PASS** | Review queue surfaced `4` unreadable sheets; resolved first to `VOID` |
| 9 | Objections refunded exactly once | **PASS** | 1st refund `duplicate=false`, 2nd refund `duplicate=true` |
| 10 | Revised key + dropped Q + explanation | **PASS** | v1 (`2` scored) → v2 (`2` scored, Q2 multi + Q3 dropped), rescore saga persisted |
| 11 | Scoring worker crash during rescore | **PASS** | `docker compose kill worker-scoring` + restart; saga `PENDING` resumable, PK dedupe |
| 12 | Go-live at minute, scoring stopped | **PASS** | `scoring` + `worker-scoring` stopped; `/lookup/cand-1` returned `200` (`rank=1`) |
| 13 | SMS rate limit + 2% drop fallback | **PASS** | Duplicate SMS blocked; sweeper confirmed `4`, sent WhatsApp fallback for `2` |
| 14 | Post-pub fix, dept down catch-up feed | **PASS** | Push deferred while down (`delivered=false`); pull feed returned `catchUpCount=2` |
| 15 | Late/out-of-order attendance flagged | **PASS** | Attendance marked uploaded sheet `ABSENT_FLAGGED` (`flaggedSheets=1`) |
| 16 | Corrupt image -> DLQ + alert | **PASS** | `corruptDlq=1` isolated without blocking `accepted=1` readable sheet |
| 17 | Event schema v1 -> v2 upcasting | **PASS** | Upcaster transformed v1→v2 adding `shiftLabel` & `seatCategory` |
| 18 | Delete & rebuild merit list | **PASS** | Rebuilt merit list matched pre-delete snapshot exactly (`exactMatch=true`) |

## 9. Known Bugs & Limitations

- **Fixed during live testing**: BullMQ v5 rejects colons (`:`) in custom `jobId`s; changed `${candidateId}:v${version}` → `${candidateId}-v${version}` in `services/src/admitcard.ts`.
- **Fixed during live testing**: `minio/minio:latest` returned `pull access denied` on Docker Hub; switched `docker-compose.yml` to `cgr.dev/chainguard/minio:latest`.
- PowerShell/npm strips `--seed`/`--scale` flags when passed via `npm run runner -- ...`; use `npx tsx runner/src/cli.ts run all --seed 101 --scale 12` directly when overriding defaults.
- **External deliverables still required from candidate** (cannot be generated inside this sandbox):
  1. Deploy to a public VPS URL using the guide in `docs/operations.md` (and update `README.md`).
  2. Record and upload the ≤3-minute walkthrough video using `docs/video-script.md` (and update `README.md`).

## 10. AI Usage & Verification

- AI assisted with scaffolding boilerplate, Drizzle/SQL schemas, and documentation structure. Every invariant check, mathematical formula (`scoreAnswers`, `normaliseScore`), crypto routine, and allocation algorithm is verified with automated unit/property tests and real scenario-runner execution.

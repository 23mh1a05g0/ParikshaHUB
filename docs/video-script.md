# ParikshaHub — 3-Minute Walkthrough Video Script

## 0:00 – 0:45 | Architecture & Core Philosophy
- Show the Mermaid diagram in `docs/solution.md`.
- Emphasize: "Every critical invariant is enforced in PostgreSQL constraints, transactions, and row locks—not just application code."
- Highlight the 10 bounded-context services (one Postgres schema each), transactional outbox + `event_bus.event_log`, idempotent inbox keyed by `(consumer, message_id)`, BullMQ priority queues (`admitcard-urgent` vs `admitcard-bulk`), and the 5 fault-injectable simulators.

## 0:45 – 1:45 | One Candidate End-to-End Through Events & Queues
- Run `npm run runner -- run 1 --seed 42` to show Scenario 1: gateway timeout + poisoned duplicate callback reporting `FAILED` while authoritative status query reconciles `SUCCEEDED`.
- Show how `allocation` deterministically assigns seats (`UNIQUE(centre_id, shift, seat_no)`, `CHECK(taken <= capacity)`).
- Show `admitcard` issuing a versioned card with HMAC-signed QR token; demonstrate photo update jumping onto `admitcard-urgent` and immediately marking the old card `REPLACED`.
- Query `GET /api/traces/<traceId>` to show the correlated event trail across services.

## 1:45 – 2:45 | Failure Recovery & Invariant Check (Live Kill)
- Start bulk scoring or admit card generation, then run `docker compose kill worker-admitcard` (or `worker-scoring`) mid-run.
- Show queued jobs waiting safely in Redis and another replica finishing the remaining work.
- Run `npm run runner -- invariants` and show all checked invariants passing with **0 violations**.

## 2:45 – 3:00 | Honest Wrap-Up
- Show the Scenario Status table in `docs/solution.md`, explain what is proven, what was scaled down, and how `npm test` (including `fast-check` property tests) guards Invariants 2–5 automatically.

# ParikshaHub — Operations & Capacity Guide

## 1. Queue Drain Math (9 Lakh = 900,000 Candidates)

### Result-Day Notifications (30-Minute SLA = 1,800 Seconds)
- **SMS-only bottleneck**: At 100 msg/s vendor limit, 900,000 SMS takes `900,000 / 100 = 9,000 seconds` (**2.5 hours**) — **violates the 30-minute SLA**.
- **Hybrid routing solution (ADR-008)**:
  - Route **150,000** candidates via SMS (`150,000 / 100 = 1,500s = 25 min`), capped safely by `TokenBucketLimiter`.
  - Route **750,000** candidates via WhatsApp up front (~500–1,000 msg/s throughput with parallel workers = 12–25 min).
  - Unconfirmed SMS (~2% silent drops = ~3,000 messages) are swept by `POST /sweep-sms-fallback` and resent via WhatsApp (`UNIQUE(candidate_id, event_id, channel)` prevents duplicates on the same channel).
- **Estimated Messaging Cost (9 lakh candidates)**:
  - SMS @ ₹0.15/msg: `150,000 × ₹0.15 = ₹22,500`
  - WhatsApp primary @ ₹0.80/msg: `750,000 × ₹0.80 = ₹6,00,000`
  - WhatsApp fallback (~3,000) @ ₹0.80/msg: `₹2,400`
  - **Total per result release**: **~₹6.25 lakh** (vs ₹1.35 lakh SMS-only which misses the SLA by 2 hours).

### Admit Card Release (9 Lakh Downloads in 48 Hours)
- Average: `900,000 / (48 × 3600) ≈ 5.2 downloads/s`.
- Peak (10× burst): `~52–100 downloads/s`.
- PDFs are pre-generated in object storage (MinIO/S3) and served via short-lived presigned URLs so the Node API never streams PDF bytes in peak traffic.
- Separate `admitcard-urgent` queue guarantees photo updates and centre cancellation reissues never wait behind bulk PDF jobs.

### Result-Day Lookups (20 Lakh in First Hour)
- Average: `2,000,000 / 3,600 ≈ 556 RPS`.
- Peak (3× first-5-minute spike): `~1,700 RPS`.
- Lookup path hits **only** `results` service + Redis cache (`results:active_revision`, `results:r{rev}:{candidateId}`), never `scoring`.
- Go-live is a single atomic pointer flip in `results.publication_pointer`.

## 2. What Breaks First & Scaling Strategy

| Component | Breaks First At | Mitigation |
|---|---|---|
| Single PostgreSQL primary | High concurrent uncached writes/reads | Redis read-through cache for results; connection pooling; read replica for result lookups at full 9-lakh scale. |
| SMS vendor rate limit | >100 msg/s returns HTTP 429 | Token-bucket limiter + hybrid WhatsApp routing + BullMQ exponential backoff. |
| Single admit card worker | Bulk generation backlog | `docker compose up --scale worker-admitcard=N` (all workers share Redis queues safely). |
| Scoring worker crash | In-flight jobs | BullMQ stalled-job recovery + DB PK `(sheet_id, key_version)` idempotency. |

## 3. Load Test Results (Measured Live)

Measured on a single unscaled `results` container + Redis cache (`http://localhost:3007/lookup/cand-1`), running in local Docker Desktop:

```text
Command: npx tsx tests/load/results-load.ts --url http://localhost:3007/lookup/cand-1 --requests 2000 --concurrency 50
```

| Metric | Measured Value |
|---|---|
| Total Requests | `2,000` |
| Concurrency | `50` |
| Elapsed Time | `2.05 s` |
| Throughput | **`975 RPS`** (exceeds 556 RPS 20-lakh/hr average on 1 replica) |
| Latency p50 | `37.21 ms` |
| Latency p95 | `71.77 ms` |
| Latency p99 | `459.96 ms` |
| Error Rate | **`0%` (0 errors)** |

**Where it starts to struggle**: Under a single Node container on local Docker Desktop, tail latency (p99 ≈ 460 ms) rises at concurrency 50 due to single-threaded event loop scheduling and local bridge networking. At peak 1,700 RPS result-day bursts, horizontally scale `results` behind Caddy/load-balancer (3–4 replicas) with a PostgreSQL read replica.

## 4. Monitoring & Alerts

- Alert on any insert into `event_bus.dead_letters` (especially `scan-dlq` corrupt sheet images).
- Alert if `outbox` unpublished row age exceeds 30 seconds.
- Alert if `results.publication_pointer` points to a revision whose `go_live_at` is in the future.
- Alert if `payments` reconciler sees `PENDING` exam fees older than 15 minutes.
- Alert if `department_gateway.dept_events` has `delivered_at IS NULL` older than 10 minutes.

## 5. Single-VPS Deployment Guide (Compose + Caddy)

This sandbox cannot deploy to a public host directly. To deploy to a public URL (e.g. Hetzner / DigitalOcean 4 vCPU, 8 GB RAM):
1. Provision Ubuntu 24.04 VPS and install Docker + Caddy.
2. Clone repository, copy `.env.example` to `.env`, and set **strong unique values** for `JWT_SECRET`, `QR_SIGNING_SECRET`, `DEPT_WEBHOOK_SECRET`, and `CLOCK_CONTROL_ENABLED=false`.
3. Run `docker compose up -d --build`.
4. Point Caddy at `localhost:3000` (API Gateway) for automatic TLS via Let's Encrypt.
5. Verify `/api/status` and `/api/admitcard/verify` in an incognito browser window.

### Rough Monthly Production Cost (Exam Month)
- Compute (2–4 app/worker nodes, 4 vCPU / 8 GB): ~$120–$240
- Managed PostgreSQL (4 vCPU, 16 GB, SSD, read replica): ~$180–$320
- Managed Redis (2–4 GB): ~$40–$80
- S3-compatible object storage (sheets + PDFs + backups): ~$20–$50
- **Infrastructure subtotal**: ~$360–$690/month (messaging billed per release as above).

# ParikshaHub

Fault-tolerant, event-driven state recruitment exam platform built for the **Saptagiri State Recruitment Board** (~9 lakh applicants, 450 centres, 30 districts, 3 shifts over 2 days).

> **Live URL**: _[TBD — deploy guide in `docs/operations.md`]_  
> **Demo Video (3 min)**: _[TBD — script in `docs/video-script.md`]_

## Quick Start (One Command)

Requires only **Docker + Docker Compose**:

```bash
cp .env.example .env
docker compose up -d --build
```

All infrastructure (`postgres`, `redis`, `minio`), **5 fault-injectable simulators** (`4001–4005`), **10 backend services** (`3000–3009`), **2 scalable workers**, and the **React + Vite Web UI** (`http://localhost:5173`) start automatically with schema migrations and demo users seeded.

### Stop / Kill / Scale Components

```bash
# Scale admit card or scoring workers independently
docker compose up -d --scale worker-admitcard=4 --scale worker-scoring=4

# Kill a single worker mid-run (Scenario 4 / 11)
docker compose kill worker-admitcard

# Stop scoring completely to prove result lookups stay live (Scenario 12)
docker compose stop scoring worker-scoring
```

## Commands

| Task | Command |
|---|---|
| Build all TypeScript packages | `npm run build` |
| Typecheck strict monorepo | `npm run typecheck` |
| Full test suite (unit + property) | `npm test` |
| Property-based invariants only | `npm run test:property` |
| Scenario runner (live stack) | `npm run runner -- run all --seed 42 --scale 50` |
| Run single scenario | `npm run runner -- run 1 --seed 42` |
| Check all 10 invariants directly | `npm run runner -- invariants` |
| Scaled-down result lookup load test | `npm run load -- --url http://localhost:3007/lookup/cand-1 --requests 2000 --concurrency 50` |

## Demo Logins (password: `demo1234`)

| Role | Email |
|---|---|
| Candidate 1 | `candidate1@pariksha.demo` |
| Candidate 2 | `candidate2@pariksha.demo` |
| Controller | `controller@pariksha.demo` |
| Finance | `finance@pariksha.demo` |
| Scanning Agency | `scanning@pariksha.demo` |
| Subject Expert | `expert@pariksha.demo` |
| Department | `department@pariksha.demo` |
| Helpdesk | `helpdesk@pariksha.demo` |
| Admin | `admin@pariksha.demo` |

## Documentation Index

- [docs/solution.md](docs/solution.md) — Derived requirements, conflicts, architecture diagram, ADRs, honest scenario pass/fail table, AI usage
- [docs/events.md](docs/events.md) — Event envelope, upcasters, BullMQ queues, retry/DLQ rules, department HMAC-SHA256 verification
- [docs/openapi.yaml](docs/openapi.yaml) — OpenAPI 3.1 spec for public, service, and department endpoints
- [docs/operations.md](docs/operations.md) — Scaling, queue drain math, SMS vs WhatsApp cost trade-offs, deployment guide, alerts
- [docs/video-script.md](docs/video-script.md) — 3-minute walkthrough script

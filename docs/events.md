# ParikshaHub — Events & Queues Catalogue

## Event Envelope (all events)

Every event published through a service's transactional outbox and stored in `event_bus.event_log` conforms to this envelope:

```json
{
  "id": "uuid",
  "type": "domain.event_name",
  "schemaVersion": 1,
  "occurredAt": "2026-12-06T10:00:00.000Z",
  "traceId": "uuid",
  "causationId": "uuid-or-null",
  "correlationId": "uuid",
  "producer": "service-name",
  "aggregateType": "optional-aggregate",
  "aggregateId": "optional-id",
  "payload": {}
}
```

### Schema Evolution & Tolerant Readers (Scenario 17)
- Consumers ignore unknown extra fields (forward-compatible).
- Older event versions are transformed on read using `sharedUpcasters` in `packages/shared/src/envelope.ts`.
- Example: `allocation.seat_allocated` v1 → v2 adds `shiftLabel` and `seatCategory` with safe defaults.

## Core Queues (BullMQ on Redis)

| Queue | Priority / Role | Retry & Backoff | DLQ |
|---|---|---|---|
| `domain-events` | Outbox event fan-out | 5 attempts, exp backoff + jitter | `domain-events-dlq` |
| `allocation-bulk` | Bulk allocation & cancellation reallocation | 5 attempts, exp backoff | `allocation-bulk-dlq` |
| `admitcard-urgent` | **High priority**: photo updates, centre cancellation reissues | 5 attempts, exp backoff | `admitcard-urgent-dlq` |
| `admitcard-bulk` | Bulk admit card PDF generation | 5 attempts, exp backoff | `admitcard-bulk-dlq` |
| `scan-ingest` | Sheet image ingestion & OCR/read | 3 attempts, exp backoff | `scan-ingest-dlq` |
| `scan-dlq` | Corrupt sheet images (alerted, non-blocking) | Manual triage | — |
| `scoring-bulk` | Initial sheet scoring | 5 attempts, exp backoff | `scoring-bulk-dlq` |
| `scoring-rescore` | Targeted rescoring on revised key (resumable saga) | 5 attempts, exp backoff | `scoring-rescore-dlq` |
| `notifications-sms` | Rate-limited (100 msg/s token bucket) | 5 attempts, exp backoff | `notifications-sms-dlq` |
| `notifications-whatsapp` | Fallback + primary bulk share | 5 attempts, exp backoff | `notifications-whatsapp-dlq` |
| `dept-webhook` | Signed department push delivery | 10 attempts, exp backoff | `dept-webhook-dlq` |

## Department Webhook Signature Verification

Every outbound webhook from `department-gateway` includes:
- `X-Pariksha-Timestamp`: ISO timestamp or unix seconds string
- `X-Pariksha-Seq`: monotonic per-department integer sequence number
- `X-Pariksha-Signature`: lowercase hex HMAC-SHA256 digest

Verification formula (HMAC over `${timestamp}.${seq}.${rawBody}` using the shared department secret):

```ts
import crypto from 'node:crypto';

export function verifySignature(secret: string, timestamp: string, seq: number, rawBody: string, headerSig: string): boolean {
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${seq}.${rawBody}`)
    .digest('hex');
  const a = Buffer.from(headerSig, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
```

export type UserRole =
  | 'candidate'
  | 'controller'
  | 'finance'
  | 'scanning-agency'
  | 'subject-expert'
  | 'department'
  | 'helpdesk'
  | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export type ServiceState = 'UP' | 'DEGRADED' | 'DOWN';

export interface SystemStatusResponse {
  gateway: ServiceState;
  services: Record<string, ServiceState>;
}

export interface QrVerifyResponse {
  valid: boolean;
  status: string;
  version?: number;
  centreId?: string;
  shift?: number;
  error?: string;
}

export interface QrCheckHistoryItem {
  id: string;
  tokenPreview: string;
  fullToken: string;
  checkedAt: string;
  result: QrVerifyResponse;
}

export interface CandidateResultResponse {
  revision_no: number;
  candidate_id: string;
  rank: number;
  raw_marks: string;
  normalised_marks: string;
  old_marks?: string | null;
  change_reason?: string | null;
  revision_reason?: string | null;
}

export interface TraceEvent {
  seq: string | number;
  event_id: string;
  event_type: string;
  schema_version: number;
  producer: string;
  occurred_at: string;
  trace_id: string;
  correlation_id: string;
  causation_id?: string | null;
  payload: Record<string, unknown>;
}

export interface TraceLookupResponse {
  traceId: string;
  count: number;
  events: TraceEvent[];
}

export type NavTab = 'overview' | 'verify' | 'results' | 'traces' | 'auth' | 'architecture';

export interface DemoAccount {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  description: string;
  permissions: string[];
}

export interface ServiceMetadata {
  key: string;
  label: string;
  port: number;
  schema: string;
  responsibility: string;
  invariant: string;
}

export const DEMO_ACCOUNTS: DemoAccount[] = [
  {
    id: 'staff-admin',
    email: 'admin@pariksha.demo',
    name: 'System Admin',
    role: 'admin',
    description: 'Full platform oversight, trace audits, and result lookups.',
    permissions: ['All Results', 'Event Traces', 'Admin Controls'],
  },
  {
    id: 'staff-controller',
    email: 'controller@pariksha.demo',
    name: 'Controller of Exams',
    role: 'controller',
    description: 'Exam scheduling, publication oversight, and trace verification.',
    permissions: ['All Results', 'Event Traces'],
  },
  {
    id: 'staff-helpdesk',
    email: 'helpdesk@pariksha.demo',
    name: 'Helpdesk Agent',
    role: 'helpdesk',
    description: 'Candidate support, result checks, and event timeline lookups.',
    permissions: ['All Results', 'Event Traces'],
  },
  {
    id: 'cand-1',
    email: 'candidate1@pariksha.demo',
    name: 'Aarav Sharma',
    role: 'candidate',
    description: 'Sample registered candidate (strictly isolated to cand-1).',
    permissions: ['Own Result Only'],
  },
  {
    id: 'cand-2',
    email: 'candidate2@pariksha.demo',
    name: 'Diya Reddy',
    role: 'candidate',
    description: 'Sample registered candidate (strictly isolated to cand-2).',
    permissions: ['Own Result Only'],
  },
  {
    id: 'staff-finance',
    email: 'finance@pariksha.demo',
    name: 'Finance Officer',
    role: 'finance',
    description: 'Fee reconciliation and single-refund objection auditing.',
    permissions: ['Role Scoped'],
  },
  {
    id: 'staff-scanning',
    email: 'scanning@pariksha.demo',
    name: 'Scanning Agency',
    role: 'scanning-agency',
    description: 'Chunked OMR batch uploads and SHA-256 deduplication.',
    permissions: ['Role Scoped'],
  },
  {
    id: 'staff-expert',
    email: 'expert@pariksha.demo',
    name: 'Subject Expert',
    role: 'subject-expert',
    description: 'Answer key curation, objections, and dropped-question rulings.',
    permissions: ['Role Scoped'],
  },
  {
    id: 'dept-1',
    email: 'department@pariksha.demo',
    name: 'Revenue Dept',
    role: 'department',
    description: 'Receiving HMAC-SHA256 signed webhook and catch-up feeds.',
    permissions: ['Webhook Feed'],
  },
];

export const SERVICE_DIRECTORY: ServiceMetadata[] = [
  {
    key: 'identity',
    label: 'Identity & Auth',
    port: 3001,
    schema: 'identity',
    responsibility: 'HS256 JWT authentication, RBAC roles, and candidate photo versioning.',
    invariant: 'INV-10 Ownership & RBAC',
  },
  {
    key: 'payments',
    label: 'Payments & Refunds',
    port: 3002,
    schema: 'payments',
    responsibility: 'Status-query authoritative fees (₹500) and objection refunds (₹100).',
    invariant: 'INV-1 Zero Double Charge',
  },
  {
    key: 'allocation',
    label: 'Centre Allocation',
    port: 3003,
    schema: 'allocation',
    responsibility: 'Deterministic seat allocation, ground-floor priority & minimal reallocation.',
    invariant: 'INV-2/3 Capacity Safe',
  },
  {
    key: 'admitcard',
    label: 'Admit Cards',
    port: 3004,
    schema: 'admitcard',
    responsibility: 'Urgent/bulk priority queues, PDF versioning, and zero-PII QR verification.',
    invariant: 'INV-8 Single Valid Card',
  },
  {
    key: 'scanning',
    label: 'OMR Scanning',
    port: 3005,
    schema: 'scanning',
    responsibility: 'SHA-256 deduplication, corrupt image DLQ isolation & human review queue.',
    invariant: 'INV-4 Unique Sheet Hash',
  },
  {
    key: 'scoring',
    label: 'Scoring & Merit',
    port: 3006,
    schema: 'scoring',
    responsibility: 'Decimal.js HALF_UP normalisation, multi-answer keys & rescoring sagas.',
    invariant: 'INV-5 Traceable Marks',
  },
  {
    key: 'results',
    label: 'Results Read Model',
    port: 3007,
    schema: 'results',
    responsibility: 'Clock-gated atomic publication pointer with Redis-cached lookups.',
    invariant: 'INV-6/7 Atomic & Reasoned',
  },
  {
    key: 'notifications',
    label: 'Notifications',
    port: 3008,
    schema: 'notifications',
    responsibility: 'Hybrid WhatsApp + SMS delivery ledger with silent-drop fallback sweeper.',
    invariant: 'INV-9 No Duplicate Sends',
  },
  {
    key: 'deptGateway',
    label: 'Department Gateway',
    port: 3009,
    schema: 'department_gateway',
    responsibility: 'HMAC-SHA256 signed webhook push with monotonic sequence catch-up pull.',
    invariant: 'Ordered Delivery Feed',
  },
];

export const CORE_INVARIANTS: Array<{ id: string; title: string; guarantee: string; layer: string }> = [
  {
    id: 'INV-1',
    title: 'Exactly-Once Payments & Refunds',
    guarantee: 'At most one SUCCEEDED exam fee per applicant and one refund per objection.',
    layer: 'Partial UNIQUE Index',
  },
  {
    id: 'INV-2',
    title: 'Capacity & Seat Safety',
    guarantee: 'No centre-shift exceeds capacity; no two active candidates share a seat.',
    layer: 'CHECK + UNIQUE Constraint',
  },
  {
    id: 'INV-3',
    title: 'Deterministic Allocation',
    guarantee: 'Identical input yields identical centre, shift, and seat assignments.',
    layer: 'Pure Domain Function',
  },
  {
    id: 'INV-4',
    title: 'Deduplicated Scanning',
    guarantee: 'SHA-256 hash guards against duplicate batch or sheet ingestion.',
    layer: 'UNIQUE(batch_sha256)',
  },
  {
    id: 'INV-5',
    title: 'Traceable Fixed-Point Scoring',
    guarantee: 'Every mark uses decimal.js ROUND_HALF_UP and links to image hash & key version.',
    layer: 'PK(sheet_id, key_version)',
  },
  {
    id: 'INV-6',
    title: 'Atomic Result Publication',
    guarantee: 'Staged results go live via one clock-gated publication pointer flip.',
    layer: 'Transactional Pointer',
  },
  {
    id: 'INV-7',
    title: 'Reasoned Post-Live Revisions',
    guarantee: 'Corrections create a new numbered revision with a mandatory non-empty reason.',
    layer: 'CHECK(length(trim(reason)) > 0)',
  },
  {
    id: 'INV-8',
    title: 'Single Valid Admit Card',
    guarantee: 'Issuing a replacement card immediately invalidates prior QR tokens.',
    layer: 'Partial UNIQUE(candidate_id)',
  },
  {
    id: 'INV-9',
    title: 'Idempotent Notifications',
    guarantee: 'No duplicate dispatch per candidate, event, and delivery channel.',
    layer: 'UNIQUE(candidate, event, channel)',
  },
  {
    id: 'INV-10',
    title: 'Strict Ownership & Privacy',
    guarantee: 'RBAC and per-object checks block cross-candidate access (HTTP 403).',
    layer: 'API Gateway Guard',
  },
];

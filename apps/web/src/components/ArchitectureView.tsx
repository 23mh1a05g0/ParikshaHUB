import React from 'react';
import { CORE_INVARIANTS, SERVICE_DIRECTORY } from '../types';

const PIPELINE_STEPS = [
  {
    step: 'Step 01',
    title: 'Transactional Outbox',
    desc: 'State mutation and event envelope commit atomically in one PostgreSQL transaction.',
  },
  {
    step: 'Step 02',
    title: 'Immutable Event Log',
    desc: 'Append-only event_bus.event_log preserves full sequence history for replay & tracing.',
  },
  {
    step: 'Step 03',
    title: 'Priority BullMQ Lanes',
    desc: 'Separate urgent vs. bulk queues with exponential backoff and DLQ isolation.',
  },
  {
    step: 'Step 04',
    title: 'Idempotent Inbox',
    desc: 'Consumers deduplicate on (consumer, message_id) so retries never double-apply.',
  },
  {
    step: 'Step 05',
    title: 'Decoupled Read Model',
    desc: 'Results serve from isolated storage + Redis even while scoring workers are stopped.',
  },
];

export function ArchitectureView() {
  return (
    <>
      <header className="page-header">
        <div>
          <div className="eyebrow">Platform Reference</div>
          <h1 className="page-title">Architecture &amp; Core Invariants</h1>
          <p className="page-subtitle">
            Every critical recruitment guarantee is enforced in PostgreSQL constraints, row locks,
            and idempotent event processing rather than application code alone.
          </p>
        </div>
      </header>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Event-Driven Resilience Pipeline</h2>
            <p className="card-subtitle">
              Standardized dataflow across all 9 services and 2 scalable worker pools.
            </p>
          </div>
        </div>
        <div className="card-body">
          <div className="pipeline">
            {PIPELINE_STEPS.map((p) => (
              <div key={p.step} className="pipe-step">
                <div className="pipe-num">{p.step}</div>
                <div className="pipe-title">{p.title}</div>
                <div className="pipe-desc">{p.desc}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">10 Non-Negotiable System Invariants</h2>
            <p className="card-subtitle">Verified continuously by database constraints and live audit checks.</p>
          </div>
        </div>
        <div className="card-body">
          <div className="invariants-grid">
            {CORE_INVARIANTS.map((inv) => (
              <article key={inv.id} className="inv-card">
                <div className="inv-top">
                  <span className="badge badge-navy">{inv.id}</span>
                  <span className="badge badge-gold">{inv.layer}</span>
                </div>
                <div className="inv-title">{inv.title}</div>
                <p className="inv-desc">{inv.guarantee}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Service-Per-Schema Topology</h2>
            <p className="card-subtitle">Strictly isolated PostgreSQL schemas with zero cross-service foreign keys.</p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Service</th>
                <th>Schema</th>
                <th>Internal Port</th>
                <th>Primary Guarantee</th>
                <th>Responsibility</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>API Gateway (BFF)</strong></td>
                <td className="mono">event_bus (read)</td>
                <td className="mono">3000</td>
                <td><span className="badge badge-navy">Auth &amp; Trace</span></td>
                <td>Central JWT verification, RBAC guard, status aggregator, and trace queries.</td>
              </tr>
              {SERVICE_DIRECTORY.map((svc) => (
                <tr key={svc.key}>
                  <td><strong>{svc.label}</strong></td>
                  <td className="mono">{svc.schema}</td>
                  <td className="mono">{svc.port}</td>
                  <td><span className="badge badge-gold">{svc.invariant}</span></td>
                  <td>{svc.responsibility}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/**
 * Scaled-down load test for Result Lookup endpoint (zero extra dependencies).
 * Usage:
 *   npm run load -- --url http://localhost:3007/lookup/cand-1 --requests 2000 --concurrency 50
 */
const args = process.argv.slice(2);
function getArg(name: string, fallback: string): string {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback;
}

const url = getArg('url', 'http://localhost:3007/lookup/cand-1');
const totalRequests = Number(getArg('requests', '1000'));
const concurrency = Number(getArg('concurrency', '50'));

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]! * 100) / 100;
}

async function main() {
  const latencies: number[] = [];
  let errors = 0;
  let nextIdx = 0;
  const startAll = performance.now();

  const worker = async () => {
    while (true) {
      const i = nextIdx++;
      if (i >= totalRequests) return;
      const t0 = performance.now();
      try {
        const res = await fetch(url);
        if (!res.ok) errors += 1;
        await res.arrayBuffer();
      } catch {
        errors += 1;
      }
      latencies.push(performance.now() - t0);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const elapsedSec = (performance.now() - startAll) / 1000;
  latencies.sort((a, b) => a - b);

  console.log(
    JSON.stringify(
      {
        url,
        totalRequests,
        concurrency,
        elapsedSec: Math.round(elapsedSec * 100) / 100,
        rps: Math.round(totalRequests / elapsedSec),
        p50Ms: percentile(latencies, 50),
        p95Ms: percentile(latencies, 95),
        p99Ms: percentile(latencies, 99),
        errorRatePct: Math.round((errors / totalRequests) * 10000) / 100,
        errors,
      },
      null,
      2
    )
  );
}

void main();

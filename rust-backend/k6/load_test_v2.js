import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.API_URL || 'http://localhost:8080';
const TOKEN = __ENV.PETUGAS_TOKEN || '';
const SAMPLE_QR = __ENV.SAMPLE_QR || 'GW-sample';

export const options = {
  scenarios: {
    // 1. Booth scan burst (100 req/sec)
    booth_scan_burst: {
      executor: 'constant-arrival-rate',
      rate: 100,
      timeUnit: '1s',
      duration: '1m',
      preAllocatedVUs: 50,
      maxVUs: 200,
      exec: 'boothScanScenario',
    },
    // 2. Public config / health soak (simulates landing page traffic)
    public_landing: {
      executor: 'ramping-vus',
      startVUs: 10,
      stages: [
        { duration: '30s', target: 200 },
        { duration: '1m', target: 200 },
        { duration: '30s', target: 0 },
      ],
      exec: 'publicConfigScenario',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{scenario:booth_scan_burst}': ['p(95)<500'],
  },
};

export function publicConfigScenario() {
  const res = http.get(`${BASE}/api/v1/config/public`);
  check(res, { 'config 200': (r) => r.status === 200 });
  sleep(0.5);
}

export function boothScanScenario() {
  const params = {
    headers: {
      'Content-Type': 'application/json',
      ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
    },
  };
  const payload = JSON.stringify({ token: SAMPLE_QR });
  const res = http.post(`${BASE}/api/v1/booth/scan`, payload, params);
  check(res, {
    'scan ok or 401/404': (r) => [200, 401, 404].includes(r.status),
  });
}

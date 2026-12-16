# TPS-UTM-Param Expert — Optional Live Browser Worker Deployment Guide (Batch 06)

The automated live browser testing worker (`worker/browser-worker.ts`) is an **optional, isolated Node.js/Playwright process** designed for VPS, dedicated VM, or container deployment outside shared web hosting.

If no worker is deployed or Chromium binaries are unavailable, the core application continues working normally using **Offline Simulation** and **Manual DevTools Evidence Recording**, and disables live browser runs with a clear status explanation (`503 WORKER_UNAVAILABLE` / `Blocked`).

---

## 1. Architecture & Authenticated Job Interface

The worker never connects directly to the application database. It communicates exclusively over HTTPS with the main application using a shared secret sent via `X-Worker-Token` (verified with `crypto.timingSafeEqual`):

| Endpoint | Method | Purpose |
| :--- | :--- | :--- |
| `/api/v1/tests/worker/internal/heartbeat` | `POST` | Registers worker health, browser version, concurrency cap, and active job count (60s TTL). |
| `/api/v1/tests/worker/internal/claim` | `POST` | Atomically claims the oldest `queued` job and transitions it to `running`. |
| `/api/v1/tests/worker/internal/jobs/:jobId/complete` | `POST` | Submits captured parent URL, iframe DOM SRC, frame request/redirect chain, headers, console errors, timing, and redacted artifacts (`<= 512 KB`). |

---

## 2. Security Controls & Hardening

1. **Verified Project Targets Only**: Jobs are rejected (`403 TARGET_NOT_AUTHORIZED`) unless the target landing URL origin matches a `verified_domains` record (`status = 'verified'`) belonging to that project.
2. **No Automatic Live Form Submissions**: Production runs strictly forbid form submissions (`403 LIVE_SUBMISSION_FORBIDDEN`). Controlled test submissions require non-production `WORKER_ALLOWED_TEST_ORIGINS` plus explicit `submission_approval_confirmed: true`.
3. **Strict Network Egress & DNS Rebinding Guard**:
   - Every landing URL, redirect hop, iframe navigation, and subresource is validated through `validateWorkerEgressUrl`.
   - Blocks `file:`, `javascript:`, `data:`, embedded credentials, loopback (`127.0.0.0/8`, `::1`), RFC1918 private networks (`10/8`, `172.16/12`, `192.168/16`), link-local / cloud metadata (`169.254.169.254`, `169.254.170.2`, `metadata.google.internal`, `fd00:ec2::254`), CGNAT, ULA, IPv4-mapped IPv6 (`::ffff:127.0.0.1`, `::ffff:7f00:1`), and DNS rebinding mid-run.
   - `WORKER_ALLOWED_TEST_ORIGINS` is **rejected at startup** (`SECURITY_CONFIG_ERROR`) when `APP_ENV=production`.
4. **Isolated Contexts & Bounded Resources**:
   - Each job creates a fresh `browser.newContext()` and closes it in `finally` — no cookies, localStorage, or cache persist between jobs.
   - Concurrency is capped (`WORKER_MAX_CONCURRENCY`, 1–8, default `2`), timeouts are enforced (`WORKER_DEFAULT_TIMEOUT_MS`, 3–30s, default `15000`), console errors are redacted & capped at 50 entries, and artifacts are capped at 3 per job (`<= 512 KB` each, SHA-256 hashed).
5. **Evidence Honesty**:
   - HTTP `200` or iframe load NEVER marks `iframe_readiness` or `final_lead_evidence` as `Pass`.
   - Stage 4 requires authenticated cooperative readiness (`postmessage_ack`); Stage 5 requires authenticated CRM/webhook lead receipt (`crm_webhook_receipt`).

---

## 3. VPS / Container Installation

### Main Application Environment (`.env`)
```bash
PLAYWRIGHT_WORKER_ENABLED="true"
PLAYWRIGHT_WORKER_TOKEN="<generate-64-char-random-secret>"
WORKER_MAX_CONCURRENCY="2"
WORKER_DEFAULT_TIMEOUT_MS="15000"
# Leave empty in production (startup fails if set when APP_ENV=production)
WORKER_ALLOWED_TEST_ORIGINS=""
```

### Dedicated Worker Host Setup (Non-Root User)
```bash
# 1. Create dedicated non-root user
sudo useradd --system --create-home --shell /usr/sbin/nologin tps-worker

# 2. Install Playwright and headless Chromium on the isolated worker host only
npm install --no-save playwright
npx playwright install --with-deps chromium

# 3. Run the isolated worker
APP_URL="https://app.your-domain.example" \
PLAYWRIGHT_WORKER_TOKEN="<same-64-char-secret>" \
WORKER_ID="pw-worker-prod-01" \
WORKER_MAX_CONCURRENCY="2" \
WORKER_POLL_MS="3000" \
npx tsx worker/browser-worker.ts
```

### Recommended OS / Network Firewall Hardening
- Run the worker inside an isolated Docker container or VM with `--cap-drop=ALL`, read-only root filesystem (writable `/tmp`), and memory/CPU limits (`--memory=1g --cpus=1`).
- Enforce host-level outbound firewall rules (`iptables` / `nftables` / cloud security groups) blocking outbound TCP/UDP from the worker host to `169.254.0.0/16`, `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, and `fc00::/7`, permitting only outbound HTTPS (`443`) to the application API and verified public targets.

### Example `systemd` Unit (`/etc/systemd/system/tps-utm-worker.service`)
```ini
[Unit]
Description=TPS-UTM-Param Expert Isolated Playwright Worker
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=tps-worker
Group=tps-worker
WorkingDirectory=/opt/tps-utm-expert
EnvironmentFile=/etc/tps-utm-expert/worker.env
ExecStart=/usr/bin/npx tsx worker/browser-worker.ts
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

---

## 4. Manual Fallback (Shared Hosting / No Browser Binaries)

When Playwright or Chromium binaries are absent (for example, shared Apache/PHP hosting or minimal containers):
1. Set `PLAYWRIGHT_WORKER_ENABLED="false"`.
2. In **UTM Tester**, the **Live Run** button automatically disables with an explicit status message.
3. Run **Offline Simulation**, follow the generated **Manual DevTools Verification Checklist**, and record manual observations (`manual_devtools` / `manual_user`) on saved Test Runs.

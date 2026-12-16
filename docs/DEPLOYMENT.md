# Deployment & Local Development Guide — TPS-UTM-Param Expert

**Author:** Tejinder Pal Singh (`www.tezizone.in`)  
**Target Version:** `1.0.0` (Batch 01 Foundation)

---

## 1. Local Development (Current Node.js / Express + Vite Workspace)

### Prerequisites
- Node.js `22.x` (verified on `v22.23.5`)
- npm `10.x` (verified on `10.9.9`)

### Setup & Verification Commands
```bash
# 1. Copy environment template (never commit .env)
cp .env.example .env

# 2. Install dependencies
npm install

# 3. Run TypeScript static analysis
npm run lint

# 4. Run Batch 01 automated foundation tests
npm test

# 5. Build frontend production assets
npm run build

# 6. Start local dev server on port 3000
npm run dev
```

Verify the minimal health route:
```bash
curl -i http://localhost:3000/health
```
Expected response (`200 OK`, no configuration leakage):
```json
{"status":"ok","timestamp":"2026-12-11T00:00:00.000Z"}
```

---

## 2. Target LAMP Deployment Profile (Apache + PHP/Laravel + MySQL/InnoDB)

> **Environment Blocker Note**: `php`, `composer`, and `mysql` are not installed inside this AI Studio Node.js container. Execute the steps below on a target LAMP host (PHP `8.3+`, Composer `2.7+`, MySQL `8.0+` / InnoDB, Node `22+`).

### Supported Target Versions (Verify via official docs prior to install)
- PHP `8.3` or `8.4` (`pdo_mysql`, `mbstring`, `openssl`, `ctype`, `json`, `tokenizer`, `xml`)
- Laravel `11.x` or `12.x` (mutually compatible with selected PHP version)
- MySQL `8.0+` (InnoDB default storage engine, `utf8mb4_unicode_ci`)
- Apache `2.4+` with `mod_rewrite` and `mod_headers`

### Apache VirtualHost Document-Root & Security Configuration
Point `DocumentRoot` strictly to the `public/` directory so `.env`, `storage/`, `vendor/`, and backup archives are never web-accessible:

```apache
<VirtualHost *:443>
    ServerName utm.example.com
    DocumentRoot /var/www/tps-utm-expert/public

    <Directory /var/www/tps-utm-expert/public>
        AllowOverride All
        Options -Indexes -MultiViews
        Require all granted
    </Directory>

    # Deny access to dotfiles, backups, and environment files
    <FilesMatch "^\.(env|git|htaccess)">
        Require all denied
    </FilesMatch>

    # Baseline security headers
    Header always set X-Content-Type-Options "nosniff"
    Header always set Referrer-Policy "strict-origin-when-cross-origin"
    Header always set Strict-Transport-Security "max-age=31536000; includeSubDomains"
</VirtualHost>
```

### Public `.htaccess` Rewrite Rules (`public/.htaccess`)
```apache
<IfModule mod_rewrite.c>
    RewriteEngine On

    # Preserve Authorization header for API requests
    RewriteCond %{HTTP:Authorization} .
    RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]

    # Redirect trailing slashes if not a directory
    RewriteCond %{REQUEST_FILENAME} !-d
    RewriteCond %{REQUEST_URI} (.+)/$
    RewriteRule ^ %1 [L,R=301]

    # Route all non-file requests to front controller
    RewriteCond %{REQUEST_FILENAME} !-d
    RewriteCond %{REQUEST_FILENAME} !-f
    RewriteRule ^ index.php [L]
</IfModule>
```

---

## 3. Advanced VPS Deployment Profile (Optional Isolated Browser Worker)

The automated live browser testing worker (scheduled for **Batch 06**) is deployed as a separate, unprivileged Node.js + Playwright service:

- **Process Isolation**: Run under a dedicated non-root system user or isolated container with read-only root filesystem and bounded `/tmp` artifact quota.
- **Authentication**: Accepts jobs only over private loopback/VPN or mTLS using a rotated bearer secret (`PLAYWRIGHT_WORKER_TOKEN`).
- **Egress Firewall**: Enforce outbound firewall + application-level DNS/IP checks blocking `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, and IPv6 loopback/ULA/link-local ranges.
- **Graceful Degradation**: If `PLAYWRIGHT_WORKER_ENABLED=false` or the worker is unreachable, the core application remains 100% functional and disables only automated live browser runs with a clear UI explanation and manual DevTools fallback.
- **Redis / Rust Policy**: Do not deploy Redis or Rust unless measured load benchmarks demonstrate a real bottleneck.

---

## 4. Docker & Release Packaging (Batch 12)

Build and run the hardened Node.js 22 container profile with non-root execution, dropped capabilities, and persistent volume storage:

```bash
# 1. Set production secrets in environment or .env
export APP_SECRET_KEY="$(openssl rand -hex 32)"

# 2. Build and start the core application (port 3000)
docker compose up -d --build app

# 3. Optional: Start the isolated browser worker alongside the app
docker compose --profile worker up -d
```

To generate a secret-free release bundle and `SHA256SUMS.txt` manifest:

```bash
npm run lint
npm test
npm run build
npm run package:release
```

Artifacts are written to `release/tps-utm-param-expert-v1.0.0.tar.gz`, `release/release-manifest.json`, and `release/SHA256SUMS.txt`.


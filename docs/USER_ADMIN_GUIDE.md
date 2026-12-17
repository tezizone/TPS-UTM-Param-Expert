# User & Administrator Guide — TPS-UTM-Param Expert (`v1.0.0`)

**Author:** Tejinder Pal Singh (`www.tezizone.in`)

---

## 1. First-Run Installation & Production Security
1. Copy `.env.example` to `.env` and set a 32+ character `APP_SECRET_KEY`.
2. In production (`APP_ENV=production`), ensure:
   - `DEMO_PROFILE_ENABLED=false` (startup hard-fails if `true`)
   - `ALLOW_UNSIGNED_UPDATES=false` (startup hard-fails if `true`)
   - `WORKER_ALLOWED_TEST_ORIGINS=""` (startup hard-fails if non-empty)
3. Start the server (`npm start` or Docker Compose) or run `npx tsx scripts/install.ts` to create the initial `owner_admin` account and primary workspace. Once completed, `/api/v1/installer/setup` permanently locks.

## 2. Tracking SDK Installation (HTML / PHP Pages)
Paste the snippet generated in **Campaigns & UTM Builder -> Website Tracking SDK** before `</body>`:
- Use `data-src` on iframes when possible so the SDK sets `src` before the initial frame request fires.
- If consent gating is enabled on your project, grant consent via `window.TPSUtmSDK.setConsent(true)` after your consent banner accepts; revoke via `window.TPSUtmSDK.setConsent(false)`.
- For step-by-step operator walkthroughs and copyable/testable samples, open the **Help** and **Knowledge Base** tabs in the admin sidebar or read `docs/HELP_AND_KNOWLEDGE_BASE.md`.

## 3. SMTP & Multi-Factor Verification
- **Configure SMTP (`Settings -> Configure SMTP`)**: Supports Gmail, Outlook/Microsoft 365, Amazon SES, SendGrid, Mailgun, Postmark, Zoho Mail, and Custom SMTP. Passwords are encrypted at rest with AES-256-GCM.
- **Workspace & Security (`Settings -> Workspace & Security Settings`)**:
  - Choose any IANA world timezone (default `Asia/Kolkata`).
  - Backend **Multi-Factor Verification** is **disabled by default** (`MFA_VERIFICATION_ENABLED=false`) and can be toggled on/off by a workspace `owner_admin`.
  - Users can verify recovery email and SMS/phone numbers in Settings or enroll a TOTP authenticator app under **Profile**.

## 4. Backups, Restore Rehearsal & Update Center (`Hardening & Updates`)
- **Signed Backups**: Generate compressed `.json.gz` snapshots (`workspace` or `full_instance`) with redacted secrets and HMAC-SHA256 signatures. Always run **Rehearse Restore** to confirm zero foreign-key violations inside an isolated in-memory database before maintenance.
- **Update Center**: Unsigned remote updates are disabled by default. Verify Ed25519 or HMAC-SHA256 manifests from trusted release origins (`releases.tezizone.in`, `updates.tezizone.in`, `github.com`), apply with an automatic preflight backup, and test rollback readiness.

## 5. Troubleshooting
- **Forgotten Admin Password**: Run `npx tsx scripts/reset-password.ts <username-or-email>` on the server host.
- **Live Browser Run Shows `503 WORKER_UNAVAILABLE`**: Playwright/Chromium is optional and runs on an isolated worker host (`docs/WORKER_DEPLOYMENT.md`). Use **Offline Simulation** + **Manual DevTools Evidence Recording** in **UTM Tester**.
- **AI Assistant Offline**: If no AI provider key is configured or the provider returns an error, the assistant falls back to local read-only evidence diagnostics without breaking core tracking.

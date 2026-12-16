import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import { getAllTimezones } from '../src/lib/timezones.ts';

function startDisposableServer(envOverrides: Record<string, string | undefined> = {}) {
  const { app, db } = createApp({
    SQLITE_DB_PATH: ':memory:',
    APP_ENV: 'local',
    DEMO_PROFILE_ENABLED: 'true',
    ...envOverrides,
  });
  const server = http.createServer(app);
  return new Promise<{ server: http.Server; baseUrl: string; db: typeof db }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, db });
    });
  });
}

async function installOwner(baseUrl: string) {
  const res = await fetch(`${baseUrl}/api/v1/installer/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'owner_settings',
      email: 'owner@tezizone.in',
      full_name: 'Settings Owner',
      password: 'StrongPassword#2026',
      workspace_name: 'Primary UTM Workspace',
      timezone: 'Asia/Kolkata',
      enable_mfa: false,
    }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as {
    data: { session_token: string; csrf_token: string; workspace: { id: number } };
  };
  return {
    token: body.data.session_token,
    csrf: body.data.csrf_token,
    workspaceId: body.data.workspace.id,
  };
}

test('Settings — Configure SMTP supports multiple providers, masks secrets, blocks SSRF hosts & demo accounts', async () => {
  const { server, baseUrl, db } = await startDisposableServer();
  try {
    const owner = await installOwner(baseUrl);
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${owner.token}`,
      'X-CSRF-Token': owner.csrf,
    };

    // 1. Presets include Google/Gmail, Yahoo, Microsoft 365, SES, SendGrid, Mailgun, etc.
    const presetsRes = await fetch(`${baseUrl}/api/v1/settings/smtp/presets`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    assert.equal(presetsRes.status, 200);
    const presetsData = (await presetsRes.json()) as {
      data: { presets: Array<{ id: string; host: string }> };
    };
    const presetIds = presetsData.data.presets.map((p) => p.id);
    assert.ok(presetIds.includes('gmail'));
    assert.ok(presetIds.includes('yahoo'));
    assert.ok(presetIds.includes('sendgrid'));
    assert.ok(presetIds.includes('amazon_ses'));

    // 2. Create first provider (Google / Gmail)
    const gmailSecret = 'abcd-efgh-ijkl-mnop';
    const createGmail = await fetch(`${baseUrl}/api/v1/settings/smtp`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Primary Gmail Relay',
        provider_preset: 'gmail',
        host: 'smtp.gmail.com',
        port: 587,
        encryption: 'starttls',
        auth_required: true,
        username: 'alerts@tezizone.in',
        password: gmailSecret,
        from_email: 'alerts@tezizone.in',
        from_name: 'TPS-UTM Alerts',
        is_default: true,
      }),
    });
    assert.equal(createGmail.status, 201);
    const gmailBody = (await createGmail.json()) as {
      data: {
        provider: {
          id: number;
          has_password: boolean;
          is_default: boolean;
          password?: string;
          password_enc?: string;
        };
      };
    };
    assert.equal(gmailBody.data.provider.has_password, true);
    assert.equal(gmailBody.data.provider.is_default, true);
    assert.equal(gmailBody.data.provider.password, undefined);
    assert.equal(gmailBody.data.provider.password_enc, undefined);
    assert.ok(!JSON.stringify(gmailBody).includes(gmailSecret));

    // 3. Create second provider (Yahoo Mail)
    const createYahoo = await fetch(`${baseUrl}/api/v1/settings/smtp`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Backup Yahoo SMTP',
        provider_preset: 'yahoo',
        host: 'smtp.mail.yahoo.com',
        port: 465,
        encryption: 'tls',
        auth_required: true,
        username: 'ops@yahoo.com',
        password: 'yahoo-app-password-9999',
        from_email: 'ops@yahoo.com',
        from_name: 'Ops Mailer',
        is_default: false,
      }),
    });
    assert.equal(createYahoo.status, 201);
    const yahooId = ((await createYahoo.json()) as { data: { provider: { id: number } } }).data.provider.id;

    // 4. Switch default to Yahoo Mail and confirm Gmail is demoted
    const setDefaultRes = await fetch(`${baseUrl}/api/v1/settings/smtp/${yahooId}/default`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(setDefaultRes.status, 200);

    const listRes = await fetch(`${baseUrl}/api/v1/settings/smtp`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    const listData = (await listRes.json()) as {
      data: { providers: Array<{ id: number; is_default: boolean; name: string }> };
    };
    assert.equal(listData.data.providers.length, 2);
    assert.equal(listData.data.providers.find((p) => p.id === yahooId)?.is_default, true);
    assert.equal(listData.data.providers.find((p) => p.id === gmailBody.data.provider.id)?.is_default, false);
    assert.ok(!JSON.stringify(listData).includes(gmailSecret));

    // 5. Block SSRF loopback, private IP, and cloud metadata SMTP hosts
    for (const blockedHost of ['127.0.0.1', 'localhost', '169.254.169.254', '10.0.0.5']) {
      const ssrfRes = await fetch(`${baseUrl}/api/v1/settings/smtp`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'Blocked Host Test',
          provider_preset: 'custom_smtp',
          host: blockedHost,
          port: 587,
          encryption: 'starttls',
          from_email: 'alerts@tezizone.in',
        }),
      });
      assert.equal(ssrfRes.status, 422, `Expected 422 for blocked host ${blockedHost}`);
    }

    // 6. Demo sandbox account cannot create SMTP providers
    const demoLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'Demo', password: 'Demo' }),
    });
    const demoData = (await demoLogin.json()) as {
      data: { session_token: string; csrf_token: string };
    };
    const demoSmtpRes = await fetch(`${baseUrl}/api/v1/settings/smtp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${demoData.data.session_token}`,
        'X-CSRF-Token': demoData.data.csrf_token,
      },
      body: JSON.stringify({
        name: 'Demo Attempt',
        provider_preset: 'gmail',
        host: 'smtp.gmail.com',
        port: 587,
        encryption: 'starttls',
        from_email: 'demo@example.com',
      }),
    });
    assert.equal(demoSmtpRes.status, 403);
  } finally {
    server.close();
    db.close();
  }
});

test('Settings — All World Timezones validation and Enhanced 2-Step Verification (Email & Phone channels + login challenge)', async () => {
  const { server, baseUrl, db } = await startDisposableServer();
  try {
    // 1. Verify helper provides full IANA world timezones (> 350 zones including Asia/Kolkata & Pacific/Auckland)
    const tzList = getAllTimezones();
    assert.ok(tzList.length > 350, `Expected >350 world timezones, got ${tzList.length}`);
    assert.ok(tzList.some((z) => z.id === 'Asia/Kolkata'));
    assert.ok(tzList.some((z) => z.id === 'Pacific/Auckland'));
    assert.ok(tzList.some((z) => z.id === 'America/Sao_Paulo'));

    const owner = await installOwner(baseUrl);
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${owner.token}`,
      'X-CSRF-Token': owner.csrf,
    };

    // 2. Update workspace timezone to diverse IANA zones and reject invalid zone
    for (const tz of ['Pacific/Auckland', 'America/Sao_Paulo', 'Asia/Kolkata']) {
      const tzRes = await fetch(`${baseUrl}/api/v1/workspaces/${owner.workspaceId}/settings`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ name: 'Primary UTM Workspace', timezone: tz }),
      });
      assert.equal(tzRes.status, 200);
      const tzBody = (await tzRes.json()) as { data: { timezone: string } };
      assert.equal(tzBody.data.timezone, tz);
    }

    const badTzRes = await fetch(`${baseUrl}/api/v1/workspaces/${owner.workspaceId}/settings`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Primary UTM Workspace', timezone: 'Mars/Olympus_Mons' }),
    });
    assert.equal(badTzRes.status, 422);

    // 3. MFA Verification MUST still be disabled by default
    const policyBefore = await fetch(`${baseUrl}/api/v1/auth/mfa/policy`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    }).then((r) => r.json());
    assert.equal(policyBefore.data.mfa_verification_enabled, false);
    assert.equal(policyBefore.data.allowed_methods.email, true);
    assert.equal(policyBefore.data.allowed_methods.phone, true);

    // 4. Add & verify Email verification channel
    const addEmailRes = await fetch(`${baseUrl}/api/v1/auth/mfa/channels`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        channel_type: 'email',
        destination: 'security-backup@tezizone.in',
      }),
    });
    assert.equal(addEmailRes.status, 201);
    const addEmailBody = (await addEmailRes.json()) as {
      data: { verification: { dev_preview_code?: string } };
    };
    const emailCode = addEmailBody.data.verification.dev_preview_code;
    assert.ok(emailCode && /^\d{6}$/.test(emailCode));

    // Wrong code must fail
    const badVerify = await fetch(`${baseUrl}/api/v1/auth/mfa/channels/verify`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ channel_type: 'email', code: '000000' }),
    });
    assert.equal(badVerify.status, 422);

    // Correct 6-digit code verifies email channel
    const okEmailVerify = await fetch(`${baseUrl}/api/v1/auth/mfa/channels/verify`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ channel_type: 'email', code: emailCode }),
    });
    assert.equal(okEmailVerify.status, 200);

    // 5. Add & verify Phone verification channel (E.164 format)
    const badPhoneRes = await fetch(`${baseUrl}/api/v1/auth/mfa/channels`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ channel_type: 'phone', destination: '12345' }),
    });
    assert.equal(badPhoneRes.status, 422);

    const addPhoneRes = await fetch(`${baseUrl}/api/v1/auth/mfa/channels`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        channel_type: 'phone',
        destination: '+919876543210',
        label: 'Work Mobile',
      }),
    });
    assert.equal(addPhoneRes.status, 201);
    const addPhoneBody = (await addPhoneRes.json()) as {
      data: { verification: { dev_preview_code?: string } };
    };
    const phoneCode = addPhoneBody.data.verification.dev_preview_code;
    assert.ok(phoneCode && /^\d{6}$/.test(phoneCode));

    const okPhoneVerify = await fetch(`${baseUrl}/api/v1/auth/mfa/channels/verify`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ channel_type: 'phone', code: phoneCode }),
    });
    assert.equal(okPhoneVerify.status, 200);

    // 6. Set preferred method to phone
    const prefRes = await fetch(`${baseUrl}/api/v1/auth/mfa/channels/preferred`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ preferred_method: 'phone' }),
    });
    assert.equal(prefRes.status, 200);

    // 7. While global MFA is still disabled, login succeeds without challenge
    const loginWhileOff = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'owner_settings', password: 'StrongPassword#2026' }),
    }).then((r) => r.json());
    assert.equal(loginWhileOff.data.mfa_required, false);

    // 8. Enable Multi-Factor Verification globally and sign in with Phone OTP challenge
    const enableMfaRes = await fetch(`${baseUrl}/api/v1/auth/mfa/policy`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(enableMfaRes.status, 200);

    const loginChallenge = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'owner_settings', password: 'StrongPassword#2026' }),
    }).then((r) => r.json());
    assert.equal(loginChallenge.data.mfa_required, true);
    assert.ok(
      loginChallenge.data.available_mfa_methods.some(
        (m: { method: string; is_preferred: boolean }) => m.method === 'phone' && m.is_preferred
      )
    );
    assert.ok(
      loginChallenge.data.available_mfa_methods.some((m: { method: string }) => m.method === 'email')
    );

    // Request login SMS code on pending MFA session
    const challengeSend = await fetch(`${baseUrl}/api/v1/auth/mfa/challenge/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginChallenge.data.session_token}`,
        'X-CSRF-Token': loginChallenge.data.csrf_token,
      },
      body: JSON.stringify({ method: 'phone' }),
    });
    assert.equal(challengeSend.status, 200);
    const challengeBody = (await challengeSend.json()) as {
      data: { dev_preview_code?: string };
    };
    assert.ok(challengeBody.data.dev_preview_code);

    // Complete MFA verification with Phone OTP
    const verifyLoginRes = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginChallenge.data.session_token}`,
        'X-CSRF-Token': loginChallenge.data.csrf_token,
      },
      body: JSON.stringify({ method: 'phone', code: challengeBody.data.dev_preview_code }),
    });
    assert.equal(verifyLoginRes.status, 200);
    const verifyLoginData = (await verifyLoginRes.json()) as {
      data: { mfa_verified: boolean; verified_method: string };
    };
    assert.equal(verifyLoginData.data.mfa_verified, true);
    assert.equal(verifyLoginData.data.verified_method, 'phone');
  } finally {
    server.close();
    db.close();
  }
});

test('Settings — production profile never leaks dev_preview_code in verification channel responses', async () => {
  const { server, baseUrl, db } = await startDisposableServer({
    APP_ENV: 'production',
    DEMO_PROFILE_ENABLED: 'false',
    APP_SECRET_KEY: 'prod-test-secret-key-at-least-32-chars-long!',
  });
  try {
    const owner = await installOwner(baseUrl);
    const addEmailRes = await fetch(`${baseUrl}/api/v1/auth/mfa/channels`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${owner.token}`,
        'X-CSRF-Token': owner.csrf,
      },
      body: JSON.stringify({
        channel_type: 'email',
        destination: 'prod-verify@tezizone.in',
      }),
    });
    assert.equal(addEmailRes.status, 201);
    const body = (await addEmailRes.json()) as {
      data: { verification: { dev_preview_code?: string; delivery_status: string } };
    };
    assert.equal(body.data.verification.dev_preview_code, undefined);
    assert.equal(body.data.verification.delivery_status, 'provider_required');
  } finally {
    server.close();
    db.close();
  }
});

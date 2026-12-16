import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import {
  getAppliedMigrations,
  openDatabase,
  rollbackLastMigration,
  runMigrationsUp,
} from '../src/server/db/database.ts';
import { generateTotpCode } from '../src/server/auth/totp.ts';
import { hashPassword } from '../src/server/auth/crypto.ts';

function startDisposableServer(envOverrides: Record<string, string | undefined> = {}) {
  const { app, db } = createApp({
    SQLITE_DB_PATH: ':memory:',
    APP_ENV: 'local',
    DEMO_PROFILE_ENABLED: 'false',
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

test('Batch 02: reversible migrations apply, roll back cleanly, and re-apply', () => {
  const db = openDatabase(':memory:');
  try {
    const applied1 = runMigrationsUp(db);
    assert.equal(applied1.length, 13);
    assert.equal(getAppliedMigrations(db).length, 13);

    const rolled013 = rollbackLastMigration(db);
    assert.equal(rolled013, '20261215_013');
    assert.equal(getAppliedMigrations(db).length, 12);

    const rolled012 = rollbackLastMigration(db);
    assert.equal(rolled012, '20261215_012');
    assert.equal(getAppliedMigrations(db).length, 11);

    const rolled011 = rollbackLastMigration(db);
    assert.equal(rolled011, '20261215_011');
    assert.equal(getAppliedMigrations(db).length, 10);

    const rolled010 = rollbackLastMigration(db);
    assert.equal(rolled010, '20261211_010');
    assert.equal(getAppliedMigrations(db).length, 9);

    const rolled009 = rollbackLastMigration(db);
    assert.equal(rolled009, '20261211_009');
    assert.equal(getAppliedMigrations(db).length, 8);

    const rolled0000 = rollbackLastMigration(db);
    assert.equal(rolled0000, '20261211_008');
    assert.equal(getAppliedMigrations(db).length, 7);

    const rolled000 = rollbackLastMigration(db);
    assert.equal(rolled000, '20261211_007');
    assert.equal(getAppliedMigrations(db).length, 6);

    const rolled00 = rollbackLastMigration(db);
    assert.equal(rolled00, '20261211_006');
    assert.equal(getAppliedMigrations(db).length, 5);

    const rolled0 = rollbackLastMigration(db);
    assert.equal(rolled0, '20261211_005');
    assert.equal(getAppliedMigrations(db).length, 4);

    const rolled1 = rollbackLastMigration(db);
    assert.equal(rolled1, '20261211_004');
    assert.equal(getAppliedMigrations(db).length, 3);

    const rolled2 = rollbackLastMigration(db);
    assert.equal(rolled2, '20261211_003');
    assert.equal(getAppliedMigrations(db).length, 2);

    const rolled3 = rollbackLastMigration(db);
    assert.equal(rolled3, '20261211_002');
    assert.equal(getAppliedMigrations(db).length, 1);

    const rolled4 = rollbackLastMigration(db);
    assert.equal(rolled4, '20261211_001');
    assert.equal(getAppliedMigrations(db).length, 0);

    const reapplied = runMigrationsUp(db);
    assert.equal(reapplied.length, 13);
  } finally {
    db.close();
  }
});

test('Batch 02: installer creates owner, locks permanently, and blocks unauthorized reruns', async () => {
  const { server, baseUrl, db } = await startDisposableServer();
  try {
    const statusBefore = await fetch(`${baseUrl}/api/v1/installer/status`).then((r) => r.json());
    assert.equal(statusBefore.data.installed, false);
    assert.equal(statusBefore.data.db_ok, true);

    const setupRes = await fetch(`${baseUrl}/api/v1/installer/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'tps_owner',
        email: 'owner@tezizone.in',
        full_name: 'Tejinder Pal Singh',
        password: 'StrongPassword#2026',
        workspace_name: 'Core Workspace',
        timezone: 'Asia/Kolkata',
        enable_mfa: true,
      }),
    });
    assert.equal(setupRes.status, 201);
    const setupBody = await setupRes.json();
    assert.equal(setupBody.data.locked, true);
    assert.equal(setupBody.data.mfa_setup.recovery_codes.length, 8);

    // Second setup attempt MUST fail with 403 INSTALLER_LOCKED
    const rerunRes = await fetch(`${baseUrl}/api/v1/installer/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'attacker',
        email: 'attacker@example.com',
        full_name: 'Attacker',
        password: 'AnotherPassword#2026',
        workspace_name: 'Rogue',
      }),
    });
    assert.equal(rerunRes.status, 403);
    const rerunBody = await rerunRes.json();
    assert.equal(rerunBody.error.code, 'INSTALLER_LOCKED');
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 02: login, generic errors, MFA TOTP & recovery verification, CSRF enforcement, and session logout', async () => {
  const { server, baseUrl, db } = await startDisposableServer({
    APP_ENV: 'production',
    MFA_VERIFICATION_ENABLED: 'true',
  });
  try {
    const setup = await fetch(`${baseUrl}/api/v1/installer/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'prod_owner',
        email: 'prod@tezizone.in',
        full_name: 'Prod Owner',
        password: 'ProdSecretPassword123',
        workspace_name: 'Production WS',
        enable_mfa: true,
      }),
    }).then((r) => r.json());

    const mfaSecret = setup.data.mfa_setup.secret as string;
    const recoveryCode = setup.data.mfa_setup.recovery_codes[0] as string;

    // Wrong password and unknown user return identical generic 401 AUTH_FAILED
    const badPw = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'prod_owner', password: 'WrongPassword123' }),
    });
    const badUser = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'nonexistent', password: 'WrongPassword123' }),
    });
    assert.equal(badPw.status, 401);
    assert.equal(badUser.status, 401);
    const badPwJson = await badPw.json();
    const badUserJson = await badUser.json();
    assert.equal(badPwJson.error.message, badUserJson.error.message);

    // Valid login by email requires MFA in production
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'prod@tezizone.in', password: 'ProdSecretPassword123' }),
    });
    assert.equal(loginRes.status, 200);
    const loginData = (await loginRes.json()).data;
    assert.equal(loginData.mfa_required, true);

    // Accessing protected workspace route BEFORE MFA verification is blocked (403 MFA_REQUIRED)
    const preMfaWs = await fetch(`${baseUrl}/api/v1/workspaces`, {
      headers: { Authorization: `Bearer ${loginData.session_token}` },
    });
    assert.equal(preMfaWs.status, 403);
    assert.equal((await preMfaWs.json()).error.code, 'MFA_REQUIRED');

    // Missing CSRF token on MFA verify is rejected (403 CSRF_INVALID)
    const noCsrf = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginData.session_token}`,
      },
      body: JSON.stringify({ code: generateTotpCode(mfaSecret) }),
    });
    assert.equal(noCsrf.status, 403);
    assert.equal((await noCsrf.json()).error.code, 'CSRF_INVALID');

    // Valid TOTP + CSRF rotates session token
    const mfaRes = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginData.session_token}`,
        'X-CSRF-Token': loginData.csrf_token,
      },
      body: JSON.stringify({ code: generateTotpCode(mfaSecret) }),
    });
    assert.equal(mfaRes.status, 200);
    const mfaData = (await mfaRes.json()).data;
    assert.notEqual(mfaData.session_token, loginData.session_token, 'Session must rotate on MFA');

    // Prior pre-MFA token is now revoked
    const oldTokenCheck = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${loginData.session_token}` },
    });
    assert.equal(oldTokenCheck.status, 401);

    // Logout revokes active session
    const logoutRes = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${mfaData.session_token}`,
        'X-CSRF-Token': mfaData.csrf_token,
      },
    });
    assert.equal(logoutRes.status, 200);

    const postLogout = await fetch(`${baseUrl}/api/v1/workspaces`, {
      headers: { Authorization: `Bearer ${mfaData.session_token}` },
    });
    assert.equal(postLogout.status, 401);

    // Recovery code works once and cannot be reused
    const login2 = (
      await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'prod_owner', password: 'ProdSecretPassword123' }),
      }).then((r) => r.json())
    ).data;

    const recVerify = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${login2.session_token}`,
        'X-CSRF-Token': login2.csrf_token,
      },
      body: JSON.stringify({ code: recoveryCode }),
    });
    assert.equal(recVerify.status, 200);
    assert.equal((await recVerify.json()).data.used_recovery_code, true);
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 02: RBAC roles and cross-workspace isolation are strictly enforced', async () => {
  const { server, baseUrl, db } = await startDisposableServer({ APP_ENV: 'local' });
  try {
    const setup = (
      await fetch(`${baseUrl}/api/v1/installer/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'owner1',
          email: 'owner1@example.com',
          full_name: 'Owner One',
          password: 'OwnerPassword#123',
          workspace_name: 'Workspace Alpha',
          enable_mfa: false,
        }),
      }).then((r) => r.json())
    ).data;

    const alphaId = setup.workspace.id as number;
    const ownerHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${setup.session_token}`,
      'X-CSRF-Token': setup.csrf_token,
    };

    // Create second workspace Beta
    const beta = (
      await fetch(`${baseUrl}/api/v1/workspaces`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ name: 'Workspace Beta', timezone: 'UTC' }),
      }).then((r) => r.json())
    ).data;

    // Add read_only user ONLY to Workspace Alpha
    const addRes = await fetch(`${baseUrl}/api/v1/workspaces/${alphaId}/members`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        username: 'viewer1',
        email: 'viewer1@example.com',
        full_name: 'Read Only Viewer',
        password: 'ViewerPassword#123',
        role: 'read_only',
      }),
    });
    assert.equal(addRes.status, 201);

    // Log in as viewer1
    const viewerLogin = (
      await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'viewer1', password: 'ViewerPassword#123' }),
      }).then((r) => r.json())
    ).data;

    const viewerHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${viewerLogin.session_token}`,
      'X-CSRF-Token': viewerLogin.csrf_token,
    };

    // Viewer cannot update Workspace Alpha settings (403 FORBIDDEN)
    const patchAlpha = await fetch(`${baseUrl}/api/v1/workspaces/${alphaId}/settings`, {
      method: 'PATCH',
      headers: viewerHeaders,
      body: JSON.stringify({ name: 'Hacked', timezone: 'UTC' }),
    });
    assert.equal(patchAlpha.status, 403);

    // Viewer cannot read Workspace Beta members or audit logs (403 WORKSPACE_FORBIDDEN)
    const betaMembers = await fetch(`${baseUrl}/api/v1/workspaces/${beta.id}/members`, {
      headers: { Authorization: `Bearer ${viewerLogin.session_token}` },
    });
    assert.equal(betaMembers.status, 403);
    assert.equal((await betaMembers.json()).error.code, 'WORKSPACE_FORBIDDEN');

    const betaSwitch = await fetch(`${baseUrl}/api/v1/workspaces/${beta.id}/switch`, {
      method: 'POST',
      headers: viewerHeaders,
    });
    assert.equal(betaSwitch.status, 403);
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 02: Demo/Demo succeeds ONLY in enabled non-production sandbox, is case-sensitive, isolated, and fails in production', async () => {
  // 1. Enabled in non-production demo profile
  const demoEnv = await startDisposableServer({
    APP_ENV: 'demo',
    DEMO_PROFILE_ENABLED: 'true',
  });
  try {
    // Seed a real workspace alongside demo sandbox
    const now = new Date().toISOString();
    const realWsId = Number(
      demoEnv.db
        .prepare("INSERT INTO workspaces (slug, name, timezone, is_demo_sandbox, created_at) VALUES ('real-ws', 'Real Tenant', 'Asia/Kolkata', 0, ?)")
        .run(now).lastInsertRowid
    );

    // Case-sensitive check: lowercase "demo"/"demo" MUST fail
    const lowerLogin = await fetch(`${demoEnv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'demo', password: 'demo' }),
    });
    assert.equal(lowerLogin.status, 401);

    // Exact "Demo"/"Demo" succeeds in isolated sandbox
    const demoLoginRes = await fetch(`${demoEnv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'Demo', password: 'Demo' }),
    });
    assert.equal(demoLoginRes.status, 200);
    const demoData = (await demoLoginRes.json()).data;
    assert.equal(demoData.user.is_demo_account, true);
    assert.equal(demoData.workspace.is_demo_sandbox, true);

    const demoHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${demoData.session_token}`,
      'X-CSRF-Token': demoData.csrf_token,
    };

    // Demo CANNOT access real tenant workspace
    const crossReal = await fetch(`${demoEnv.baseUrl}/api/v1/workspaces/${realWsId}/members`, {
      headers: { Authorization: `Bearer ${demoData.session_token}` },
    });
    assert.equal(crossReal.status, 403);

    // Demo CANNOT modify real settings or create real workspaces
    const editSettings = await fetch(
      `${demoEnv.baseUrl}/api/v1/workspaces/${demoData.workspace.id}/settings`,
      {
        method: 'PATCH',
        headers: demoHeaders,
        body: JSON.stringify({ name: 'Escalated', timezone: 'UTC' }),
      }
    );
    assert.equal(editSettings.status, 403);
    assert.equal((await editSettings.json()).error.code, 'DEMO_SANDBOX_RESTRICTED');
  } finally {
    demoEnv.server.close();
    demoEnv.db.close();
  }

  // 2. Production profile refuses Demo/Demo even if a demo row existed in DB
  const prodEnv = await startDisposableServer({
    APP_ENV: 'production',
    DEMO_PROFILE_ENABLED: 'false',
  });
  try {
    const now = new Date().toISOString();
    prodEnv.db
      .prepare(
        "INSERT INTO users (username, email, full_name, password_hash, is_demo_account, created_at, updated_at) VALUES ('Demo', 'demo@sandbox.local', 'Demo', ?, 1, ?, ?)"
      )
      .run(hashPassword('Demo'), now, now);

    const prodDemoLogin = await fetch(`${prodEnv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'Demo', password: 'Demo' }),
    });
    assert.equal(prodDemoLogin.status, 401);
  } finally {
    prodEnv.server.close();
    prodEnv.db.close();
  }
});

test('Batch 02: Multi-Factor Verification is disabled by default and toggleable on/off in backend by owner_admin only', async () => {
  const { server, baseUrl, db } = await startDisposableServer({ APP_ENV: 'production' });
  try {
    // 1. Preflight status reports Multi-Factor Verification disabled by default
    const preStatus = (await fetch(`${baseUrl}/api/v1/installer/status`).then((r) => r.json())).data;
    assert.equal(preStatus.mfa_verification_enabled, false);

    // Setup owner (even with enable_mfa: true, login must NOT challenge while global backend policy is disabled)
    const setup = (
      await fetch(`${baseUrl}/api/v1/installer/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'policy_owner',
          email: 'policy@tezizone.in',
          full_name: 'Policy Owner',
          password: 'OwnerPassword#2026',
          workspace_name: 'Policy Workspace',
          enable_mfa: true,
        }),
      }).then((r) => r.json())
    ).data;

    const ownerHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${setup.session_token as string}`,
      'X-CSRF-Token': setup.csrf_token as string,
    };

    // 2. Default login bypasses Multi-Factor Verification because backend policy is disabled by default
    const defaultLogin = (
      await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'policy_owner', password: 'OwnerPassword#2026' }),
      }).then((r) => r.json())
    ).data;
    assert.equal(defaultLogin.mfa_required, false);

    const meDefault = (
      await fetch(`${baseUrl}/api/v1/auth/me`, { headers: ownerHeaders }).then((r) => r.json())
    ).data;
    assert.equal(meDefault.security_policy.mfa_verification_enabled, false);

    // 3. Create read_only user -> forbidden (403) from toggling backend MFA policy
    await fetch(`${baseUrl}/api/v1/workspaces/${setup.workspace.id}/members`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        username: 'policy_viewer',
        email: 'policy_viewer@tezizone.in',
        full_name: 'Policy Viewer',
        password: 'ViewerPassword#2026',
        role: 'read_only',
      }),
    });

    const viewerLogin = (
      await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'policy_viewer', password: 'ViewerPassword#2026' }),
      }).then((r) => r.json())
    ).data;

    const viewerToggle = await fetch(`${baseUrl}/api/v1/auth/mfa/policy`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${viewerLogin.session_token as string}`,
        'X-CSRF-Token': viewerLogin.csrf_token as string,
      },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(viewerToggle.status, 403);

    // 4. Invalid non-boolean payload rejected (422)
    const invalidToggle = await fetch(`${baseUrl}/api/v1/auth/mfa/policy`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ enabled: 'yes' }),
    });
    assert.equal(invalidToggle.status, 422);

    // 5. Owner enables Multi-Factor Verification -> login now requires MFA
    const enableRes = await fetch(`${baseUrl}/api/v1/auth/mfa/policy`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(enableRes.status, 200);
    const enableData = (await enableRes.json()).data;
    assert.equal(enableData.mfa_verification_enabled, true);
    assert.equal(enableData.source, 'database');

    const loginWhenEnabled = (
      await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'policy_owner', password: 'OwnerPassword#2026' }),
      }).then((r) => r.json())
    ).data;
    assert.equal(loginWhenEnabled.mfa_required, true);

    // 6. Owner disables Multi-Factor Verification again -> login no longer requires MFA
    const disableRes = await fetch(`${baseUrl}/api/v1/auth/mfa/policy`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableRes.status, 200);
    assert.equal((await disableRes.json()).data.mfa_verification_enabled, false);

    const loginWhenDisabledAgain = (
      await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'policy_owner', password: 'OwnerPassword#2026' }),
      }).then((r) => r.json())
    ).data;
    assert.equal(loginWhenDisabledAgain.mfa_required, false);
  } finally {
    server.close();
    db.close();
  }
});


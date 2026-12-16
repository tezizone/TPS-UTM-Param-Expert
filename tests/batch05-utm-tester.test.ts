import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import {
  evaluatePreviewPermission,
  runOfflineSimulation,
} from '../src/shared/utmTester.ts';

function startBatch05Server() {
  const { app, db } = createApp(
    {
      SQLITE_DB_PATH: ':memory:',
      APP_ENV: 'local',
      DEMO_PROFILE_ENABLED: 'false',
    },
    undefined,
    {
      lookupIps: async () => [{ address: '93.184.216.34', family: 4 }],
    }
  );
  const server = http.createServer(app);
  return new Promise<{ server: http.Server; baseUrl: string; db: typeof db }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, db });
    });
  });
}

async function setupOwnerWithProject(baseUrl: string) {
  const setup = (
    await fetch(`${baseUrl}/api/v1/installer/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'owner_b5',
        email: 'owner_b5@tezizone.in',
        full_name: 'Owner Batch 5',
        password: 'StrongPassword#2026',
        workspace_name: 'Batch5 Workspace A',
        timezone: 'Asia/Kolkata',
        enable_mfa: false,
      }),
    }).then((r) => r.json())
  ).data;

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${setup.session_token as string}`,
    'X-CSRF-Token': setup.csrf_token as string,
  };

  const project = (
    await fetch(`${baseUrl}/api/v1/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Admissions Funnel',
        primary_landing_url: 'https://landing.tezizone.in/apply',
        timezone: 'Asia/Kolkata',
        consent_required: true,
      }),
    }).then((r) => r.json())
  ).data;

  await fetch(`${baseUrl}/api/v1/projects/${project.id}/iframes`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      dom_element_id: 'lead-form-frame',
      original_src: 'https://forms.tezizone.in/embed/apply?form_id=99#step1',
      approved_origins: ['https://forms.tezizone.in'],
      enabled: true,
    }),
  });

  return {
    headers,
    workspaceId: setup.workspace.id as number,
    project,
  };
}

test('Batch 05: offline simulation runs without network access, produces 5-stage evidence, diff & preview guards', () => {
  const sim = runOfflineSimulation({
    landingUrl:
      'https://landing.tezizone.in/apply?utm_source=google&utm_medium=cpc&utm_campaign=fall_2026&gclid=CLICK_88&secret_token=ignore_me&utm_term=',
    iframeDomId: 'lead-form-frame',
    originalIframeSrc: 'https://forms.tezizone.in/embed/apply?form_id=99&utm_source=stale#step1',
    selectedKeys: ['utm_source', 'utm_medium', 'utm_campaign', 'gclid'],
    approvedOrigins: ['https://forms.tezizone.in'],
    deviceProfileId: 'mobile_ios_safari',
  });

  assert.equal(sim.countedAsLiveAnalytics, false);
  assert.equal(sim.transform.status, 'transformed');
  assert.ok(sim.transform.outputUrl.includes('utm_source=google'));
  assert.ok(sim.transform.outputUrl.includes('gclid=CLICK_88'));
  assert.ok(!sim.transform.outputUrl.includes('secret_token'));
  assert.ok(sim.transform.outputUrl.endsWith('#step1'));

  // Detected params table
  const unapproved = sim.detectedParams.find((p) => p.key === 'secret_token');
  assert.equal(unapproved?.classification, 'unapproved_ignored');
  assert.equal(unapproved?.willTransfer, false);

  const blankParam = sim.detectedParams.find((p) => p.key === 'utm_term');
  assert.equal(blankParam?.willTransfer, false);

  // Comparison diff highlights added/replaced/preserved
  const replacedSource = sim.comparison.find((c) => c.key === 'utm_source');
  assert.equal(replacedSource?.change, 'replaced');
  assert.equal(replacedSource?.originalValue, 'stale');
  assert.equal(replacedSource?.expectedValue, 'google');

  const preservedFormId = sim.comparison.find((c) => c.key === 'form_id');
  assert.equal(preservedFormId?.change, 'preserved');

  // 5-stage evidence model: stage 1 Pass, stages 2-5 Not tested -> Partial overall
  assert.equal(sim.stages.length, 5);
  assert.equal(sim.stages[0].stage, 'expected_url');
  assert.equal(sim.stages[0].state, 'Pass');
  assert.equal(sim.stages[0].automated, false);
  for (let i = 1; i < 5; i++) {
    assert.equal(sim.stages[i].state, 'Not tested');
    assert.equal(sim.stages[i].automated, false);
  }
  assert.equal(sim.overallStatus, 'Partial');
  assert.ok(sim.devtoolsSteps.length >= 5);
  assert.ok(sim.browserRestrictions.length >= 3);

  // Blocked states: unapproved origin & signed URL
  const unapprovedOriginSim = runOfflineSimulation({
    landingUrl: 'https://landing.tezizone.in/apply?utm_source=google',
    iframeDomId: 'lead-form-frame',
    originalIframeSrc: 'https://evil.invalid/embed',
    approvedOrigins: ['https://forms.tezizone.in'],
  });
  assert.equal(unapprovedOriginSim.stages[0].state, 'Blocked');
  assert.equal(unapprovedOriginSim.overallStatus, 'Blocked');

  const signedSim = runOfflineSimulation({
    landingUrl: 'https://landing.tezizone.in/apply?utm_source=google',
    iframeDomId: 'lead-form-frame',
    originalIframeSrc: 'https://forms.tezizone.in/embed?X-Amz-Signature=abc123',
    approvedOrigins: ['https://forms.tezizone.in'],
  });
  assert.equal(signedSim.stages[0].state, 'Blocked');

  // Preview permission guard
  assert.equal(
    evaluatePreviewPermission('https://forms.tezizone.in/embed', ['https://forms.tezizone.in']).permitted,
    true
  );
  assert.equal(
    evaluatePreviewPermission('https://unapproved.example/embed', ['https://forms.tezizone.in']).permitted,
    false
  );
  assert.equal(
    evaluatePreviewPermission(
      'http://localhost:3000/demo-fixtures/child-form.html?utm_source=google',
      [],
      'http://localhost:3000'
    ).isLocalDemoFixture,
    true
  );
  assert.equal(
    evaluatePreviewPermission('javascript:alert(1)', ['https://forms.tezizone.in']).permitted,
    false
  );
});

test('Batch 05: save runs, searchable history, DB non-analytics check constraint, manual observations & JSON export', async () => {
  const { server, baseUrl, db } = await startBatch05Server();
  try {
    const { headers, workspaceId, project } = await setupOwnerWithProject(baseUrl);

    // 1. Offline simulate endpoint
    const simRes = await fetch(`${baseUrl}/api/v1/tests/simulate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        project_id: project.id,
        landing_url: 'https://landing.tezizone.in/apply?utm_source=meta&utm_medium=paid&utm_campaign=admissions',
        iframe_dom_id: 'lead-form-frame',
        original_iframe_src: 'https://forms.tezizone.in/embed/apply?form_id=99',
        selected_keys: ['utm_source', 'utm_medium', 'utm_campaign'],
      }),
    });
    assert.equal(simRes.status, 200);
    const simJson = await simRes.json();
    assert.equal(simJson.data.counted_as_live_analytics, false);
    assert.equal(simJson.data.preview_permission.permitted, true);

    // 2. Save test run preserving inputs and expected output
    const createRes = await fetch(`${baseUrl}/api/v1/tests/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        project_id: project.id,
        landing_url: 'https://landing.tezizone.in/apply?utm_source=meta&utm_medium=paid&utm_campaign=admissions_q4',
        iframe_dom_id: 'lead-form-frame',
        original_iframe_src: 'https://forms.tezizone.in/embed/apply?form_id=99',
        selected_keys: ['utm_source', 'utm_medium', 'utm_campaign'],
        device_profile_id: 'desktop_chrome',
        notes: 'QA check for Meta Q4 campaign',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()).data.run;
    assert.equal(created.is_live_analytics, false);
    assert.equal(created.overall_status, 'Partial');
    assert.ok(created.expected_iframe_src.includes('utm_campaign=admissions_q4'));
    assert.equal(created.notes, 'QA check for Meta Q4 campaign');

    // Verify DB enforces is_live_analytics = 0 CHECK constraint
    assert.throws(() => {
      db.prepare('UPDATE test_runs SET is_live_analytics = 1 WHERE id = ?').run(created.id);
    }, /CHECK constraint failed/i);

    // 3. Reject spoofed automated_worker source on manual observation endpoint
    const spoofRes = await fetch(`${baseUrl}/api/v1/tests/runs/${created.id}/observations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        stage: 'observed_iframe_src',
        state: 'Pass',
        source: 'automated_worker',
        observed_value: created.expected_iframe_src,
      }),
    });
    assert.equal(spoofRes.status, 422);
    const spoofJson = await spoofRes.json();
    assert.equal(spoofJson.error.code, 'INVALID_OBSERVATION_SOURCE');

    // 4. Record manual DevTools and manual user observations across stages 2–5 -> overall Pass
    const manualStages: Array<{
      stage: string;
      source: 'manual_devtools' | 'manual_user';
      value: string;
      notes: string;
    }> = [
      {
        stage: 'observed_iframe_src',
        source: 'manual_devtools',
        value: created.expected_iframe_src,
        notes: 'Verified via Elements panel',
      },
      {
        stage: 'iframe_network_request',
        source: 'manual_devtools',
        value: '200 GET ' + created.expected_iframe_src,
        notes: 'No redirect stripping in Network tab',
      },
      {
        stage: 'iframe_readiness',
        source: 'manual_devtools',
        value: 'form_ready_event',
        notes: 'Hidden UTM fields populated inside form',
      },
      {
        stage: 'final_lead_evidence',
        source: 'manual_user',
        value: 'CRM-LEAD-5012',
        notes: 'Verified matching UTM fields in CRM record',
      },
    ];

    let lastObsBody: { overall_status: string; stages: Array<{ automated: boolean; source: string }> } | null = null;
    for (const item of manualStages) {
      const obsRes = await fetch(`${baseUrl}/api/v1/tests/runs/${created.id}/observations`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          stage: item.stage,
          state: 'Pass',
          source: item.source,
          observed_value: item.value,
          notes: item.notes,
        }),
      });
      assert.equal(obsRes.status, 201);
      const obsJson = await obsRes.json();
      assert.equal(obsJson.data.observation.automated, false);
      assert.equal(obsJson.data.observation.source, item.source);
      lastObsBody = obsJson.data;
    }

    assert.equal(lastObsBody?.overall_status, 'Pass');
    assert.ok(lastObsBody?.stages.every((s) => s.automated === false));

    // 5. Searchable history filters
    const searchHit = await fetch(
      `${baseUrl}/api/v1/tests/runs?workspace_id=${workspaceId}&status=Pass&q=admissions_q4`,
      { headers }
    ).then((r) => r.json());
    assert.equal(searchHit.data.runs.length, 1);
    assert.equal(searchHit.data.runs[0].id, created.id);
    assert.equal(searchHit.data.runs[0].observation_count, 4);

    const searchMiss = await fetch(
      `${baseUrl}/api/v1/tests/runs?workspace_id=${workspaceId}&q=nonexistent_campaign_xyz`,
      { headers }
    ).then((r) => r.json());
    assert.equal(searchMiss.data.runs.length, 0);

    // 6. Single-run JSON evidence export
    const exportRes = await fetch(`${baseUrl}/api/v1/tests/runs/${created.id}/export.json`, {
      headers,
    });
    assert.equal(exportRes.status, 200);
    assert.ok(
      (exportRes.headers.get('content-disposition') || '').includes(
        `tps-utm-evidence-run-${created.id}.json`
      )
    );
    const exported = await exportRes.json();
    assert.equal(exported.schema_version, '1.0.0');
    assert.equal(exported.counted_as_live_analytics, false);
    assert.equal(exported.test_run.overall_status, 'Pass');
    assert.equal(exported.test_run.manual_observations.length, 4);
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 05: worker job interface reports unavailable honestly (503) and enforces tenant & RBAC isolation', async () => {
  const { server, baseUrl, db } = await startBatch05Server();
  try {
    const { headers: ownerHeaders, workspaceId: wsAId, project: projectA } =
      await setupOwnerWithProject(baseUrl);

    // Mark landing.tezizone.in as verified for projectA so Batch 06 verified-target check passes before hitting 503 WORKER_UNAVAILABLE
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO verified_domains (
        workspace_id, project_id, hostname, verification_method, verification_token,
        status, evidence_json, verified_at, created_at
      ) VALUES (?, ?, 'landing.tezizone.in', 'dns_txt', 'tok_b5', 'verified', '{}', ?, ?)`
    ).run(wsAId, projectA.id, nowIso, nowIso);

    // 1. Worker status reports unavailable without pretending a worker exists
    const wsStatus = await fetch(`${baseUrl}/api/v1/tests/worker/status`, {
      headers: ownerHeaders,
    }).then((r) => r.json());
    assert.equal(wsStatus.data.worker_available, false);
    assert.equal(wsStatus.data.scheduled_batch, 'Batch 06');

    // 2. Worker job request returns 503 WORKER_UNAVAILABLE and logs audit row
    const jobRes = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        project_id: projectA.id,
        target_url: 'https://landing.tezizone.in/apply?utm_source=google',
        iframe_dom_id: 'lead-form-frame',
      }),
    });
    assert.equal(jobRes.status, 503);
    const jobBody = await jobRes.json();
    assert.equal(jobBody.error.code, 'WORKER_UNAVAILABLE');
    assert.equal(jobBody.error.details.worker_available, false);

    const jobsList = await fetch(`${baseUrl}/api/v1/tests/worker/jobs?workspace_id=${wsAId}`, {
      headers: ownerHeaders,
    }).then((r) => r.json());
    assert.equal(jobsList.data.jobs.length, 1);
    assert.equal(jobsList.data.jobs[0].status, 'unavailable_no_worker');

    // Save a run in Workspace A
    const runA = (
      await fetch(`${baseUrl}/api/v1/tests/runs`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({
          project_id: projectA.id,
          landing_url: 'https://landing.tezizone.in/apply?utm_source=linkedin',
          iframe_dom_id: 'lead-form-frame',
          original_iframe_src: 'https://forms.tezizone.in/embed/apply',
        }),
      }).then((r) => r.json())
    ).data.run;

    // 3. Create read_only user in Workspace A -> cannot save runs, record observations, delete, or queue worker jobs
    const roCreate = await fetch(`${baseUrl}/api/v1/workspaces/${wsAId}/members`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        username: 'viewer_b5',
        email: 'viewer_b5@tezizone.in',
        full_name: 'Viewer B5',
        password: 'ViewerPassword#2026',
        role: 'read_only',
      }),
    });
    assert.equal(roCreate.status, 201);

    const roLogin = (
      await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'viewer_b5', password: 'ViewerPassword#2026' }),
      }).then((r) => r.json())
    ).data;

    const roHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${roLogin.session_token as string}`,
      'X-CSRF-Token': roLogin.csrf_token as string,
    };

    const roSaveAttempt = await fetch(`${baseUrl}/api/v1/tests/runs`, {
      method: 'POST',
      headers: roHeaders,
      body: JSON.stringify({
        project_id: projectA.id,
        landing_url: 'https://landing.tezizone.in/apply?utm_source=ro',
        iframe_dom_id: 'lead-form-frame',
        original_iframe_src: 'https://forms.tezizone.in/embed/apply',
      }),
    });
    assert.equal(roSaveAttempt.status, 403);

    const roObsAttempt = await fetch(`${baseUrl}/api/v1/tests/runs/${runA.id}/observations`, {
      method: 'POST',
      headers: roHeaders,
      body: JSON.stringify({
        stage: 'observed_iframe_src',
        state: 'Pass',
        source: 'manual_devtools',
      }),
    });
    assert.equal(roObsAttempt.status, 403);

    const roDeleteAttempt = await fetch(`${baseUrl}/api/v1/tests/runs/${runA.id}`, {
      method: 'DELETE',
      headers: roHeaders,
    });
    assert.equal(roDeleteAttempt.status, 403);

    // Read-only member CAN read & export within their own workspace
    const roRead = await fetch(`${baseUrl}/api/v1/tests/runs/${runA.id}`, { headers: roHeaders });
    assert.equal(roRead.status, 200);

    // 4. Create Workspace B + user belonging ONLY to Workspace B -> cross-tenant access MUST be blocked (403)
    const wsB = (
      await fetch(`${baseUrl}/api/v1/workspaces`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ name: 'Workspace B Isolated', timezone: 'Asia/Kolkata' }),
      }).then((r) => r.json())
    ).data;

    await fetch(`${baseUrl}/api/v1/workspaces/${wsB.id}/members`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        username: 'tenant_b_user',
        email: 'tenant_b@tezizone.in',
        full_name: 'Tenant B Dev',
        password: 'TenantBPassword#2026',
        role: 'developer_tester',
      }),
    });

    const tenantBLogin = (
      await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'tenant_b_user', password: 'TenantBPassword#2026' }),
      }).then((r) => r.json())
    ).data;

    const tenantBHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tenantBLogin.session_token as string}`,
      'X-CSRF-Token': tenantBLogin.csrf_token as string,
    };

    const crossList = await fetch(`${baseUrl}/api/v1/tests/runs?workspace_id=${wsAId}`, {
      headers: tenantBHeaders,
    });
    assert.equal(crossList.status, 403);

    const crossDetail = await fetch(`${baseUrl}/api/v1/tests/runs/${runA.id}`, {
      headers: tenantBHeaders,
    });
    assert.equal(crossDetail.status, 403);

    const crossExport = await fetch(`${baseUrl}/api/v1/tests/runs/${runA.id}/export.json`, {
      headers: tenantBHeaders,
    });
    assert.equal(crossExport.status, 403);

    const crossObs = await fetch(`${baseUrl}/api/v1/tests/runs/${runA.id}/observations`, {
      method: 'POST',
      headers: tenantBHeaders,
      body: JSON.stringify({
        stage: 'observed_iframe_src',
        state: 'Pass',
        source: 'manual_devtools',
      }),
    });
    assert.equal(crossObs.status, 403);
  } finally {
    server.close();
    db.close();
  }
});

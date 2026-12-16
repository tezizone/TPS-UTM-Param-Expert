import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { createApp } from '../server.ts';

function startBatch09Server() {
  const { app, db } = createApp({
    SQLITE_DB_PATH: ':memory:',
    APP_ENV: 'local',
    DEMO_PROFILE_ENABLED: 'true',
  });
  const server = http.createServer(app);
  return new Promise<{ server: http.Server; baseUrl: string; db: typeof db }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, db });
    });
  });
}

async function setupWorkspaceAndData(baseUrl: string) {
  const setupRes = await fetch(`${baseUrl}/api/v1/installer/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'b09_owner',
      email: 'b09@tezizone.in',
      full_name: 'Batch 09 Owner',
      password: 'StrongPassword#2026',
      workspace_name: 'Reports Workspace',
      timezone: 'Asia/Kolkata',
      enable_mfa: false,
    }),
  });
  assert.equal(setupRes.status, 201);

  const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: 'b09_owner',
      password: 'StrongPassword#2026',
    }),
  });
  assert.equal(loginRes.status, 200);
  const loginData = (await loginRes.json()).data;

  const ownerHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${loginData.session_token}`,
    'X-CSRF-Token': loginData.csrf_token,
  };

  // Create Project A (Asia/Kolkata)
  const projRes = await fetch(`${baseUrl}/api/v1/projects`, {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({
      name: 'Offer Funnel Site',
      primary_landing_url: 'https://offer.tezizone.in/lead',
      timezone: 'Asia/Kolkata',
      consent_required: false,
    }),
  });
  assert.equal(projRes.status, 201);
  const project = (await projRes.json()).data as {
    id: number;
    workspace_id: number;
    public_ingest_key: string;
  };

  // Create a Read-Only member in Workspace 1
  const addRoRes = await fetch(
    `${baseUrl}/api/v1/workspaces/${project.workspace_id}/members`,
    {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        username: 'b09_viewer',
        email: 'viewer09@tezizone.in',
        full_name: 'Read Only Viewer',
        password: 'ViewerPassword#2026',
        role: 'read_only',
      }),
    }
  );
  assert.equal(addRoRes.status, 201);

  const roLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: 'b09_viewer',
      password: 'ViewerPassword#2026',
    }),
  });
  assert.equal(roLogin.status, 200);
  const roData = (await roLogin.json()).data;
  const roHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${roData.session_token}`,
    'X-CSRF-Token': roData.csrf_token,
  };

  // Create a second isolated workspace + outsider member for cross-tenant checks
  const ws2Res = await fetch(`${baseUrl}/api/v1/workspaces`, {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({
      name: 'Isolated Client B',
      timezone: 'America/New_York',
    }),
  });
  assert.equal(ws2Res.status, 201);
  const ws2 = (await ws2Res.json()).data as { id: number };

  const addOutsiderRes = await fetch(`${baseUrl}/api/v1/workspaces/${ws2.id}/members`, {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({
      username: 'ws2_outsider',
      email: 'outsider@tezizone.in',
      full_name: 'Client B Analyst',
      password: 'OutsiderPassword#2026',
      role: 'analyst',
    }),
  });
  assert.equal(addOutsiderRes.status, 201);

  const outsiderLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: 'ws2_outsider',
      password: 'OutsiderPassword#2026',
    }),
  });
  assert.equal(outsiderLogin.status, 200);
  const outsiderData = (await outsiderLogin.json()).data;
  const outsiderHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${outsiderData.session_token}`,
    'X-CSRF-Token': outsiderData.csrf_token,
  };

  return { ownerHeaders, roHeaders, outsiderHeaders, project, workspaceId: project.workspace_id };
}

function readZipEntries(zipBuf: Buffer): Record<string, string> {
  const files: Record<string, string> = {};
  let offset = 0;
  while (offset + 30 <= zipBuf.length) {
    const sig = zipBuf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const compSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const name = zipBuf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    const compressed = zipBuf.subarray(dataStart, dataStart + compSize);
    files[name] = zlib.inflateRawSync(compressed).toString('utf8');
    offset = dataStart + compSize;
  }
  return files;
}

test('Batch 09: Reports reconcile with Analytics, isolate Live vs Test, project timezones, and neutralize formula injection across CSV/XLSX/PDF/JSON', async () => {
  const { server, baseUrl } = await startBatch09Server();
  try {
    const { ownerHeaders, roHeaders, project, workspaceId } = await setupWorkspaceAndData(baseUrl);
    const ingestHeaders = {
      'Content-Type': 'application/json',
      Origin: 'https://offer.tezizone.in',
      'X-TPS-Ingest-Key': project.public_ingest_key,
    };

    const nowIso = new Date().toISOString();

    // Ingest Live events including adversarial formula-injection UTM payloads
    const liveEvents = [
      {
        event_id: 'evt_live_view_1',
        event_type: 'page_view',
        traffic_mode: 'live',
        session_id: 'sess_live_01',
        page_url: 'https://offer.tezizone.in/lead?utm_source=google',
        utm_source: "=CMD|' /C calc'!A0",
        utm_medium: '+SUM(1,2)',
        utm_campaign: 'q4_launch',
        device_type: 'desktop',
        occurred_at: nowIso,
      },
      {
        event_id: 'evt_live_open_1',
        event_type: 'landing_open',
        traffic_mode: 'live',
        session_id: 'sess_live_01',
        page_url: 'https://offer.tezizone.in/lead?utm_source=google',
        utm_source: "=CMD|' /C calc'!A0",
        utm_medium: '+SUM(1,2)',
        utm_campaign: 'q4_launch',
        device_type: 'desktop',
        occurred_at: nowIso,
      },
      {
        event_id: 'evt_live_view_2',
        event_type: 'page_view',
        traffic_mode: 'live',
        session_id: 'sess_live_02',
        page_url: 'https://offer.tezizone.in/lead?utm_source=meta',
        utm_source: '@SUM(A1:A2)',
        utm_medium: '-2+3',
        utm_campaign: 'social_retarget',
        device_type: 'mobile',
        occurred_at: nowIso,
      },
    ];

    const liveRes = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: ingestHeaders,
      body: JSON.stringify({
        project_key: project.public_ingest_key,
        events: liveEvents.map((e) => ({ ...e, consent_state: 'granted' })),
      }),
    });
    assert.equal(liveRes.status, 202);

    // Ingest separate Test traffic so we can verify zero contamination
    const testRes = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: ingestHeaders,
      body: JSON.stringify({
        project_key: project.public_ingest_key,
        is_test: true,
        events: [
          {
            event_id: 'evt_test_only_1',
            event_type: 'page_view',
            is_test: true,
            consent_state: 'granted',
            session_id: 'sess_test_99',
            page_url: 'https://offer.tezizone.in/lead?utm_source=qa_bot',
            utm_source: 'qa_lab_only',
            utm_medium: 'test_harness',
            utm_campaign: 'qa_regression',
            occurred_at: nowIso,
          },
        ],
      }),
    });
    assert.equal(testRes.status, 202);

    // Compare Reports Preview with Analytics Overview (Live)
    const analyticsOverviewRes = await fetch(
      `${baseUrl}/api/v1/analytics/overview?workspace_id=${workspaceId}&project_id=${project.id}&traffic_mode=live&range=7d`,
      { headers: ownerHeaders }
    );
    assert.equal(analyticsOverviewRes.status, 200);
    const overviewData = (await analyticsOverviewRes.json()).data;

    const previewLiveRes = await fetch(`${baseUrl}/api/v1/reports/preview`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        workspace_id: workspaceId,
        project_id: project.id,
        report_type: 'utm_summary',
        traffic_mode: 'live',
        filters: { range: '7d' },
      }),
    });
    assert.equal(previewLiveRes.status, 200);
    const previewLive = (await previewLiveRes.json()).data;

    assert.equal(previewLive.dataset.trafficMode, 'live');
    assert.equal(previewLive.resolved_timezone, 'Asia/Kolkata');
    assert.equal(previewLive.dataset.summary.total_views, overviewData.views.total_views);
    assert.equal(previewLive.dataset.summary.landing_opens, overviewData.opens.landing_opens);
    // Test traffic must NOT appear in live report rows
    assert.ok(
      !previewLive.dataset.rows.some((r: { utm_source: string }) => r.utm_source === 'qa_lab_only')
    );

    // Timezone projection check (override to America/New_York)
    const previewNyRes = await fetch(`${baseUrl}/api/v1/reports/preview`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        workspace_id: workspaceId,
        project_id: project.id,
        report_type: 'events_detail',
        traffic_mode: 'test',
        timezone: 'America/New_York',
        filters: { range: '7d' },
      }),
    });
    assert.equal(previewNyRes.status, 200);
    const previewNy = (await previewNyRes.json()).data;
    assert.equal(previewNy.resolved_timezone, 'America/New_York');
    assert.equal(previewNy.total_rows, 1);
    assert.equal(previewNy.dataset.rows[0].utm_source, 'qa_lab_only');

    // Read-Only role cannot create definitions or exports (403)
    const roDefRes = await fetch(`${baseUrl}/api/v1/reports/definitions`, {
      method: 'POST',
      headers: roHeaders,
      body: JSON.stringify({
        name: 'Viewer Preset',
        report_type: 'utm_summary',
        default_format: 'csv',
      }),
    });
    assert.equal(roDefRes.status, 403);

    const roExportRes = await fetch(`${baseUrl}/api/v1/reports/exports`, {
      method: 'POST',
      headers: roHeaders,
      body: JSON.stringify({
        report_type: 'utm_summary',
        format: 'csv',
      }),
    });
    assert.equal(roExportRes.status, 403);

    // Owner creates a saved report preset
    const defRes = await fetch(`${baseUrl}/api/v1/reports/definitions`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        workspace_id: workspaceId,
        project_id: project.id,
        name: 'Weekly Live UTM Audit',
        report_type: 'utm_summary',
        traffic_mode: 'live',
        default_format: 'csv',
        filters: { range: '7d' },
      }),
    });
    assert.equal(defRes.status, 201);
    const createdDef = (await defRes.json()).data.definition as { id: number };

    // 1. Export & Download CSV from saved definition -> verify formula injection neutralization
    const csvJobRes = await fetch(`${baseUrl}/api/v1/reports/exports`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        report_definition_id: createdDef.id,
        format: 'csv',
      }),
    });
    assert.equal(csvJobRes.status, 201);
    const csvJob = (await csvJobRes.json()).data.export_job as {
      id: number;
      download_path: string;
      sha256: string;
    };

    const csvDownloadRes = await fetch(`${baseUrl}${csvJob.download_path}`, {
      headers: { Authorization: ownerHeaders.Authorization },
    });
    assert.equal(csvDownloadRes.status, 200);
    assert.equal(csvDownloadRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(csvDownloadRes.headers.get('content-disposition') || '', /attachment; filename=".*\.csv"/);
    const csvText = await csvDownloadRes.text();
    assert.ok(csvText.includes("'=cmd|' /c calc'!a0"), 'Leading = formula trigger must be prefixed with single quote');
    assert.ok(csvText.includes("'+sum(1,2)"), 'Leading + formula trigger must be neutralized');
    assert.ok(csvText.includes("'@sum(a1:a2)"), 'Leading @ formula trigger must be neutralized');
    assert.ok(csvText.includes("'-2+3"), 'Leading - formula trigger must be neutralized');
    for (const line of csvText.trim().split('\r\n').slice(1)) {
      for (const cell of line.split(',')) {
        assert.ok(!/^[=+\-@]/.test(cell), `Unescaped formula prefix found in CSV cell: ${cell}`);
      }
    }

    // Read-only member CAN download existing export
    const roDlRes = await fetch(`${baseUrl}${csvJob.download_path}`, {
      headers: { Authorization: roHeaders.Authorization },
    });
    assert.equal(roDlRes.status, 200);

    // 2. Export & Download XLSX -> verify valid PKZIP & formula-neutralized XML
    const xlsxJobRes = await fetch(`${baseUrl}/api/v1/reports/exports`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        workspace_id: workspaceId,
        project_id: project.id,
        report_type: 'utm_summary',
        traffic_mode: 'live',
        format: 'xlsx',
        filters: { range: '7d' },
      }),
    });
    assert.equal(xlsxJobRes.status, 201);
    const xlsxJob = (await xlsxJobRes.json()).data.export_job;

    const xlsxDownload = await fetch(`${baseUrl}${xlsxJob.download_path}`, {
      headers: { Authorization: ownerHeaders.Authorization },
    });
    assert.equal(xlsxDownload.status, 200);
    const xlsxBuf = Buffer.from(await xlsxDownload.arrayBuffer());
    assert.equal(xlsxBuf.subarray(0, 4).toString('hex'), '504b0304', 'Must start with PKZIP magic signature');
    const entries = readZipEntries(xlsxBuf);
    assert.ok(entries['xl/workbook.xml']);
    assert.ok(entries['xl/worksheets/sheet1.xml']);
    assert.ok(entries['xl/worksheets/sheet2.xml']);
    assert.ok(entries['xl/worksheets/sheet1.xml'].includes('&apos;=cmd|'), 'XLSX string cells must neutralize formulas');
    assert.ok(!entries['xl/worksheets/sheet1.xml'].includes('>='), 'XLSX string cells must never start directly with =');
    assert.ok(entries['xl/worksheets/sheet1.xml'].includes('t="n"><v>'), 'XLSX numeric metrics must use typed numeric cells');

    // 3. Export & Download JSON -> verify schema version & zero PII
    const jsonJobRes = await fetch(`${baseUrl}/api/v1/reports/exports`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        workspace_id: workspaceId,
        project_id: project.id,
        report_type: 'utm_summary',
        traffic_mode: 'live',
        format: 'json',
        filters: { range: '7d' },
      }),
    });
    assert.equal(jsonJobRes.status, 201);
    const jsonJob = (await jsonJobRes.json()).data.export_job;
    const jsonDownload = await fetch(`${baseUrl}${jsonJob.download_path}`, {
      headers: { Authorization: ownerHeaders.Authorization },
    });
    assert.equal(jsonDownload.status, 200);
    const jsonPayload = (await jsonDownload.json()) as {
      schema_version: string;
      scope: { traffic_mode: string };
      rows: Array<Record<string, unknown>>;
    };
    assert.equal(jsonPayload.schema_version, 'tps.report.v1');
    assert.equal(jsonPayload.scope.traffic_mode, 'live');
    assert.equal(jsonPayload.rows.length, 2);

    // 4. Multi-page Paginated PDF (>= 35 events to force Page 1 of 2 / Page 2 of 2)
    const manyEvents = Array.from({ length: 35 }, (_, i) => ({
      event_id: `evt_pdf_bulk_${i}`,
      event_type: 'page_view',
      consent_state: 'granted',
      session_id: `sess_bulk_${i}`,
      page_url: `https://offer.tezizone.in/lead?utm_source=bulk_${i}`,
      utm_source: `source_${i}`,
      utm_medium: 'cpc',
      utm_campaign: `camp_${i}`,
      occurred_at: nowIso,
    }));
    const bulkRes = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: ingestHeaders,
      body: JSON.stringify({
        project_key: project.public_ingest_key,
        events: manyEvents,
      }),
    });
    assert.equal(bulkRes.status, 202);

    const pdfJobRes = await fetch(`${baseUrl}/api/v1/reports/exports`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        workspace_id: workspaceId,
        project_id: project.id,
        report_type: 'events_detail',
        traffic_mode: 'live',
        format: 'pdf',
        filters: { range: '7d' },
      }),
    });
    assert.equal(pdfJobRes.status, 201);
    const pdfJob = (await pdfJobRes.json()).data.export_job;
    const pdfDownload = await fetch(`${baseUrl}${pdfJob.download_path}`, {
      headers: { Authorization: ownerHeaders.Authorization },
    });
    assert.equal(pdfDownload.status, 200);
    const pdfBuf = Buffer.from(await pdfDownload.arrayBuffer());
    const pdfText = pdfBuf.toString('latin1');
    assert.ok(pdfText.startsWith('%PDF-1.4'));
    assert.ok(pdfText.includes('Page 1 of 2'));
    assert.ok(pdfText.includes('Page 2 of 2'));
    assert.ok(pdfText.trimEnd().endsWith('%%EOF'));
  } finally {
    server.close();
  }
});

test('Batch 09: Enforces expiring export links (410 EXPORT_EXPIRED) and cross-tenant / demo sandbox isolation (403)', async () => {
  const { server, baseUrl, db } = await startBatch09Server();
  try {
    const { ownerHeaders, outsiderHeaders, project, workspaceId } =
      await setupWorkspaceAndData(baseUrl);

    // Create a short-lived export and force expires_at in DB to 1 second in the past
    const exportRes = await fetch(`${baseUrl}/api/v1/reports/exports`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        workspace_id: workspaceId,
        project_id: project.id,
        report_type: 'conversion_audit',
        traffic_mode: 'live',
        format: 'json',
        expires_in_seconds: 60,
        filters: { range: '7d' },
      }),
    });
    assert.equal(exportRes.status, 201);
    const job = (await exportRes.json()).data.export_job as {
      id: number;
      download_path: string;
    };

    // Cross-tenant outsider MUST receive 403 WORKSPACE_FORBIDDEN
    const outsiderRes = await fetch(`${baseUrl}${job.download_path}`, {
      headers: { Authorization: outsiderHeaders.Authorization },
    });
    assert.equal(outsiderRes.status, 403);
    assert.equal((await outsiderRes.json()).error.code, 'WORKSPACE_FORBIDDEN');

    // Demo sandbox account MUST receive 403 when attempting to access real workspace export
    const demoLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'Demo', password: 'Demo' }),
    });
    assert.equal(demoLogin.status, 200);
    const demoData = (await demoLogin.json()).data;
    const demoDownloadRes = await fetch(`${baseUrl}${job.download_path}`, {
      headers: { Authorization: `Bearer ${demoData.session_token}` },
    });
    assert.equal(demoDownloadRes.status, 403);
    assert.equal((await demoDownloadRes.json()).error.code, 'WORKSPACE_FORBIDDEN');

    // Expire the link and verify 410 EXPORT_EXPIRED
    db.prepare('UPDATE report_export_jobs SET expires_at = ? WHERE id = ?').run(
      new Date(Date.now() - 5000).toISOString(),
      job.id
    );

    const expiredRes = await fetch(`${baseUrl}${job.download_path}`, {
      headers: { Authorization: ownerHeaders.Authorization },
    });
    assert.equal(expiredRes.status, 410);
    assert.equal((await expiredRes.json()).error.code, 'EXPORT_EXPIRED');

    // Listing exports marks is_expired = true cleanly and omits binary blob
    const listRes = await fetch(`${baseUrl}/api/v1/reports/exports?workspace_id=${workspaceId}`, {
      headers: ownerHeaders,
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()).data as {
      items: Array<{ id: number; is_expired: boolean; content_blob?: unknown }>;
    };
    const listed = listBody.items.find((i) => i.id === job.id);
    assert.ok(listed);
    assert.equal(listed.is_expired, true);
    assert.equal(listed.content_blob, undefined);
  } finally {
    server.close();
  }
});

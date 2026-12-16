import esbuild from 'esbuild';
import crypto from 'node:crypto';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { SDK_VERSION } from '../../sdk/tps-utm-sdk.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface CompiledSdkArtifact {
  version: string;
  filename: string;
  code: string;
  rawBytes: number;
  gzipBytes: number;
  targetMaxGzipBytes: number;
  withinBudget: boolean;
  sriSha256: string;
  builtAt: string;
}

let cachedArtifact: CompiledSdkArtifact | null = null;

export function getCompiledSdkArtifact(): CompiledSdkArtifact {
  if (cachedArtifact) return cachedArtifact;

  const entryPoint = path.resolve(__dirname, '../../sdk/tps-utm-sdk.ts');
  const built = esbuild.buildSync({
    entryPoints: [entryPoint],
    bundle: true,
    minify: true,
    format: 'iife',
    target: ['es2019'],
    write: false,
    platform: 'browser',
    legalComments: 'none',
  });

  const code = built.outputFiles[0]?.text || '';
  const rawBuf = Buffer.from(code, 'utf8');
  const gzipBuf = zlib.gzipSync(rawBuf, { level: 9 });
  const hash = crypto.createHash('sha256').update(rawBuf).digest('base64');
  const targetMaxGzipBytes = 15 * 1024; // 15 KB strict Batch 04 budget

  cachedArtifact = {
    version: SDK_VERSION,
    filename: `tps-utm-sdk-v${SDK_VERSION}.min.js`,
    code,
    rawBytes: rawBuf.byteLength,
    gzipBytes: gzipBuf.byteLength,
    targetMaxGzipBytes,
    withinBudget: gzipBuf.byteLength <= targetMaxGzipBytes,
    sriSha256: `sha256-${hash}`,
    builtAt: new Date().toISOString(),
  };
  return cachedArtifact;
}

export function generateHtmlInstallSnippet(options: {
  sdkScriptUrl: string;
  collectorUrl?: string;
  sriSha256: string;
  projectKey: string;
  consentRequired: boolean;
  parameterRules: Record<string, unknown>;
  iframes: Array<{ id: string; originalSrc: string; approvedOrigins: string[] }>;
}): string {
  const sdkConfig = {
    projectKey: options.projectKey,
    consentRequired: options.consentRequired,
    consentGranted: !options.consentRequired,
    parameterRules: options.parameterRules,
    iframes:
      options.iframes.length > 0
        ? options.iframes
        : [
            {
              id: 'lead-capture-frame',
              originalSrc: 'https://forms.partner.example/embed',
              approvedOrigins: ['https://forms.partner.example'],
            },
          ],
    persistence: {
      enabled: true,
      firstTouchTtlDays: 30,
      lastTouchTtlDays: 30,
    },
    observer: {
      enabled: true,
      maxMutations: 50,
      timeoutMs: 15000,
    },
    telemetry: {
      enabled: true,
      collectorUrl: options.collectorUrl || '/api/v1/events/ingest',
      batchSize: 10,
    },
  };

  return `<!-- TPS-UTM-Param Expert SDK v${SDK_VERSION} (HTML) -->
<script src="${options.sdkScriptUrl}" integrity="${options.sriSha256}" crossorigin="anonymous" defer></script>
<script>
  window.addEventListener('DOMContentLoaded', function () {
    if (!window.TPSUtmSDK) return;
    window.TPSUtmSDK.init(${JSON.stringify(sdkConfig, null, 2)});
    // When your CMP grants consent, call: window.TPSUtmSDK.setConsent(true);
    // On consent revocation, call: window.TPSUtmSDK.setConsent(false);
    // On SPA route change, call: window.TPSUtmSDK.reinit();
  });
</script>`;
}

export function generatePhpInstallSnippet(options: {
  sdkScriptUrl: string;
  collectorUrl?: string;
  sriSha256: string;
  projectKey: string;
  consentRequired: boolean;
  iframes: Array<{ id: string; originalSrc: string; approvedOrigins: string[] }>;
}): string {
  const firstIframe = options.iframes[0] || {
    id: 'lead-capture-frame',
    originalSrc: 'https://forms.partner.example/embed',
    approvedOrigins: ['https://forms.partner.example'],
  };

  return `<?php
// TPS-UTM-Param Expert SDK v${SDK_VERSION} (PHP Blade / Plain PHP Partial)
$tpsSdkConfig = [
  'projectKey' => '${options.projectKey}',
  'consentRequired' => ${options.consentRequired ? 'true' : 'false'},
  'consentGranted' => ${options.consentRequired ? 'false' : 'true'},
  'iframes' => [
    [
      'id' => '${firstIframe.id}',
      'originalSrc' => '${firstIframe.originalSrc}',
      'approvedOrigins' => ${JSON.stringify(firstIframe.approvedOrigins)},
    ],
  ],
  'persistence' => ['enabled' => true, 'firstTouchTtlDays' => 30, 'lastTouchTtlDays' => 30],
  'telemetry' => ['enabled' => true, 'collectorUrl' => '${options.collectorUrl || '/api/v1/events/ingest'}', 'batchSize' => 10],
];
?>
<iframe id="<?= htmlspecialchars('${firstIframe.id}', ENT_QUOTES, 'UTF-8') ?>" data-src="<?= htmlspecialchars('${firstIframe.originalSrc}', ENT_QUOTES, 'UTF-8') ?>" loading="lazy"></iframe>
<script src="${options.sdkScriptUrl}" integrity="${options.sriSha256}" crossorigin="anonymous" defer></script>
<script>
  window.addEventListener('DOMContentLoaded', function () {
    if (window.TPSUtmSDK) {
      window.TPSUtmSDK.init(<?= json_encode($tpsSdkConfig, JSON_HEX_TAG | JSON_HEX_AMP) ?>);
    }
  });
</script>`;
}

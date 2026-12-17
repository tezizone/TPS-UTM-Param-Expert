import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { SafeRuntimeConfig } from '../config/env.ts';
import { getAppliedMigrations, MIGRATIONS } from '../db/database.ts';
import { MODULE_BOUNDARIES } from '../modules/registry.ts';
import { getCompiledSdkArtifact } from '../sdk/sdkBundle.ts';

export interface DependencyInventoryItem {
  name: string;
  version: string;
  scope: 'runtime' | 'dev';
}

export interface ReleaseReadinessGate {
  id: string;
  title: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface ReleaseReadinessReport {
  checked_at_utc: string;
  app_name: string;
  version: string;
  spec_revision: string;
  author: string;
  author_url: string;
  modules_active: number;
  modules_total: number;
  migrations_applied: number;
  migrations_total: number;
  sdk_gzip_bytes: number;
  sdk_within_budget: boolean;
  dist_built: boolean;
  release_classification:
    | 'ready_for_tested_node_runtime'
    | 'blocked';
  environment_scope: {
    verified_runtime: string;
    target_lamp_note: string;
    blocked_external_runtimes: string[];
  };
  dependencies: DependencyInventoryItem[];
  gates: ReleaseReadinessGate[];
}

export interface ReleaseManifest {
  schema_version: 'tps.release.v1';
  app_name: string;
  version: string;
  spec_revision: string;
  author: string;
  author_url: string;
  built_at_utc: string;
  archive_file: string;
  archive_byte_size: number;
  archive_sha256: string;
  secret_scan_passed: boolean;
  signature_alg: 'ed25519' | 'sha256_only';
  signature_value: string;
  included_roots: string[];
  file_count: number;
  file_checksums: Record<string, string>;
  dependencies: DependencyInventoryItem[];
  environment_scope: {
    verified_runtime: string;
    blocked_external_runtimes: string[];
  };
}

const RELEASE_ALLOWED_ROOTS = [
  'server.ts',
  'index.html',
  'package.json',
  'package-lock.json',
  'bun.lock',
  'tsconfig.json',
  'vite.config.ts',
  'metadata.json',
  '.env.example',
  '.dockerignore',
  'Dockerfile',
  'docker-compose.yml',
  'CHANGELOG.md',
  'src',
  'public',
  'fixtures',
  'scripts',
  'php',
  'worker',
  'docs',
  '.github',
  'dist',
] as const;

const FORBIDDEN_SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'Google API key literal', regex: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: 'OpenAI/Stripe secret key literal', regex: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9]{24,}\b/ },
  { label: 'GitHub PAT literal', regex: /\bghp_[A-Za-z0-9]{30,}\b/ },
  { label: 'Private key PEM block', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

export function buildDependencyInventory(rootDir: string): DependencyInventoryItem[] {
  const pkgPath = path.join(rootDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return [];
  const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const items: DependencyInventoryItem[] = [];
  for (const [name, version] of Object.entries(raw.dependencies || {})) {
    items.push({ name, version: String(version), scope: 'runtime' });
  }
  for (const [name, version] of Object.entries(raw.devDependencies || {})) {
    items.push({ name, version: String(version), scope: 'dev' });
  }
  return items.sort((a, b) => a.scope.localeCompare(b.scope) || a.name.localeCompare(b.name));
}

function collectFilesRecursive(baseDir: string, entryName: string, out: string[]): void {
  const full = path.join(baseDir, entryName);
  if (!fs.existsSync(full)) return;
  const stat = fs.statSync(full);
  if (stat.isFile()) {
    const base = path.basename(entryName);
    if (
      (base.startsWith('.env') && base !== '.env.example') ||
      base.endsWith('.sqlite') ||
      base.endsWith('.sqlite-shm') ||
      base.endsWith('.sqlite-wal') ||
      base.startsWith('127.0.0.1')
    ) {
      return;
    }
    out.push(entryName);
    return;
  }
  if (stat.isDirectory()) {
    if (['node_modules', '.git', 'release', 'data', '.aistudio'].includes(path.basename(entryName))) {
      return;
    }
    for (const child of fs.readdirSync(full).sort()) {
      collectFilesRecursive(baseDir, path.join(entryName, child), out);
    }
  }
}

export function scanPathsForLeakedSecrets(rootDir: string, relPaths: string[]): string[] {
  const findings: string[] = [];
  const textExts = new Set(['.ts', '.tsx', '.js', '.mjs', '.json', '.yml', '.yaml', '.md', '.php', '.html', '.css', '.example']);
  for (const rel of relPaths) {
    // Allow documentation/example files like .env.example (which uses MY_GEMINI_API_KEY)
    const ext = path.extname(rel).toLowerCase();
    const base = path.basename(rel);
    if (!textExts.has(ext) && base !== 'Dockerfile' && base !== '.env.example') continue;
    // Skip releasePackager.ts itself which contains pattern regex definitions
    if (rel.replace(/\\/g, '/') === 'src/server/operations/releasePackager.ts') continue;
    const content = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    for (const pat of FORBIDDEN_SECRET_PATTERNS) {
      if (pat.regex.test(content)) {
        findings.push(`${rel}: matched ${pat.label}`);
      }
    }
  }
  return findings;
}

export function evaluateReleaseReadiness(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  rootDir: string = process.cwd()
): ReleaseReadinessReport {
  const applied = getAppliedMigrations(db);
  const quickRow = db.prepare('PRAGMA quick_check').get() as unknown as Record<string, string>;
  const quickOk = Object.values(quickRow || {})[0] === 'ok';
  const activeModules = MODULE_BOUNDARIES.filter((m) => m.availability === 'active').length;
  const sdk = getCompiledSdkArtifact();
  const distBuilt = fs.existsSync(path.join(rootDir, 'dist', 'index.html'));

  const requiredFiles = [
    'Dockerfile',
    'docker-compose.yml',
    '.dockerignore',
    '.env.example',
    '.github/workflows/ci.yml',
    'docs/OPENAPI_V1.md',
    'docs/USER_ADMIN_GUIDE.md',
    'docs/RELEASE_REPORT.md',
    'CHANGELOG.md',
  ];
  const missingFiles = requiredFiles.filter((f) => !fs.existsSync(path.join(rootDir, f)));

  const gates: ReleaseReadinessGate[] = [
    {
      id: 'all_modules_active',
      title: 'All 13 Module Boundaries Active',
      status: activeModules === MODULE_BOUNDARIES.length ? 'pass' : 'fail',
      detail: `${activeModules} / ${MODULE_BOUNDARIES.length} architectural modules active under /api/v1.`,
    },
    {
      id: 'migrations_parity',
      title: 'Database Integrity & Reversible Migrations',
      status: quickOk && applied.length === MIGRATIONS.length ? 'pass' : 'fail',
      detail: `SQLite PRAGMA quick_check=${Object.values(quickRow || {})[0] || 'error'} · ${applied.length}/${MIGRATIONS.length} reversible migrations applied.`,
    },
    {
      id: 'sdk_size_budget',
      title: 'Tracking SDK Bundle Size Budget (<= 15 KB gzip)',
      status: sdk.gzipBytes <= 15360 ? 'pass' : 'fail',
      detail: `Compiled tps-utm.min.js v${sdk.version}: ${sdk.gzipBytes} bytes gzipped (${(sdk.gzipBytes / 1024).toFixed(2)} KB).`,
    },
    {
      id: 'security_defaults',
      title: 'Production Security Defaults',
      status: !config.allowUnsignedUpdates ? 'pass' : 'fail',
      detail: `Unsigned remote updates: ${config.allowUnsignedUpdates ? 'allowed' : 'blocked'} · Demo mode in production: hard-rejected.`,
    },
    {
      id: 'packaging_assets',
      title: 'Docker, CI/CD & Release Documentation Artifacts',
      status: missingFiles.length === 0 ? 'pass' : 'warn',
      detail:
        missingFiles.length === 0
          ? 'Dockerfile, docker-compose.yml, CI workflow, OpenAPI reference, Admin Guide, and Release Report present.'
          : `Missing packaging files: ${missingFiles.join(', ')}`,
    },
    {
      id: 'frontend_build',
      title: 'Production Frontend Bundle (dist/)',
      status: distBuilt ? 'pass' : 'warn',
      detail: distBuilt
        ? 'Compiled Vite production assets present in dist/.'
        : 'Run `npm run build` before container or tarball packaging.',
    },
  ];

  const hasFail = gates.some((g) => g.status === 'fail');

  return {
    checked_at_utc: new Date().toISOString(),
    app_name: config.appName,
    version: config.targetVersion,
    spec_revision: config.specRevision,
    author: config.author,
    author_url: config.authorUrl,
    modules_active: activeModules,
    modules_total: MODULE_BOUNDARIES.length,
    migrations_applied: applied.length,
    migrations_total: MIGRATIONS.length,
    sdk_gzip_bytes: sdk.gzipBytes,
    sdk_within_budget: sdk.gzipBytes <= 15360,
    dist_built: distBuilt,
    release_classification: hasFail ? 'blocked' : 'ready_for_tested_node_runtime',
    environment_scope: {
      verified_runtime: 'Node.js 22 + Express 4 + Vite 8 + React 19 + Node SQLite (13 migrations)',
      target_lamp_note:
        'PHP/Laravel + MySQL/InnoDB deployment guides & PHP UTM parity fixtures included for target LAMP hosts.',
      blocked_external_runtimes: [
        'PHP 8.3+ / Composer / MySQL 8.0 runtime (binaries absent in this preview container)',
        'Headless Chromium Playwright execution (runs on separate worker host; manual DevTools fallback active)',
        'Docker daemon image build test (Dockerfile & docker-compose.yml validated statically)',
      ],
    },
    dependencies: buildDependencyInventory(rootDir),
    gates,
  };
}

export function buildReleaseManifestAndTarball(
  rootDir: string,
  config: SafeRuntimeConfig,
  options: {
    writeArchive?: boolean;
    outputDir?: string;
    signingPrivateKeyPem?: string;
  } = {}
): {
  manifest: ReleaseManifest;
  archivePath: string | null;
  manifestPath: string | null;
  checksumsPath: string | null;
} {
  const includedFiles: string[] = [];
  for (const root of RELEASE_ALLOWED_ROOTS) {
    collectFilesRecursive(rootDir, root, includedFiles);
  }

  const secretFindings = scanPathsForLeakedSecrets(rootDir, includedFiles);
  if (secretFindings.length > 0) {
    throw new Error(`RELEASE_SECRET_LEAK_BLOCKED: ${secretFindings.join('; ')}`);
  }

  // Key checksums for manifest verification
  const keyFiles = [
    'server.ts',
    'package.json',
    '.env.example',
    'Dockerfile',
    'docker-compose.yml',
    'CHANGELOG.md',
    'src/shared/utmEngine.ts',
    'src/sdk/tps-utm-sdk.ts',
    'php/src/UtmTransferEngine.php',
  ];
  const fileChecksums: Record<string, string> = {};
  for (const f of keyFiles) {
    const abs = path.join(rootDir, f);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      fileChecksums[f] = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
    }
  }

  const outDir = options.outputDir || path.join(rootDir, 'release');
  const archiveName = `tps-utm-param-expert-v${config.targetVersion}.tar.gz`;
  let archivePath: string | null = null;
  let archiveByteSize = 0;
  let archiveSha256 = crypto
    .createHash('sha256')
    .update(JSON.stringify({ version: config.targetVersion, fileChecksums }))
    .digest('hex');

  if (options.writeArchive !== false) {
    fs.mkdirSync(outDir, { recursive: true });
    archivePath = path.join(outDir, archiveName);

    const existingRoots = RELEASE_ALLOWED_ROOTS.filter((r) => fs.existsSync(path.join(rootDir, r)));
    execFileSync(
      'tar',
      [
        '--exclude=node_modules',
        '--exclude=release',
        '--exclude=data',
        '--exclude=.git',
        '--exclude=*.sqlite*',
        '--exclude=127.0.0.1*',
        '--exclude=.env',
        '--exclude=.env.local',
        '-czf',
        archivePath,
        ...existingRoots,
      ],
      { cwd: rootDir }
    );

    const tarBuf = fs.readFileSync(archivePath);
    archiveByteSize = tarBuf.length;
    archiveSha256 = crypto.createHash('sha256').update(tarBuf).digest('hex');
  }

  const builtAtUtc = new Date().toISOString();
  const basePayload = {
    schema_version: 'tps.release.v1' as const,
    app_name: config.appName,
    version: config.targetVersion,
    spec_revision: config.specRevision,
    author: config.author,
    author_url: config.authorUrl,
    built_at_utc: builtAtUtc,
    archive_file: archiveName,
    archive_byte_size: archiveByteSize,
    archive_sha256: archiveSha256,
    secret_scan_passed: true,
    included_roots: RELEASE_ALLOWED_ROOTS.filter((r) => fs.existsSync(path.join(rootDir, r))),
    file_count: includedFiles.length,
    file_checksums: fileChecksums,
    dependencies: buildDependencyInventory(rootDir),
    environment_scope: {
      verified_runtime: 'Node.js 22 + Express 4 + Vite 8 + React 19 + Node SQLite',
      blocked_external_runtimes: [
        'PHP 8.3+ / MySQL 8.0 LAMP target execution',
        'Playwright Chromium worker binary execution',
        'Docker daemon image build execution',
      ],
    },
  };

  let signatureAlg: 'ed25519' | 'sha256_only' = 'sha256_only';
  let signatureValue = '';
  const privKey = (options.signingPrivateKeyPem || process.env.RELEASE_SIGNING_PRIVATE_KEY || '').trim();
  if (privKey) {
    signatureValue = crypto
      .sign(null, Buffer.from(JSON.stringify(basePayload), 'utf8'), privKey)
      .toString('base64');
    signatureAlg = 'ed25519';
  }

  const manifest: ReleaseManifest = {
    ...basePayload,
    signature_alg: signatureAlg,
    signature_value: signatureValue,
  };

  let manifestPath: string | null = null;
  let checksumsPath: string | null = null;
  if (options.writeArchive !== false) {
    manifestPath = path.join(outDir, 'release-manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    checksumsPath = path.join(outDir, 'SHA256SUMS.txt');
    const lines = [
      `${archiveSha256}  ${archiveName}`,
      ...Object.entries(fileChecksums).map(([f, h]) => `${h}  ${f}`),
    ];
    fs.writeFileSync(checksumsPath, `${lines.join('\n')}\n`, 'utf8');
  }

  return { manifest, archivePath, manifestPath, checksumsPath };
}

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateEnvironmentConfig } from '../src/server/config/env.ts';
import { buildReleaseManifestAndTarball } from '../src/server/operations/releasePackager.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const config = validateEnvironmentConfig(process.env);
const { manifest, archivePath, manifestPath, checksumsPath } = buildReleaseManifestAndTarball(
  rootDir,
  config,
  { writeArchive: true }
);

console.log(
  JSON.stringify(
    {
      status: 'packaged',
      version: manifest.version,
      archive_file: archivePath,
      archive_byte_size: manifest.archive_byte_size,
      archive_sha256: manifest.archive_sha256,
      manifest_file: manifestPath,
      checksums_file: checksumsPath,
      file_count: manifest.file_count,
      signature_alg: manifest.signature_alg,
      secret_scan_passed: manifest.secret_scan_passed,
    },
    null,
    2
  )
);

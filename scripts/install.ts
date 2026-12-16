import 'dotenv/config';
import { validateEnvironmentConfig } from '../src/server/config/env.ts';
import { openDatabase, runMigrationsUp } from '../src/server/db/database.ts';
import {
  encryptSecret,
  generateRecoveryCodes,
  getAppEncryptionKey,
  hashPassword,
} from '../src/server/auth/crypto.ts';
import { buildOtpAuthUri, generateBase32Secret } from '../src/server/auth/totp.ts';
import { recordAuditLog } from '../src/server/db/auditAndDemo.ts';

function main() {
  const [username, email, password, workspaceName = 'Primary Workspace', timezone = 'Asia/Kolkata'] =
    process.argv.slice(2);

  if (!username || !email || !password) {
    console.error(
      'Usage: npx tsx scripts/install.ts <username> <email> <password(10+ chars)> [workspaceName] [timezone]'
    );
    process.exit(1);
  }

  if (username.toLowerCase() === 'demo') {
    console.error('Error: Reserved username "Demo" cannot be used as the owner account.');
    process.exit(1);
  }
  if (password.length < 10) {
    console.error('Error: Owner password must be at least 10 characters.');
    process.exit(1);
  }

  const config = validateEnvironmentConfig(process.env);
  const db = openDatabase(config.dbPath);
  runMigrationsUp(db);

  const locked = db.prepare('SELECT id FROM installation_state WHERE id = 1').get();
  if (locked) {
    console.error('Error: Installation is already complete and locked.');
    process.exit(1);
  }

  const now = new Date().toISOString();
  const secret = generateBase32Secret();
  const recovery = generateRecoveryCodes(8);
  const encKey = getAppEncryptionKey(process.env.APP_SECRET_KEY);

  db.exec('BEGIN');
  try {
    const wsRes = db
      .prepare(
        `INSERT INTO workspaces (slug, name, timezone, is_demo_sandbox, created_at)
         VALUES (?, ?, ?, 0, ?)`
      )
      .run(
        workspaceName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') ||
          'primary-workspace',
        workspaceName,
        timezone,
        now
      );
    const wsId = Number(wsRes.lastInsertRowid);

    const userRes = db
      .prepare(
        `INSERT INTO users (
           username, email, full_name, password_hash,
           mfa_enabled, mfa_secret_enc, mfa_recovery_hashes,
           is_demo_account, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 1, ?, ?, 0, ?, ?)`
      )
      .run(
        username,
        email.toLowerCase(),
        username,
        hashPassword(password),
        encryptSecret(secret, encKey),
        JSON.stringify(recovery.hashes),
        now,
        now
      );
    const userId = Number(userRes.lastInsertRowid);

    db.prepare(
      `INSERT INTO workspace_memberships (workspace_id, user_id, role, created_at)
       VALUES (?, ?, 'owner_admin', ?)`
    ).run(wsId, userId, now);

    db.prepare(
      `INSERT INTO installation_state (id, installed_at, owner_user_id, default_workspace_id, default_timezone)
       VALUES (1, ?, ?, ?, ?)`
    ).run(now, userId, wsId, timezone);

    recordAuditLog(db, {
      workspaceId: wsId,
      actorUserId: userId,
      action: 'installer.completed_cli',
      targetType: 'installation',
      targetId: wsId,
      sanitizedMeta: { owner_username: username, timezone },
    });
    db.exec('COMMIT');

    console.log('TPS-UTM-Param Expert installation completed and locked.');
    console.log(`Owner: ${username} (${email}) | Workspace: ${workspaceName} (${timezone})`);
    console.log(`MFA TOTP URI: ${buildOtpAuthUri('TPS-UTM-Param Expert', email, secret)}`);
    console.log('One-time Recovery Codes (store securely offline):');
    console.log(recovery.plain.join('  '));
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Installation failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  } finally {
    db.close();
  }
}

main();

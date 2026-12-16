import 'dotenv/config';
import { validateEnvironmentConfig } from '../src/server/config/env.ts';
import { openDatabase, runMigrationsUp } from '../src/server/db/database.ts';
import { hashPassword } from '../src/server/auth/crypto.ts';
import { recordAuditLog } from '../src/server/db/auditAndDemo.ts';

function main() {
  const [username, newPassword] = process.argv.slice(2);
  if (!username || !newPassword) {
    console.error('Usage: npx tsx scripts/reset-password.ts <username> <newPassword(10+ chars)>');
    process.exit(1);
  }
  if (newPassword.length < 10) {
    console.error('Error: New password must be at least 10 characters.');
    process.exit(1);
  }

  const config = validateEnvironmentConfig(process.env);
  const db = openDatabase(config.dbPath);
  runMigrationsUp(db);

  try {
    const user = db
      .prepare('SELECT id, is_demo_account FROM users WHERE username = ?')
      .get(username) as { id: number; is_demo_account: number } | undefined;

    if (!user || user.is_demo_account === 1) {
      console.error('Error: Eligible user not found.');
      process.exit(1);
    }

    const now = new Date().toISOString();
    db.exec('BEGIN');
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      hashPassword(newPassword),
      now,
      user.id
    );
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(
      now,
      user.id
    );
    recordAuditLog(db, {
      workspaceId: null,
      actorUserId: user.id,
      action: 'auth.password.reset_cli',
      targetType: 'user',
      targetId: user.id,
    });
    db.exec('COMMIT');

    console.log(`Password updated for "${username}" and all active sessions revoked.`);
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Password reset failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  } finally {
    db.close();
  }
}

main();

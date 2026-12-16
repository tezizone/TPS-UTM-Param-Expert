import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import type { DatabaseSync } from 'node:sqlite';
import {
  decryptSecret,
  encryptSecret,
  getAppEncryptionKey,
} from '../auth/crypto.ts';

export type SmtpEncryption = 'tls' | 'starttls' | 'none';

export interface SmtpProviderPreset {
  id: string;
  label: string;
  defaultHost: string;
  defaultPort: number;
  defaultEncryption: SmtpEncryption;
  usernameHint: string;
  setupNote: string;
}

export const SMTP_PROVIDER_PRESETS: readonly SmtpProviderPreset[] = [
  {
    id: 'gmail',
    label: 'Google / Gmail Workspace',
    defaultHost: 'smtp.gmail.com',
    defaultPort: 587,
    defaultEncryption: 'starttls',
    usernameHint: 'you@gmail.com or you@yourdomain.com',
    setupNote:
      'Use a 16-character Google App Password (requires 2-Step Verification on the Google account).',
  },
  {
    id: 'yahoo',
    label: 'Yahoo Mail',
    defaultHost: 'smtp.mail.yahoo.com',
    defaultPort: 465,
    defaultEncryption: 'tls',
    usernameHint: 'you@yahoo.com',
    setupNote:
      'Generate a Yahoo App Password under Account Security -> External Connections.',
  },
  {
    id: 'outlook_365',
    label: 'Microsoft 365 / Outlook',
    defaultHost: 'smtp.office365.com',
    defaultPort: 587,
    defaultEncryption: 'starttls',
    usernameHint: 'you@company.com',
    setupNote: 'Ensure Authenticated SMTP is enabled for the mailbox in Microsoft 365 Admin.',
  },
  {
    id: 'amazon_ses',
    label: 'Amazon SES',
    defaultHost: 'email-smtp.ap-south-1.amazonaws.com',
    defaultPort: 587,
    defaultEncryption: 'starttls',
    usernameHint: 'AKIA... SMTP IAM Username',
    setupNote:
      'Match the regional SES SMTP endpoint (e.g., ap-south-1, us-east-1, eu-west-1) and verified sender identity.',
  },
  {
    id: 'sendgrid',
    label: 'SendGrid',
    defaultHost: 'smtp.sendgrid.net',
    defaultPort: 587,
    defaultEncryption: 'starttls',
    usernameHint: 'apikey',
    setupNote: 'Set Username to literal "apikey" and Password to your SendGrid API Key.',
  },
  {
    id: 'mailgun',
    label: 'Mailgun',
    defaultHost: 'smtp.mailgun.org',
    defaultPort: 587,
    defaultEncryption: 'starttls',
    usernameHint: 'postmaster@mg.yourdomain.com',
    setupNote: 'Use smtp.eu.mailgun.org for EU-region Mailgun domains.',
  },
  {
    id: 'postmark',
    label: 'Postmark',
    defaultHost: 'smtp.postmarkapp.com',
    defaultPort: 587,
    defaultEncryption: 'starttls',
    usernameHint: 'Postmark Server API Token',
    setupNote: 'Enter your Postmark Server API Token as both Username and Password.',
  },
  {
    id: 'brevo',
    label: 'Brevo (Sendinblue)',
    defaultHost: 'smtp-relay.brevo.com',
    defaultPort: 587,
    defaultEncryption: 'starttls',
    usernameHint: 'Brevo SMTP login email',
    setupNote: 'Use a Brevo SMTP Key from SMTP & API settings as the password.',
  },
  {
    id: 'zoho_mail',
    label: 'Zoho Mail',
    defaultHost: 'smtp.zoho.in',
    defaultPort: 587,
    defaultEncryption: 'starttls',
    usernameHint: 'you@yourdomain.com',
    setupNote:
      'Use smtp.zoho.com (US), smtp.zoho.eu (EU), or smtp.zoho.in (India) with an App-Specific Password.',
  },
  {
    id: 'custom_smtp',
    label: 'Custom SMTP Server',
    defaultHost: '',
    defaultPort: 587,
    defaultEncryption: 'starttls',
    usernameHint: 'SMTP username',
    setupNote: 'Configure any standards-compliant external SMTP relay over TLS or STARTTLS.',
  },
];

export interface SmtpProviderRecord {
  id: number;
  workspace_id: number;
  name: string;
  provider_preset: string;
  host: string;
  port: number;
  encryption: SmtpEncryption;
  auth_required: number;
  username: string;
  password_enc: string | null;
  password_hint: string;
  from_email: string;
  from_name: string;
  reply_to: string;
  is_default: number;
  enabled: number;
  last_test_status: string;
  last_test_message: string;
  last_tested_at: string | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

export function getSmtpEncryptionKey(): Buffer {
  return getAppEncryptionKey(process.env.APP_SECRET_KEY || process.env.APP_KEY);
}

export function sanitizeHeaderValue(val: string, maxLen = 160): string {
  return val.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

function isPrivateOrBlockedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;

  // IPv4-mapped IPv6
  const v4Mapped = clean.startsWith('::ffff:') ? clean.slice(7) : clean;
  if (net.isIPv4(v4Mapped)) {
    const parts = v4Mapped.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true;
    return false;
  }

  if (net.isIPv6(clean)) {
    if (clean === '::1' || clean === '::') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80')) return true;
    return false;
  }

  return true;
}

export function validateSmtpHostSyntax(hostRaw: string): { ok: boolean; host: string; error?: string } {
  const host = hostRaw.trim().toLowerCase();
  if (!host || host.length > 253) {
    return { ok: false, host: '', error: 'Valid SMTP host is required.' };
  }
  if (/[\s/\\:@?#]/.test(host)) {
    return { ok: false, host: '', error: 'SMTP host must be a bare hostname without scheme, path, or spaces.' };
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    return {
      ok: false,
      host: '',
      error: 'Localhost, internal, and link-local SMTP hosts are blocked for security.',
    };
  }
  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      return {
        ok: false,
        host: '',
        error: 'Private, loopback, and metadata IP addresses are not permitted as SMTP hosts.',
      };
    }
    return { ok: true, host };
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) {
    return { ok: false, host: '', error: 'SMTP host must be a valid fully qualified domain name.' };
  }
  return { ok: true, host };
}

export function serializeSmtpProvider(row: SmtpProviderRecord) {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    name: row.name,
    provider_preset: row.provider_preset,
    host: row.host,
    port: row.port,
    encryption: row.encryption,
    auth_required: row.auth_required === 1,
    username: row.username,
    has_password: Boolean(row.password_enc),
    password_hint: row.password_hint || (row.password_enc ? '••••••••' : ''),
    from_email: row.from_email,
    from_name: row.from_name,
    reply_to: row.reply_to,
    is_default: row.is_default === 1,
    enabled: row.enabled === 1,
    last_test_status: row.last_test_status,
    last_test_message: row.last_test_message,
    last_tested_at: row.last_tested_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function encryptSmtpPassword(plain: string): { enc: string; hint: string } {
  const trimmed = plain;
  const enc = encryptSecret(trimmed, getSmtpEncryptionKey());
  const hint =
    trimmed.length >= 4 ? `••••${trimmed.slice(-2)}` : '••••';
  return { enc, hint };
}

export function getDefaultActiveSmtpProvider(
  db: DatabaseSync,
  workspaceId: number
): SmtpProviderRecord | null {
  const row = db
    .prepare(
      `SELECT * FROM smtp_providers
       WHERE workspace_id = ? AND enabled = 1
       ORDER BY is_default DESC, id DESC
       LIMIT 1`
    )
    .get(workspaceId) as unknown as SmtpProviderRecord | undefined;
  return row ?? null;
}

/**
 * Lightweight, zero-dependency pure-Node SMTP client with SSRF DNS resolution checks,
 * TLS/STARTTLS support, AUTH LOGIN, and strict 6s timeout.
 */
export async function sendOrTestSmtp(params: {
  provider: SmtpProviderRecord;
  testRecipient?: string;
  subject?: string;
  textBody?: string;
  timeoutMs?: number;
}): Promise<{ ok: boolean; status: 'connected' | 'sent' | 'failed'; message: string }> {
  const hostCheck = validateSmtpHostSyntax(params.provider.host);
  if (!hostCheck.ok) {
    return { ok: false, status: 'failed', message: hostCheck.error || 'Blocked SMTP host.' };
  }

  // Resolve DNS and block any private/loopback/metadata IP (prevents DNS rebinding / SSRF)
  let resolvedIp = hostCheck.host;
  if (!net.isIP(hostCheck.host)) {
    try {
      const lookups = await dns.lookup(hostCheck.host, { all: true });
      if (!lookups.length) {
        return { ok: false, status: 'failed', message: `DNS lookup returned no addresses for ${hostCheck.host}.` };
      }
      for (const entry of lookups) {
        if (isPrivateOrBlockedIp(entry.address)) {
          return {
            ok: false,
            status: 'failed',
            message: `SMTP host ${hostCheck.host} resolved to a blocked private/internal IP address.`,
          };
        }
      }
      resolvedIp = lookups[0].address;
    } catch {
      return {
        ok: false,
        status: 'failed',
        message: `Could not resolve SMTP host ${hostCheck.host}. Check hostname and outbound network access.`,
      };
    }
  }

  const timeoutMs = Math.min(Math.max(params.timeoutMs ?? 6000, 1500), 10000);
  const password = params.provider.password_enc
    ? decryptSecret(params.provider.password_enc, getSmtpEncryptionKey()) || ''
    : '';

  return new Promise((resolve) => {
    let settled = false;
    let socket: net.Socket | tls.TLSSocket;

    const finish = (ok: boolean, status: 'connected' | 'sent' | 'failed', message: string) => {
      if (settled) return;
      settled = true;
      try {
        socket?.destroy();
      } catch {
        // Ignore cleanup errors
      }
      resolve({ ok, status, message: message.slice(0, 260) });
    };

    const readResponse = (sock: net.Socket | tls.TLSSocket): Promise<{ code: number; text: string }> =>
      new Promise((res, rej) => {
        let buffer = '';
        const onData = (chunk: Buffer) => {
          buffer += chunk.toString('utf8');
          const lines = buffer.split(/\r?\n/).filter((l) => l.length > 0);
          if (lines.length === 0) return;
          const last = lines[lines.length - 1];
          // Multi-line SMTP responses have '-' after 3 digits; final line has ' ' or end
          if (/^\d{3}(?: |$)/.test(last)) {
            cleanup();
            res({ code: Number(last.slice(0, 3)), text: last });
          }
        };
        const onErr = (err: Error) => {
          cleanup();
          rej(err);
        };
        const onClose = () => {
          cleanup();
          rej(new Error('SMTP server closed connection unexpectedly.'));
        };
        const cleanup = () => {
          sock.off('data', onData);
          sock.off('error', onErr);
          sock.off('close', onClose);
        };
        sock.on('data', onData);
        sock.on('error', onErr);
        sock.on('close', onClose);
      });

    const sendCmd = async (sock: net.Socket | tls.TLSSocket, cmd: string) => {
      const p = readResponse(sock);
      sock.write(`${cmd}\r\n`);
      return p;
    };

    const runProtocol = async (initialSock: net.Socket | tls.TLSSocket) => {
      let activeSock = initialSock;
      try {
        const greet = await readResponse(activeSock);
        if (greet.code !== 220) {
          return finish(false, 'failed', `Unexpected SMTP banner (${greet.code}): ${greet.text}`);
        }

        const ehlo = await sendCmd(activeSock, 'EHLO tps-utm-expert.local');
        if (ehlo.code >= 400) {
          return finish(false, 'failed', `EHLO rejected (${ehlo.code}): ${ehlo.text}`);
        }

        if (params.provider.encryption === 'starttls') {
          const stls = await sendCmd(activeSock, 'STARTTLS');
          if (stls.code !== 220) {
            return finish(false, 'failed', `STARTTLS not accepted (${stls.code}): ${stls.text}`);
          }
          activeSock = await new Promise<tls.TLSSocket>((res, rej) => {
            const upgraded = tls.connect(
              {
                socket: activeSock as net.Socket,
                servername: hostCheck.host,
                rejectUnauthorized: true,
              },
              () => res(upgraded)
            );
            upgraded.once('error', rej);
          });
          socket = activeSock;
          const ehlo2 = await sendCmd(activeSock, 'EHLO tps-utm-expert.local');
          if (ehlo2.code >= 400) {
            return finish(false, 'failed', `Post-TLS EHLO rejected (${ehlo2.code}).`);
          }
        }

        if (params.provider.auth_required === 1 && params.provider.username) {
          const authStart = await sendCmd(activeSock, 'AUTH LOGIN');
          if (authStart.code !== 334) {
            return finish(false, 'failed', `SMTP AUTH LOGIN rejected (${authStart.code}).`);
          }
          const userResp = await sendCmd(
            activeSock,
            Buffer.from(params.provider.username, 'utf8').toString('base64')
          );
          if (userResp.code !== 334) {
            return finish(false, 'failed', `SMTP username rejected (${userResp.code}).`);
          }
          const passResp = await sendCmd(
            activeSock,
            Buffer.from(password, 'utf8').toString('base64')
          );
          if (passResp.code !== 235) {
            return finish(
              false,
              'failed',
              `SMTP authentication failed (${passResp.code}). Check username/App Password.`
            );
          }
        }

        if (params.testRecipient) {
          const fromEmail = sanitizeHeaderValue(params.provider.from_email, 120);
          const fromName = sanitizeHeaderValue(params.provider.from_name || 'TPS-UTM-Param Expert', 80);
          const toEmail = sanitizeHeaderValue(params.testRecipient, 120);
          const subject = sanitizeHeaderValue(
            params.subject || 'TPS-UTM-Param Expert — SMTP Test Email',
            140
          );
          const bodyText = (
            params.textBody ||
            'This is a verified SMTP test message from TPS-UTM-Param Expert.'
          ).replace(/\r?\n\./g, '\r\n..');

          const mailFrom = await sendCmd(activeSock, `MAIL FROM:<${fromEmail}>`);
          if (mailFrom.code >= 400) {
            return finish(false, 'failed', `MAIL FROM rejected (${mailFrom.code}): ${mailFrom.text}`);
          }
          const rcptTo = await sendCmd(activeSock, `RCPT TO:<${toEmail}>`);
          if (rcptTo.code >= 400) {
            return finish(false, 'failed', `RCPT TO rejected (${rcptTo.code}): ${rcptTo.text}`);
          }
          const dataCmd = await sendCmd(activeSock, 'DATA');
          if (dataCmd.code !== 354) {
            return finish(false, 'failed', `DATA rejected (${dataCmd.code}).`);
          }

          const headers = [
            `From: "${fromName.replace(/"/g, '')}" <${fromEmail}>`,
            `To: <${toEmail}>`,
            params.provider.reply_to
              ? `Reply-To: <${sanitizeHeaderValue(params.provider.reply_to, 120)}>`
              : null,
            `Subject: ${subject}`,
            `Date: ${new Date().toUTCString()}`,
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=UTF-8',
          ]
            .filter(Boolean)
            .join('\r\n');

          const sentResp = await sendCmd(activeSock, `${headers}\r\n\r\n${bodyText}\r\n.`);
          if (sentResp.code >= 400) {
            return finish(false, 'failed', `Message delivery rejected (${sentResp.code}).`);
          }
          await sendCmd(activeSock, 'QUIT').catch(() => {});
          return finish(true, 'sent', `Authenticated & delivered message to ${toEmail}.`);
        }

        await sendCmd(activeSock, 'QUIT').catch(() => {});
        return finish(
          true,
          'connected',
          `Connected and authenticated successfully with ${hostCheck.host}:${params.provider.port}.`
        );
      } catch (err) {
        return finish(
          false,
          'failed',
          err instanceof Error ? err.message : 'SMTP connection failed.'
        );
      }
    };

    const timer = setTimeout(() => {
      finish(
        false,
        'failed',
        `Connection to ${hostCheck.host}:${params.provider.port} timed out after ${timeoutMs}ms.`
      );
    }, timeoutMs);

    const onReady = () => {
      void runProtocol(socket).finally(() => clearTimeout(timer));
    };

    if (params.provider.encryption === 'tls') {
      socket = tls.connect(
        {
          host: resolvedIp,
          port: params.provider.port,
          servername: hostCheck.host,
          rejectUnauthorized: true,
        },
        onReady
      );
    } else {
      socket = net.createConnection({ host: resolvedIp, port: params.provider.port }, onReady);
    }

    socket.once('error', (err) => {
      clearTimeout(timer);
      finish(false, 'failed', err.message || 'Could not open SMTP connection.');
    });
  });
}

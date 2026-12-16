import crypto from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateBase32Secret(byteLength = 20): string {
  const bytes = crypto.randomBytes(byteLength);
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function decodeBase32(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const output: number[] = [];

  for (const char of clean) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

export function generateTotpCode(
  base32Secret: string,
  timestampMs = Date.now(),
  stepSeconds = 30
): string {
  const key = decodeBase32(base32Secret);
  const counter = Math.floor(timestampMs / 1000 / stepSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return String(binary % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(
  base32Secret: string,
  submittedCode: string,
  timestampMs = Date.now(),
  windowSteps = 1
): boolean {
  const clean = submittedCode.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;

  const submittedBuf = Buffer.from(clean, 'utf8');
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const expected = generateTotpCode(base32Secret, timestampMs + delta * 30_000);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (crypto.timingSafeEqual(submittedBuf, expectedBuf)) {
      return true;
    }
  }
  return false;
}

export function buildOtpAuthUri(
  issuer: string,
  accountLabel: string,
  base32Secret: string
): string {
  const encIssuer = encodeURIComponent(issuer);
  const encLabel = encodeURIComponent(`${issuer}:${accountLabel}`);
  return `otpauth://totp/${encLabel}?secret=${base32Secret}&issuer=${encIssuer}&algorithm=SHA1&digits=6&period=30`;
}

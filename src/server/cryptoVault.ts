import crypto from 'node:crypto';
import path from 'node:path';

function deriveVaultKey(): Buffer {
  const dataDir = process.env.BEACON_DATA_DIR?.trim()
    ? path.resolve(process.env.BEACON_DATA_DIR.trim())
    : path.resolve(process.cwd(), 'data');
  const secretMaterial =
    process.env.APP_ENCRYPTION_KEY?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    `beacon-local-vault:${path.join(dataDir, 'intel.db')}`;
  return crypto.scryptSync(secretMaterial, 'beacon-intel-aes-gcm-v1', 32);
}

export function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  const key = deriveVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(payload: string): string {
  if (!payload || !payload.startsWith('v1:')) return '';
  const parts = payload.split(':');
  if (parts.length !== 4) return '';
  try {
    const [, ivHex, tagHex, dataHex] = parts;
    const key = deriveVaultKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export interface EncryptedEnvelope {
  ciphertext: Buffer;
  nonce: Buffer;
  wrappedKey: Buffer;
  keyVersion: number;
}

function assertMasterKey(masterKey: Buffer): void {
  if (masterKey.byteLength !== KEY_BYTES) {
    throw new Error('Master key must be exactly 32 bytes');
  }
}

function encryptAesGcm(key: Buffer, plaintext: Buffer, nonce: Buffer, aad: Buffer): Buffer {
  const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([encrypted, tag]);
}

function decryptAesGcm(key: Buffer, payload: Buffer, nonce: Buffer, aad: Buffer): Buffer {
  if (payload.byteLength < TAG_BYTES) {
    throw new Error('Ciphertext payload is truncated');
  }
  const encrypted = payload.subarray(0, payload.byteLength - TAG_BYTES);
  const tag = payload.subarray(payload.byteLength - TAG_BYTES);
  const decipher = createDecipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

/**
 * Envelope encryption (AES-256-GCM): generates a fresh random 32-byte data key
 * per record, encrypts the secret with it, and wraps the data key with the master key.
 * Both wrappedKey and ciphertext store the GCM auth tag concatenated at the end.
 */
export function encryptSecret(
  plaintext: string,
  masterKey: Buffer,
  keyVersion: number,
): EncryptedEnvelope {
  assertMasterKey(masterKey);
  const dek = randomBytes(KEY_BYTES);
  const dataNonce = randomBytes(NONCE_BYTES);
  const wrapNonce = randomBytes(NONCE_BYTES);
  const aad = Buffer.from(`v${String(keyVersion)}`, 'utf8');

  const ciphertext = encryptAesGcm(dek, Buffer.from(plaintext, 'utf8'), dataNonce, aad);
  const wrappedDekBody = encryptAesGcm(masterKey, dek, wrapNonce, aad);
  const wrappedKey = Buffer.concat([wrapNonce, wrappedDekBody]);

  dek.fill(0);
  return { ciphertext, nonce: dataNonce, wrappedKey, keyVersion };
}

export function decryptSecret(envelope: EncryptedEnvelope, masterKey: Buffer): string {
  assertMasterKey(masterKey);
  if (envelope.wrappedKey.byteLength < NONCE_BYTES + TAG_BYTES) {
    throw new Error('Wrapped key payload is malformed');
  }
  const wrapNonce = envelope.wrappedKey.subarray(0, NONCE_BYTES);
  const wrappedDekBody = envelope.wrappedKey.subarray(NONCE_BYTES);
  const aad = Buffer.from(`v${String(envelope.keyVersion)}`, 'utf8');

  const dek = decryptAesGcm(masterKey, wrappedDekBody, wrapNonce, aad);
  try {
    return decryptAesGcm(dek, envelope.ciphertext, envelope.nonce, aad).toString('utf8');
  } finally {
    dek.fill(0);
  }
}

export function parseMasterKey(base64Key: string): Buffer {
  const key = Buffer.from(base64Key, 'base64');
  assertMasterKey(key);
  return key;
}

// vault-app-file-version:56
// Collector's Vault encryption helpers. Standard Web Crypto only: AES-256-GCM with PBKDF2-SHA256.
// The passphrase is never stored anywhere. Keys live only in memory while the Vault is unlocked.
export const CIPHER = 'AES-256-GCM';
export const KDF = 'PBKDF2-SHA256';
export const ITERATIONS = 600000;
export const MIN_ITERATIONS = 250000;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
export const MIN_PASSPHRASE = 8;
export const AT_REST_FORMAT = 'mrtictoctalk-vault-at-rest-v1';
export const ENCRYPTED_BACKUP_FORMAT = 'mrtictoctalk-vault-encrypted-v1';

const subtle = () => {
  const api = globalThis.crypto?.subtle;
  if (!api) throw Error('This browser cannot encrypt the Vault. Use a current browser over HTTPS.');
  return api;
};
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function randomBytes(length) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function toBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i += 0x8000) binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function fromBase64(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw Error('The encrypted data is damaged.');
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function checkPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE) {
    throw Error('Use a passphrase of at least ' + MIN_PASSPHRASE + ' characters.');
  }
  if (passphrase.length > 1024) throw Error('Use a passphrase of 1024 characters or fewer.');
  return passphrase;
}

// Derives a non-extractable AES-256-GCM key. A fresh 16-byte salt is made when none is supplied.
export async function deriveKey(passphrase, salt, iterations = ITERATIONS) {
  checkPassphrase(passphrase);
  if (!(salt instanceof Uint8Array) || salt.length !== SALT_BYTES) throw Error('The encryption salt is damaged.');
  if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS) throw Error('The encryption settings are not strong enough.');
  const material = await subtle().importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const aadBytes = aad => encoder.encode(String(aad ?? ''));

// Encrypts bytes with a fresh random 12-byte IV every time.
export async function seal(key, bytes, aad = '') {
  const iv = randomBytes(IV_BYTES);
  const data = typeof bytes === 'string' ? encoder.encode(bytes) : bytes;
  const ciphertext = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: aadBytes(aad), tagLength: 128 }, key, data);
  return { iv, ciphertext: new Uint8Array(ciphertext) };
}

export async function open(key, iv, ciphertext, aad = '') {
  try {
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv, additionalData: aadBytes(aad), tagLength: 128 }, key, ciphertext);
    return new Uint8Array(plain);
  } catch {
    throw Error('Wrong passphrase, or the encrypted data was changed. Nothing was changed.');
  }
}

export const sealText = async (key, text, aad = '') => {
  const { iv, ciphertext } = await seal(key, text, aad);
  return { iv: toBase64(iv), data: toBase64(ciphertext) };
};

export const openText = async (key, box, aad = '') =>
  decoder.decode(await open(key, fromBase64(box?.iv), fromBase64(box?.data), aad));

const envelope = (format, salt, iterations, iv, data) => ({
  format, version: 1, cipher: CIPHER, kdf: KDF, iterations,
  salt: toBase64(salt), iv: toBase64(iv), data: toBase64(data)
});

function readEnvelope(value, format) {
  const box = typeof value === 'string' ? JSON.parse(value) : value;
  if (!box || typeof box !== 'object' || box.format !== format || box.version !== 1 ||
      box.cipher !== CIPHER || box.kdf !== KDF) throw Error('This is not an encrypted Collector\'s Vault file.');
  const salt = fromBase64(box.salt);
  const iv = fromBase64(box.iv);
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES) throw Error('The encrypted data is damaged.');
  return { salt, iv, data: fromBase64(box.data), iterations: box.iterations };
}

export function isEncryptedBackup(raw) {
  try { return JSON.parse(raw)?.format === ENCRYPTED_BACKUP_FORMAT; } catch { return false; }
}

export function isAtRestEnvelope(raw) {
  try { return JSON.parse(raw)?.format === AT_REST_FORMAT; } catch { return false; }
}

// Encrypted JSON backup: new salt and new IV for every export.
export async function encryptBackup(text, passphrase, iterations = ITERATIONS) {
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveKey(passphrase, salt, iterations);
  const { iv, ciphertext } = await seal(key, text, ENCRYPTED_BACKUP_FORMAT);
  return JSON.stringify(envelope(ENCRYPTED_BACKUP_FORMAT, salt, iterations, iv, ciphertext), null, 2) + '\n';
}

export async function decryptBackup(raw, passphrase) {
  const box = readEnvelope(raw, ENCRYPTED_BACKUP_FORMAT);
  const key = await deriveKey(passphrase, box.salt, box.iterations);
  return decoder.decode(await open(key, box.iv, box.data, ENCRYPTED_BACKUP_FORMAT));
}

// At-rest envelope. The salt belongs to the key derivation; each write gets a new IV.
export async function sealAtRest(key, salt, text, iterations = ITERATIONS) {
  const { iv, ciphertext } = await seal(key, text, AT_REST_FORMAT);
  return JSON.stringify(envelope(AT_REST_FORMAT, salt, iterations, iv, ciphertext));
}

export function readAtRestHeader(raw) {
  return readEnvelope(raw, AT_REST_FORMAT);
}

export async function openAtRest(key, raw) {
  const box = readEnvelope(raw, AT_REST_FORMAT);
  return decoder.decode(await open(key, box.iv, box.data, AT_REST_FORMAT));
}

export async function unlockAtRest(raw, passphrase) {
  const box = readEnvelope(raw, AT_REST_FORMAT);
  const key = await deriveKey(passphrase, box.salt, box.iterations);
  const text = decoder.decode(await open(key, box.iv, box.data, AT_REST_FORMAT));
  return { key, salt: box.salt, iterations: box.iterations, text };
}

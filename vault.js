// Local encrypted vault (WebCrypto). Nothing sensitive is ever stored in plaintext on the phone.
//   localStorage["subvault-v3"] = { v:3, kdf:{alg:"PBKDF2-SHA256", iter, salt}, iv, ct }
// The key is derived from the vault passphrase (PBKDF2-SHA256, 600k iterations) and held
// only in memory while unlocked. AAD binds the ciphertext to this purpose.
const STORE = "subvault-v3";
const ITER = 600000;
const AAD = new TextEncoder().encode("subvault/vault/v3");
const b64 = (u8) => btoa(String.fromCharCode(...new Uint8Array(u8)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const enc = { b64, unb64 };

let key = null, salt = null, writing = Promise.resolve();

async function derive(pass, s, iter = ITER) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: s, iterations: iter }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export function exists() {
  try { return !!localStorage.getItem(STORE); } catch { return false; }
}
export const isOpen = () => !!key;

export async function create(pass, initial) {
  if (typeof pass !== "string" || pass.length < 12) throw new Error("סיסמת כספת חייבת להכיל 12 תווים לפחות");
  salt = crypto.getRandomValues(new Uint8Array(16));
  key = await derive(pass, salt);
  await save(initial);
  return initial;
}

export async function open(pass) {
  const rec = JSON.parse(localStorage.getItem(STORE));
  const k = await derive(pass, unb64(rec.kdf.salt), rec.kdf.iter);
  let data;
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(rec.iv), additionalData: AAD }, k, unb64(rec.ct));
    data = JSON.parse(new TextDecoder().decode(pt));
  } catch {
    throw new Error("סיסמה שגויה");
  }
  key = k;
  salt = unb64(rec.kdf.salt);
  return data;
}

/** Re-encrypts the vault under a new passphrase (new salt). The old passphrase is checked first. */
export async function changePass(oldPass, newPass, state) {
  if (typeof newPass !== "string" || newPass.length < 12) throw new Error("סיסמת כספת חייבת להכיל 12 תווים לפחות");
  const rec = JSON.parse(localStorage.getItem(STORE));
  const k = await derive(oldPass, unb64(rec.kdf.salt), rec.kdf.iter);
  try {
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(rec.iv), additionalData: AAD }, k, unb64(rec.ct));
  } catch {
    throw new Error("הסיסמה הנוכחית שגויה");
  }
  await writing.catch(() => {});
  salt = crypto.getRandomValues(new Uint8Array(16));
  key = await derive(newPass, salt);
  return save(state);
}

export function save(state) {
  if (!key) return Promise.reject(new Error("locked"));
  const bytes = new TextEncoder().encode(JSON.stringify(state));
  writing = writing.then(async () => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, bytes);
    localStorage.setItem(STORE, JSON.stringify({ v: 3, kdf: { alg: "PBKDF2-SHA256", iter: ITER, salt: b64(salt) }, iv: b64(iv), ct: b64(ct) }));
  });
  return writing;
}

export async function lock() {
  await writing.catch(() => {});
  key = null;
}

/** The vault as it is stored: encrypted. Opening it on another device needs the same passphrase. */
export const exportEncrypted = () => localStorage.getItem(STORE);
export function importEncrypted(text) {
  let r;
  try { r = JSON.parse(text); } catch {}
  const iter = r?.kdf?.iter;
  if (r?.v !== 3 || typeof r.ct !== "string" || typeof r.iv !== "string" || typeof r.kdf?.salt !== "string" || iter !== ITER) throw new Error("זה לא קובץ כספת של Subvault");
  localStorage.setItem(STORE, JSON.stringify({ v: 3, kdf: { alg: "PBKDF2-SHA256", iter, salt: r.kdf.salt }, iv: r.iv, ct: r.ct }));
}

export function wipe() {
  key = null;
  localStorage.removeItem(STORE);
}

/** Decrypts a sync/outbox envelope produced by sync/crypto.js (shared raw 256-bit key). */
export async function openEnvelope(env, keyB64, purpose) {
  if (!env || env.v !== 1 || env.alg !== "A256GCM" || env.purpose !== purpose) throw new Error("קובץ נתונים לא תקין");
  const k = await crypto.subtle.importKey("raw", unb64(keyB64), "AES-GCM", false, ["decrypt"]);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(env.iv), additionalData: new TextEncoder().encode("subvault/v1/" + purpose) },
    k,
    unb64(env.ct),
  );
  return JSON.parse(new TextDecoder().decode(pt));
}

export const newDataKey = () => b64(crypto.getRandomValues(new Uint8Array(32)));

/** Encrypts an envelope readable by sync/crypto.js (used to hand a one-time bank code to the running sync). */
export async function sealEnvelope(obj, keyB64, purpose) {
  const k = await crypto.subtle.importKey("raw", unb64(keyB64), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode("subvault/v1/" + purpose) }, k, new TextEncoder().encode(JSON.stringify(obj)));
  return { v: 1, alg: "A256GCM", purpose, iv: b64(iv), ct: b64(new Uint8Array(ct)) };
}

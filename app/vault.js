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

const BIO = "subvault-bio";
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
  bioRemove(); // it opened the old key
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
  bioRemove();
}

export function wipe() {
  key = null;
  localStorage.removeItem(STORE);
  bioRemove();
}

// ---- fingerprint / face (WebAuthn PRF). The phone's secure hardware or password manager holds a passkey; only after
// the person is verified does it give back a secret, and that secret decrypts the vault key. No secret = no key: this is
// encryption, not a screen in front of an open vault. The passphrase keeps working.
//   localStorage["subvault-bio"] = { v:1, id, prf, vs, iv, ct }   (vs = the vault salt it belongs to)
const BIO_AAD = new TextEncoder().encode("subvault/bio/v1");
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const bioRec = () => { try { return JSON.parse(localStorage.getItem(BIO)); } catch { return null; } };
export function bioRemove() { try { localStorage.removeItem(BIO); } catch {} }
export function bioOn() {
  const b = bioRec();
  try { return !!b && b.vs === JSON.parse(localStorage.getItem(STORE)).kdf.salt; } catch { return false; }
}
export async function bioPossible() {
  try { return !!window.PublicKeyCredential && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch { return false; }
}
async function bioKey(secret) {
  const base = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: BIO_AAD }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
const bioFail = (e) => Object.assign(new Error(e?.name === "NotAllowedError" ? "האימות בוטל או לא הצליח. אפשר לנסות שוב, או להיכנס עם הסיסמה." : "הטלפון לא השלים את האימות. היכנס עם הסיסמה."), { cancelled: e?.name === "NotAllowedError" });
async function bioSecret(id, prf) {
  let c;
  try {
    c = await navigator.credentials.get({ publicKey: { challenge: random(32), allowCredentials: [{ type: "public-key", id: unb64(id) }], userVerification: "required", timeout: 60000, extensions: { prf: { eval: { first: unb64(prf) } } } } });
  } catch (e) { throw bioFail(e); }
  return c?.getClientExtensionResults().prf?.results?.first || null;
}
/** Turns the fingerprint on. The passphrase is asked for because the open vault's key cannot be copied out of memory. */
export async function bioEnable(pass) {
  const rec = JSON.parse(localStorage.getItem(STORE)), aes = { name: "AES-GCM", iv: unb64(rec.iv), additionalData: AAD };
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveBits"]);
  const raw = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unb64(rec.kdf.salt), iterations: rec.kdf.iter }, base, 256));
  try {
    try { await crypto.subtle.decrypt(aes, await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]), unb64(rec.ct)); } catch { throw new Error("סיסמה שגויה"); }
    const prf = b64(random(32));
    let c;
    try {
      c = await navigator.credentials.create({ publicKey: {
        challenge: random(32), rp: { name: "Subvault" }, user: { id: random(16), name: "Subvault", displayName: "Subvault" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }], timeout: 60000,
        authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", userVerification: "required" }, extensions: { prf: { eval: { first: unb64(prf) } } },
      } });
    } catch (e) { throw bioFail(e); }
    const id = b64(c.rawId), ext = c.getClientExtensionResults().prf;
    const secret = ext?.results?.first || (ext?.enabled ? await bioSecret(id, prf) : null);
    if (!secret) throw new Error("הטלפון או הדפדפן הזה לא תומכים בפתיחה מוצפנת עם טביעת אצבע, ולכן היא לא הופעלה. הסיסמה ממשיכה לעבוד. אפשר לנסות ב-Chrome מעודכן, ולבחור במנהל הסיסמאות של Google כשהטלפון שואל איפה לשמור");
    const iv = random(12), ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: BIO_AAD }, await bioKey(secret), raw);
    localStorage.setItem(BIO, JSON.stringify({ v: 1, id, prf, vs: rec.kdf.salt, iv: b64(iv), ct: b64(ct) }));
  } finally { raw.fill(0); }
}
export async function bioOpen() {
  const b = bioRec(), secret = await bioSecret(b.id, b.prf);
  try {
    const raw = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(b.iv), additionalData: BIO_AAD }, await bioKey(secret), unb64(b.ct));
    const k = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    new Uint8Array(raw).fill(0);
    const rec = JSON.parse(localStorage.getItem(STORE));
    const data = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(rec.iv), additionalData: AAD }, k, unb64(rec.ct))));
    key = k;
    salt = unb64(rec.kdf.salt);
    return data;
  } catch {
    throw new Error("הפתיחה עם טביעת אצבע לא הצליחה. היכנס עם הסיסמה והפעל אותה מחדש בהגדרות.");
  }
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

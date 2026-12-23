// Subvault phone app — private subscription manager.
// Data flow: phone (encrypted vault) ⇄ GitLab (or GitHub) REST API ⇄ private repo (CI secrets + encrypted results).
import * as vault from "./vault.js";
import { client } from "./gh.js";
import { glClient, bootstrap } from "./gl.js";

if (window.top !== window.self) {
  document.documentElement.innerHTML = "";
  throw new Error("Subvault does not run inside a frame");
}
const E = window.Engine;
const I = window.Insights;
const M = () => window.Merchants || null;
const $ = (s, r = document) => r.querySelector(s);
const MAX_SLOTS = 10;
const lockMs = () => (Number(state?.settings?.lockMin) || 5) * 60 * 1000;
let hiddenAt = 0;

// ------------------------------------------------------------------ state
let state = null; // decrypted vault content (null = locked)
let reloading = false;
let page = "home";
let sync = null; // decrypted sync result (memory only)
let syncError = null;
let running = { sync: null, cancels: new Set() };
let search = "", filter = "all";
let lastActivity = Date.now();

const blank = () => ({ v: 3, subs: [], logs: [], dismissed: [], gh: null, dataKey: null, cards: [], mails: [], outbox: [], profile: { name: "" }, lastSync: null });

// ------------------------------------------------------------------ helpers
const pretty = (name) => {
  const k = E.merchantKey(name);
  return k ? k.replace(/(^|\s)\p{Ll}/gu, (c) => c.toUpperCase()) : String(name || "");
};
// ISO dates break inside right-to-left text ("2026--12-03"): show them as d.m.yyyy
const dd = (x) => String(x ?? "").replace(/(\d{4})-(\d{2})-(\d{2})/g, (_, y, m, d) => `${+d}.${+m}.${y}`);
const esc = (x) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const uid = () => crypto.randomUUID();
const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jerusalem" });
const when = (iso) => (iso ? new Date(iso).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }) : "—");
const periods = { monthly: "חודשי", yearly: "שנתי", weekly: "שבועי", quarterly: "רבעוני" };
const statusLabel = { active: "פעיל", candidate: "לבדיקה", requested: "ביטול בתהליך", cancelled: "בוטל" };
const statusTag = { active: "ok", candidate: "warn", requested: "warn", cancelled: "" };
const COMPANIES = {
  // חברות כרטיסי אשראי
  isracard: { name: "ישראכרט", kind: "card", fields: ["id", "card6Digits", "password"], site: "isracard.co.il" },
  amex: { name: "אמריקן אקספרס", kind: "card", fields: ["id", "card6Digits", "password"], site: "americanexpress.co.il" },
  max: { name: "MAX", kind: "card", fields: ["username", "password"], site: "max.co.il" },
  visaCal: { name: "כאל (Visa Cal)", kind: "card", fields: ["id", "last4Digits"], site: "cal-online.co.il",
    methods: { quick: { label: "תעודת זהות + 4 ספרות + קוד SMS", fields: ["id", "last4Digits"] }, password: { label: "שם משתמש וסיסמה", fields: ["username", "password"] } } },
  beyahadBishvilha: { name: "ביחד בשבילך", kind: "card", fields: ["id", "password"], site: "" },
  behatsdaa: { name: "בהצדעה", kind: "card", fields: ["id", "password"], site: "" },
  // חשבונות בנק (מזהים הוראות קבע וחיובים ישירים מהחשבון)
  hapoalim: { name: "בנק הפועלים", kind: "bank", fields: ["userCode", "password"], cards: ["isracard", "amex"] },
  leumi: { name: "בנק לאומי", kind: "bank", fields: ["username", "password"], cards: ["max", "visaCal"] },
  discount: { name: "בנק דיסקונט", kind: "bank", fields: ["id", "password", "num"], cards: ["visaCal"] },
  mercantile: { name: "בנק מרכנתיל", kind: "bank", fields: ["id", "password", "num"], cards: ["visaCal"] },
  mizrahi: { name: "מזרחי טפחות", kind: "bank", fields: ["username", "password"], cards: ["isracard", "max", "visaCal"] },
  union: { name: "בנק איגוד", kind: "bank", fields: ["username", "password"], cards: ["isracard", "max"] },
  beinleumi: { name: "הבינלאומי", kind: "bank", fields: ["username", "password"], cards: ["visaCal", "max"] },
  massad: { name: "בנק מסד", kind: "bank", fields: ["username", "password"], cards: ["visaCal", "max"] },
  otsarHahayal: { name: "אוצר החייל", kind: "bank", fields: ["username", "password"], cards: ["visaCal", "max"] },
  pagi: { name: "בנק פאג\"י", kind: "bank", fields: ["username", "password"], cards: ["visaCal", "max"] },
  yahav: { name: "בנק יהב", kind: "bank", fields: ["username", "nationalID", "password"], cards: ["visaCal", "isracard", "max"] },
};
const BANKS = Object.keys(COMPANIES).filter((k) => COMPANIES[k].kind === "bank");
const CARD_COS = Object.keys(COMPANIES).filter((k) => COMPANIES[k].kind === "card");
const FIELD = {
  id: ["תעודת זהות", "text", 'inputmode="numeric" maxlength="9" pattern="[0-9]{9}"'],
  nationalID: ["תעודת זהות", "text", 'inputmode="numeric" maxlength="9" pattern="[0-9]{9}"'],
  card6Digits: ["6 הספרות האחרונות של הכרטיס", "text", 'inputmode="numeric" maxlength="6" pattern="[0-9]{6}"'],
  last4Digits: ["4 הספרות האחרונות של אחד הכרטיסים שלך בכאל", "text", 'inputmode="numeric" maxlength="4" pattern="[0-9]{4}"'],
  username: ["שם משתמש באתר", "text", 'autocapitalize="off" spellcheck="false"'],
  userCode: ["קוד משתמש", "text", 'autocapitalize="off" spellcheck="false"'],
  num: ["קוד מזהה (קוד משתמש)", "text", 'autocapitalize="off" spellcheck="false"'],
  password: ["סיסמה לאתר", "password", ""],
};
const MAIL_PROVIDERS = {
  gmail: { name: "Gmail", help: "https://myaccount.google.com/apppasswords" },
  yahoo: { name: "Yahoo", help: "https://login.yahoo.com/account/security" },
  icloud: { name: "iCloud", help: "https://account.apple.com/account/manage" },
  other: { name: "אחר (IMAP/SMTP)", help: "" },
};
const CARD_ERRORS = {
  INVALID_PASSWORD: "פרטי ההתחברות נדחו. הסנכרון לכרטיס הזה הושהה כדי לא לנעול את החשבון באתר החברה — עדכן פרטים.",
  CHANGE_PASSWORD: "חברת האשראי דורשת להחליף סיסמה. החלף אותה באתר/באפליקציה של החברה ועדכן כאן.",
  ACCOUNT_BLOCKED: "החשבון באתר החברה חסום. פנה לחברה, ואחר כך עדכן פרטים כאן.",
  OTP_TIMEOUT: "האתר ביקש קוד מה-SMS ולא הוזן קוד באפליקציה תוך 5 דקות. הפעל סנכרון והזן את הקוד כשיופיע המסך.",
  OTP_INVALID: "הקוד שהוזן לא תקין. הפעל סנכרון חדש.",
  OTP_RELAY: "לא הצלחנו לבקש את הקוד מהאפליקציה. נסה שוב.",
  TIMEOUT: "אתר החברה לא הגיב בזמן. ננסה שוב בסנכרון הבא. אם זה חוזר — ייתכן שהאתר חוסם גישה משרתים בחו״ל.",
  TWO_FACTOR_RETRIEVER_MISSING: "החברה דרשה קוד חד-פעמי (OTP). סנכרון אוטומטי אינו אפשרי לכרטיס הזה כרגע.",
  INVALID_SECRET: "הסוד השמור במאגר פגום. הסר את הכרטיס והוסף אותו מחדש.",
};
const MAIL_ERRORS = {
  AUTH: "הסיסמה נדחתה. ודא שזו סיסמת אפליקציה (לא הסיסמה הרגילה) ושגישת IMAP פעילה.",
  CONNECT: "לא ניתן להתחבר לשרת הדואר. ננסה שוב בסנכרון הבא.",
  INVALID_SECRET: "הסוד השמור במאגר פגום. הסר את התיבה והוסף אותה מחדש.",
};
const CANCEL_LINKS = [
  [/google play/, "https://play.google.com/store/account/subscriptions"],
  [/apple|icloud|app store|itunes/, "https://apps.apple.com/account/subscriptions"],
  [/netflix/, "https://www.netflix.com/cancelplan"],
  [/spotify/, "https://www.spotify.com/account/subscription/"],
  [/youtube/, "https://www.youtube.com/paid_memberships"],
  [/microsoft|xbox|office/, "https://account.microsoft.com/services"],
  [/adobe/, "https://account.adobe.com/plans"],
  [/openai|chatgpt/, "https://chatgpt.com/#settings/Subscription"],
  [/disney/, "https://www.disneyplus.com/account"],
  [/paypal/, "https://www.paypal.com/myaccount/autopay/"],
  [/dropbox/, "https://www.dropbox.com/account/plan"],
  [/amazon|prime/, "https://www.amazon.com/mc"],
  [/linkedin/, "https://www.linkedin.com/premium/manage/"],
];
const cancelLink = (s) => s.url || CANCEL_LINKS.find(([re]) => re.test(E.norm(s.name)))?.[1] || "";

function fmt(n, c) {
  try {
    return new Intl.NumberFormat("he-IL", { style: "currency", currency: c || "ILS", maximumFractionDigits: 2 }).format(n);
  } catch {
    return Number(n).toFixed(2) + " " + (c || "");
  }
}
const monthly = (s) => s.amount * ({ monthly: 1, yearly: 1 / 12, weekly: 52 / 12, quarterly: 1 / 3 }[s.period] || 0);
function sum(items) {
  const t = {};
  for (const s of items) t[s.currency] = (t[s.currency] || 0) + monthly(s);
  return Object.entries(t).map(([c, n]) => fmt(n, c)).join(" · ") || fmt(0, "ILS");
}
const active = () => state.subs.filter((s) => s.status === "active" || s.status === "requested");
const btn = (label, action, id = "", cls = "secondary") => `<button type="button" class="${cls}" data-action="${action}" data-id="${esc(id)}">${esc(label)}</button>`;
const tag = (s) => `<span class="tag ${statusTag[s.status] || ""}">${esc(statusLabel[s.status] || s.status)}</span>`;
const empty = (t, d = "") => `<div class="empty"><b>${esc(t)}</b>${d ? `<p>${esc(d)}</p>` : ""}</div>`;
const isGL = () => state?.gh?.provider === "gitlab";
const gh = () => (isGL() ? glClient(state.gh) : client(state.gh));
const SVC = () => (isGL() ? "GitLab" : "GitHub");

function toast(t) {
  const el = $("#toast");
  (modal.open ? modal : document.body).append(el);
  el.textContent = t;
  el.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove("show"), 4000);
}
function log(name, action) {
  state.logs.unshift({ name, action, time: new Date().toISOString() });
  state.logs.length = Math.min(state.logs.length, 300);
}
async function save() {
  try {
    await vault.save(state);
  } catch {
    toast("שמירה מוצפנת נכשלה — בדוק אחסון בדפדפן");
  }
  render();
}
function validId(id) {
  if (!/^\d{9}$/.test(id)) return false;
  let s = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(id[i]) * ((i % 2) + 1);
    s += d > 9 ? d - 9 : d;
  }
  return s % 10 === 0;
}
const freeSlot = (list) => [...Array(MAX_SLOTS)].map((_, i) => i + 1).find((n) => !list.some((x) => x.slot === n));

// ------------------------------------------------------------------ modal
const modal = $("#modal"), form = $("#form");
function open(title, html, actions, onSubmit, { locked = false } = {}) {
  $("#modalTitle").textContent = title;
  $("#fields").innerHTML = html;
  $("#actions").innerHTML = actions;
  $("#formError").textContent = "";
  $("#modalClose").hidden = locked;
  modal.oncancel = locked ? (e) => e.preventDefault() : null;
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    const submit = form.querySelector("[type=submit]");
    if (submit) submit.disabled = true;
    $("#formError").textContent = "";
    try {
      await onSubmit?.(new FormData(form));
    } catch (err) {
      $("#formError").textContent = (err.message || "הפעולה נכשלה") + (err.hint ? " — " + err.hint : "");
    } finally {
      if (submit) submit.disabled = false;
    }
  };
  if (!modal.open) modal.showModal();
}
const submitBtn = (l) => `<button class="primary" type="submit">${esc(l)}</button>`;
const close = () => modal.open && modal.close();
$("#modalClose").onclick = close;

// ------------------------------------------------------------------ lock / unlock
function showLock() {
  state = null;
  sync = null;
  $("#nav").hidden = true;
  $("#lockBtn").hidden = true;
  $("#main").innerHTML = "";
  const first = !vault.exists();
  open(
    first ? "יצירת כספת פרטית" : "פתיחת הכספת",
    (first
      ? `<p>כל הנתונים במכשיר מוצפנים בסיסמה שתבחר כאן (AES-256, PBKDF2 600,000 סבבים). <b>אין שחזור סיסמה.</b></p>`
      : `<p>הזן את סיסמת הכספת.</p>`) +
      `<label for="pass">סיסמת כספת (12 תווים לפחות)</label><input id="pass" name="pass" type="password" minlength="12" required autocomplete="${first ? "new-password" : "current-password"}">` +
      (first
        ? `<label for="again">אימות סיסמה</label><input id="again" name="again" type="password" minlength="12" required autocomplete="new-password">
           <label class="check"><input type="checkbox" required> הבנתי שאם אשכח את הסיסמה, הנתונים במכשיר לא ניתנים לשחזור</label>`
        : ""),
    submitBtn(first ? "יצירה" : "פתיחה") + (first ? "" : `<button type="button" class="ghost" data-action="forgot">שכחתי סיסמה</button>`),
    async (d) => {
      if (first) {
        if (d.get("pass") !== d.get("again")) throw new Error("הסיסמאות שונות");
        state = await vault.create(d.get("pass"), blank());
      } else {
        state = { ...blank(), ...(await vault.open(d.get("pass"))) };
      }
      close();
      afterUnlock();
    },
    { locked: true },
  );
}

/** The cancellation agent checks the inbox by itself while a cancellation waits for confirmation (at most every 3 hours). */
function autoMailCheck() {
  if (!state || running.sync || !isGL() || !state.mails.length) return;
  if (!state.subs.some((x) => x.status === "requested")) return;
  const last = Date.parse(state.lastMailCheck || state.lastSync?.at || 0) || 0;
  if (Date.now() - last < 3 * 3600e3) return;
  state.lastMailCheck = new Date().toISOString();
  syncNow({ only: "mail" });
}

function afterUnlock() {
  lastActivity = Date.now();
  $("#nav").hidden = false;
  $("#lockBtn").hidden = false;
  page = state.gh && state.dataKey ? "home" : "setup";
  render();
  if (state.gh && state.dataKey) {
    loadData();
    resumeOutbox();
    ensureGitLabCode().catch(() => {}); // fix the project's sync code as soon as the app opens
    syncNow({ resumeOnly: true }).then(() => autoMailCheck()); // a sync started earlier keeps running in the cloud: show it again
  }
}

async function relock() {
  close();
  await vault.lock();
  showLock();
}
$("#lockBtn").onclick = relock;
for (const ev of ["pointerdown", "keydown", "scroll"]) addEventListener(ev, () => (lastActivity = Date.now()), { passive: true });
// The sync keeps running in the cloud while the app is locked (it is followed again after unlocking),
// so a running sync no longer keeps the vault open. Only an open bank-code window does.
const codeWindowOpen = () => !!document.querySelector('#form input[name="otp"]');
setInterval(() => {
  if (state && Date.now() - lastActivity > lockMs() && !codeWindowOpen()) relock();
}, 15000);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (state && hiddenAt && Date.now() - hiddenAt > Math.min(lockMs(), 60000) && !codeWindowOpen()) relock();
});

// ------------------------------------------------------------------ data from the private repo
async function loadData() {
  try {
    const env = await gh().dataFile("sync.enc.json");
    if (!env) {
      sync = null;
      syncError = null;
    } else {
      sync = await vault.openEnvelope(env, state.dataKey, "sync");
      syncError = null;
      state.lastSync = {
        at: sync.generatedAt,
        cardsOk: sync.cards.filter((c) => c.ok).length,
        cards: sync.cards.length,
        mailsOk: sync.mails.filter((m) => m.ok !== false).length,
        mails: sync.mails.length,
      };
      // labels from the sync file restore accounts on a new phone
      for (const c of sync.cards) if (!state.cards.some((x) => x.slot === c.slot)) state.cards.push({ slot: c.slot, company: c.company, label: c.label, hint: "", restored: true });
      for (const m of sync.mails) if (!state.mails.some((x) => x.slot === m.slot)) state.mails.push({ slot: m.slot, address: m.address, label: m.label, provider: "", restored: true });
      await vault.save(state);
      cancelAgent();
    }
  } catch (e) {
    syncError = e.name === "OperationError" ? "לא ניתן לפענח את נתוני הסנכרון: מפתח ההצפנה השתנה. הרץ סנכרון חדש." : e.message + (e.hint ? " — " + e.hint : "");
  }
  render();
}

function allRows() {
  if (!sync) return [];
  return sync.cards.flatMap((c) => (c.txns || []).map((t) => ({ ...t, card: c.slot })));
}
function allConfirmations() {
  if (!sync) return [];
  return sync.mails.flatMap((m) => (m.confirmations || []).map((c) => ({ ...c, mail: m.slot })));
}
const candKey = (c) => [c.key || E.merchantKey(c.name), c.currency, c.period, c.card || "", c.account || ""].join("|");
function matchesSub(c) {
  return state.subs.some(
    (s) =>
      (s.key || E.merchantKey(s.name)) === (c.key || E.merchantKey(c.name)) &&
      s.currency === c.currency &&
      (!s.account || !c.account || (String(s.card) === String(c.card) && s.account === c.account)) &&
      (s.period === c.period || Math.abs(s.amount - c.amount) <= Math.max(1, c.amount * 0.15)),
  );
}
function candidates() {
  if (!sync) return [];
  const out = [];
  for (const g of I.perCard(sync.cards, { today: today() }))
    for (const c of g.subs) out.push({ ...c, name: c.service && !c.service.ambiguous ? c.name : pretty(c.raw), source: (COMPANIES[g.company]?.kind === "bank" ? "חשבון בנק · " : "כרטיס · ") + g.label + (g.account ? " •••• " + g.account : "") });
  for (const m of sync.mails) {
    for (const r of m.receipts || []) {
      const c = E.receipt(`From: ${r.from}\nSubject: ${r.subject}\n${r.text}`);
      if (c) out.push({ ...c, mail: m.slot, email: "", evidence: `${c.evidence} · ${r.date}`, source: "מייל · " + m.label, senderAddress: r.fromAddress });
    }
  }
  const seen = new Set();
  return out.filter((c) => {
    const k = candKey(c);
    if (seen.has(k) || state.dismissed.includes(k) || matchesSub(c)) return false;
    seen.add(k);
    return true;
  });
}

// ------------------------------------------------------------------ cloud runs (GitLab CI / GitHub Actions): sync
async function syncNow({ resumeOnly = false, only = "" } = {}) {
  if (only && !isGL()) only = ""; // the GitHub workflow has no partial runs
  if (resumeOnly && (running.sync || !isGL())) return;
  if (running.sync) {
    running.again = true; // re-check after the current run, so a just-added account is included
    return toast("בדיקה כבר רצה. אריץ שוב כשתסתיים");
  }
  const t0 = Date.now();
  running.sync = { status: "dispatching", url: "", only };
  render();
  try {
    if (!resumeOnly) await ensureGitLabCode();
    let started = null;
    if (isGL()) {
      // an unfinished sync holds the project's run lock, so a new one would only wait behind it:
      // follow a recent one, cancel ones that are stuck
      const act = await gh().activeRuns("sync.yml").catch(() => []);
      for (const r of act) {
        if (!started && Date.now() - Date.parse(r.created_at) < 25 * 60 * 1000) started = r;
        else if (!resumeOnly) await gh().cancelRun(r.id).catch(() => {});
      }
      if (started && !resumeOnly) log("סנכרון", "ממשיך לעקוב אחרי סנכרון שכבר רץ");
    }
    if (!started && resumeOnly) {
      running.sync = null;
      render();
      return;
    }
    if (!started) started = await gh().dispatch("sync.yml", state.gh.branch, isGL() && only ? { only } : undefined);
    running.sync = { status: started.status || "queued", url: started.html_url || "", runId: started.id, createdAt: started.created_at, only };
    render();
    watchOtp();
    watchProgress(started);
    if (!resumeOnly) log(only === "mail" ? "בדיקת מיילים" : "סנכרון", only === "mail" ? "הסוכן בודק אישורי ביטול" : only ? "סנכרון חשבון: " + targetName(only) : "הופעל ידנית");
    const run = await waitForRun("sync.yml", t0, (r) => !started?.id || r.id === started.id, (s) => {
      running.sync = { ...running.sync, ...s };
      render();
    }, started?.id);
    if (isGL()) await refreshProgress(started).catch(() => {});
    state.lastRunStages = running.sync?.stages || null;
    if (run.conclusion === "success") {
      await loadData();
      toast("הסנכרון הסתיים");
    } else {
      toast("ריצת הסנכרון נכשלה — פרטים בעמוד הבית");
      syncError =
        run.conclusion === "startup_failure"
          ? "GitHub לא הפעיל את הבדיקה כי חשבון ה-GitHub שלך חסום בגלל בעיית חיוב. עבור ל-GitLab בהגדרות → החלפת חיבור."
          : isGL()
            ? "ריצת הסנכרון ב-GitLab נכשלה. פתח את יומן הריצה וצלם את השורות האחרונות."
            : `ריצת הסנכרון הסתיימה ב-${run.conclusion}. אפשר לראות את היומן ב-GitHub.`;
      state.lastRunUrl = run.html_url;
    }
  } catch (e) {
    state.lastRunUrl = "";
    syncError = /identity verification/i.test(e.message)
      ? "GitLab עדיין לא מאפשר הרצה כי חסר אימות זהות בחשבון. פתח את gitlab.com/-/identity_verification, השלם את האימות, וחזור ללחוץ ״סנכרן עכשיו״. הפרטים שלך כבר שמורים."
      : e.message + (e.hint ? " — " + e.hint : "");
    toast("הפעלת הסנכרון נכשלה");
  } finally {
    running.sync = null;
    if (state) save();
    if (running.again && state) {
      running.again = false;
      setTimeout(syncNow, 1000);
    }
  }
}

// ------------------------------------------------------------------ live progress of the cloud run (from the real job log)
const mmss = (sec) => { sec = Math.max(0, Math.round(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`; };

/** Turns the pipeline/job state and the job log's "SV-STAGE <epoch> <name> ..." lines into timed steps. */
export function parseStages({ run, job, log, now = Date.now(), cardLabel = (n) => "כרטיס " + n, mailLabel: mLabel = (n) => "תיבה " + n }) {
  const steps = [];
  const created = Date.parse(run?.created_at || "") || now;
  const started = job?.started_at ? Date.parse(job.started_at) : null;
  const waitLabel = run?.state === "waiting_for_resource" || job?.status === "waiting_for_resource" ? "ממתין שריצה קודמת תסתיים" : "ממתין לשרת פנוי ב-GitLab";
  steps.push({ key: "queue", label: started ? "המתנה לשרת ב-GitLab" : waitLabel, start: created, end: started });
  if (!started) return steps;
  steps.push({ key: "boot", label: "הפעלת השרת והורדת סביבת העבודה", start: started, end: null });
  const results = {};
  for (const m of String(log || "").matchAll(/card (\d+): (ok, \d+ debits|FAILED \w+|skipped)/g)) results["card" + m[1]] = m[2];
  for (const m of String(log || "").matchAll(/mail (\d+): (ok|FAILED \w+)/g)) results["mail" + m[1]] = m[2];
  for (const m of String(log || "").matchAll(/^.*?SV-STAGE (\d{9,}) (\w+)(?: (\S+))?(?: (\S+))?/gm)) {
    const t = Number(m[1]) * 1000, name = m[2], n = m[3];
    const label =
      name === "npm" ? "התקנת רכיבים" :
      name === "browser" ? "התקנת דפדפן" :
      name === "card" ? "כניסה ל" + cardLabel(n) :
      name === "otp" ? "ממתין לקוד ה-SMS שלך (" + cardLabel(n) + ")" :
      name === "mail" ? "סריקת " + mLabel(n) :
      name === "save" ? "שמירת התוצאות המוצפנות" : name === "done" ? "" : name;
    steps[steps.length - 1].end = t;
    if (name === "done") break;
    for (const prev of steps) if (prev.key === name + (n || "")) prev.result = undefined; // the outcome belongs to the last attempt
    steps.push({ key: name + (n || ""), label, start: t, end: null, otp: name === "otp", result: name === "card" || name === "mail" ? results[name + n] : undefined });
  }
  const finished = ["success", "failed", "canceled"].includes(job?.status);
  const last = steps[steps.length - 1];
  if (finished && !last.end) last.end = now;
  for (const st of steps) st.sec = ((st.end || now) - st.start) / 1000;
  return steps;
}

/** Last lines of the real job log, without terminal colour codes / GitLab section markers. */
export function logTail(log, n = 14) {
  return String(log || "")
    .replace(/section_(start|end):\d+:[\w.-]+(\[[^\]]*\])?\r?/g, "")
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .split(/\r?\n|\r/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim())
    .slice(-n)
    .join("\n");
}

async function refreshProgress(started) {
  if (!isGL() || !running.sync) return;
  const [run, pr] = await Promise.all([gh().run(started.id), gh().progress(started.id)]);
  if (!running.sync) return;
  running.sync.stages = parseStages({
    run, job: pr.job, log: pr.log,
    cardLabel: (n) => state.cards.find((c) => String(c.slot) === String(n))?.label || "כרטיס " + n,
    mailLabel: (n) => state.mails.find((m) => String(m.slot) === String(n))?.address || "תיבה " + n,
  });
  running.sync.jobUrl = pr.job?.web_url || "";
  running.sync.tail = logTail(pr.log);
  running.sync.createdAt = run.created_at;
  render();
}

async function watchProgress(started) {
  if (!isGL() || !started?.id) return;
  while (running.sync && state) {
    await refreshProgress(started).catch(() => {});
    await new Promise((r) => setTimeout(r, 5000));
  }
}

function stagesHtml(steps, live) {
  if (!steps?.length) return "";
  const total = steps.reduce((a, s) => a + s.sec, 0);
  return `<ol class="stages">${steps
    .map((st) => {
      const cur = live && !st.end;
      const res = st.result ? (st.result.startsWith("ok") ? ` <span class="tag ok">הצליח</span>` : ` <span class="tag bad">${esc(st.result)}</span>`) : "";
      return `<li class="${cur ? "cur" : "done"}${st.otp && cur ? " otp" : ""}"><span class="ico">${cur ? "●" : "✓"}</span><span class="grow">${esc(st.label)}${res}</span><span class="t" dir="ltr">${mmss(st.sec)}</span></li>`;
    })
    .join("")}</ol><p class="muted">זמן כולל: <span dir="ltr">${mmss(total)}</span> · הזמנים נלקחים מיומן הריצה האמיתי ב-GitLab</p>`;
}

// ------------------------------------------------------------------ one-time code from the bank, while a sync runs
const otpSeen = new Set();
async function watchOtp() {
  if (!isGL() || watchOtp.on) return;
  watchOtp.on = true;
  try {
    while (running.sync && state) {
      await new Promise((r) => setTimeout(r, 5000));
      if (!state) return;
      const env = await gh().dataFile("otp/request.enc.json").catch(() => null);
      if (!env) continue;
      const req = await vault.openEnvelope(env, state.dataKey, "otp").catch(() => null);
      if (!req || otpSeen.has(req.id) || Date.now() - Date.parse(req.at) > 5 * 60 * 1000) continue;
      otpSeen.add(req.id);
      if (verifying && verifying.slot === req.slot) {
        verifying = { ...verifying, phase: "code", sms: true };
        render();
      }
      otpDialog(req);
    }
  } finally {
    watchOtp.on = false;
  }
}

function otpDialog(req) {
  const until = Date.parse(req.at) + 5 * 60 * 1000;
  open(
    "קוד אימות מ" + (COMPANIES[req.company]?.name || req.label),
    `<p class="notice"><b>${esc(req.label)}</b> שלח לך עכשיו קוד ב-SMS (או במייל). הזן אותו כאן, והסנכרון ישלים את הכניסה.</p>
     ${req.prompt ? `<small class="muted">מה שמופיע באתר: ${esc(req.prompt.slice(0, 220))}</small>` : ""}
     <label for="otp">הקוד שקיבלת</label>
     <input id="otp" name="otp" inputmode="numeric" autocomplete="one-time-code" dir="ltr" required pattern="[0-9A-Za-z]{3,12}" maxlength="12" autofocus>
     <p class="muted">יש לך עד ${esc(new Date(until).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" }))}. הקוד מוצפן ונמחק מיד אחרי השימוש.</p>`,
    submitBtn("שליחת הקוד"),
    async (d) => {
      const code = String(d.get("otp") || "").trim();
      if (!/^[0-9A-Za-z]{3,12}$/.test(code)) throw new Error("הקוד לא תקין");
      if (Date.now() > until) throw new Error("עברו 5 דקות. הפעל סנכרון חדש וקבל קוד חדש.");
      const sealed = await vault.sealEnvelope({ code, id: req.id, at: new Date().toISOString() }, state.dataKey, "otp-answer");
      await gh().putOtp("SV_OTP_" + req.id, JSON.stringify(sealed));
      log(req.label, "קוד אימות נשלח לסנכרון");
      if (verifying && verifying.slot === req.slot) verifying = { ...verifying, phase: "done" };
      close();
      toast("הקוד נשלח. הסנכרון ממשיך…");
    },
  );
}

/** GitLab: if the app carries newer sync code than the project, upload it first (one commit). */
let codeCheck = null;
let pendingCode = null;
async function sha256Hex(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function codeUpdatePanel() {
  if (!pendingCode) return "";
  const h = pendingCode.hash;
  return `<section class="panel"><h2>עדכון לקוד הסנכרון בענן</h2>
    <p>גרסה חדשה של הקוד שרץ ב-GitLab מוכנה: <b dir="ltr">${esc(pendingCode.version)}</b> (במקום <span dir="ltr">${esc(pendingCode.from)}</span>). הקוד הזה נכנס לחשבונות שלך, ולכן הוא מותקן רק באישור שלך.</p>
    <p class="muted">טביעת אצבע (SHA-256): <code dir="ltr">${esc(h.slice(0, 16))}…${esc(h.slice(-8))}</code>. עד האישור הסנכרון ממשיך עם הקוד הקודם.</p>
    ${btn("אישור והתקנה", "approvecode", "", "primary")}</section>`;
}
function ensureGitLabCode() {
  codeCheck ??= ensureGitLabCodeOnce().finally(() => (codeCheck = null));
  return codeCheck;
}
async function ensureGitLabCodeOnce() {
  if (!isGL()) return;
  const r = await fetch("./gitlab-bundle.json", { cache: "no-store" }).catch(() => null);
  if (!r || !r.ok) return;
  const bundle = await r.json();
  // compare with the code actually in the project, not only with what this phone remembers
  const live = await gh().call(`/projects/${encodeURIComponent(state.gh.projectId)}/repository/files/.subvault-version/raw?ref=${encodeURIComponent(state.gh.branch)}`, { raw: true, allow404: true }).catch(() => null);
  if (live && live.trim() === bundle.version) {
    state.gh.bundle = bundle.version;
    pendingCode = null;
    return;
  }
  // The sync code runs next to every bank and e-mail credential. A new version is installed in the cloud
  // only after the owner approves it, with its fingerprint (SHA-256 of the exact files) shown first.
  const hash = await sha256Hex(JSON.stringify(bundle.files));
  if (live && state.gh.approvedCode !== bundle.version + ":" + hash) {
    if (pendingCode?.hash !== hash) log("GitLab", "עדכון קוד סנכרון ממתין לאישורך (" + bundle.version + ")");
    pendingCode = { version: bundle.version, hash, from: live.trim() };
    render();
    return;
  }
  pendingCode = null;
  await bootstrap(state.gh.token, bundle);
  state.gh.bundle = bundle.version;
  log("GitLab", "קוד הסנכרון עודכן לגרסה " + bundle.version);
  await save();
}

/** Polls workflow runs created after t0 until one matches and completes (max 40 min). */
async function waitForRun(file, t0, match, onStatus, runId = null) {
  const deadline = t0 + 40 * 60 * 1000;
  let run = null, offlineSince = 0;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, run ? 10000 : 4000));
    if (!state) throw new Error("locked");
    // GitLab returns the new pipeline on dispatch, so it is polled directly by id
    let runs;
    try {
      runs = runId && isGL() ? [await gh().run(runId)] : await gh().runs(file, 15);
      offlineSince = 0;
    } catch (e) {
      if (e.status !== 0) throw e; // a real answer from the server (401, 404 ...) is reported
      offlineSince ||= Date.now(); // no connection for a moment: keep waiting, the run continues in the cloud
      if (Date.now() - offlineSince > 10 * 60 * 1000) throw e;
      onStatus?.({ offline: true });
      continue;
    }
    onStatus?.({ offline: false });
    run = runs.find((r) => (runId ? r.id === runId : Date.parse(r.created_at) >= t0 - 90000 && r.event === "workflow_dispatch" && match(r))) || null;
    if (run) {
      onStatus?.({ status: run.status, url: run.html_url });
      if (run.status === "completed") return run;
    }
  }
  throw new Error(`הריצה לא הסתיימה בזמן. בדוק את דף הריצות במאגר ב-${SVC()}.`);
}

// ------------------------------------------------------------------ cloud runs: cancel
async function dispatchCancel(sub, { slot, to, name, account, domains = "" }) {
  const ref = uid();
  const t0 = Date.now();
  const entry = { ref, subId: sub.id, slot, to, service: sub.name, at: new Date().toISOString(), status: "dispatched" };
  await ensureGitLabCode();
  const details = { ref, slot: String(slot), to, service: sub.name.slice(0, 100), name: name || "", account: account || "", domains: String(domains).slice(0, 300) };
  const inputs = isGL() ? { ref, slot: String(slot), sealed: JSON.stringify(await vault.sealEnvelope(details, state.dataKey, "cancel-input")) } : details;
  const started = await gh().dispatch("cancel.yml", state.gh.branch, inputs);
  if (started?.id) entry.runId = started.id;
  state.outbox.unshift(entry);
  sub.prevStatus = sub.status;
  sub.status = "requested";
  sub.cancelRequestedAt = today();
  sub.email = to;
  sub.cancellationNote = `בקשת ביטול נשלחת מ-${mailLabel(slot)} אל ${to}…`;
  log(sub.name, "בקשת ביטול במייל הופעלה");
  await save();
  watchCancel(entry, t0);
}

async function watchCancel(entry, t0 = Date.parse(entry.at)) {
  if (running.cancels.has(entry.ref)) return;
  running.cancels.add(entry.ref);
  try {
    const deadline = t0 + 15 * 60 * 1000;
    while (Date.now() < deadline && state) {
      await new Promise((r) => setTimeout(r, entry.status === "sent" ? 20000 : 7000));
      if (!state) return;
      const env = await gh().dataFile(`outbox/${entry.ref}.enc.json`).catch(() => null);
      if (env) {
        const res = await vault.openEnvelope(env, state.dataKey, "outbox");
        applyCancelResult(entry, res);
        if (!res.ok || res.waitedUntil || !isGL()) return;
        continue; // the job is still waiting in the inbox for the provider's answer
      }
      const runs = entry.runId && isGL() ? [await gh().run(entry.runId).catch(() => null)].filter(Boolean) : await gh().runs("cancel.yml", 10).catch(() => []);
      const run = runs.find((r) => (entry.runId && r.id === entry.runId) || r.display_title === "cancel " + entry.ref);
      if (run && run.status === "completed" && run.conclusion !== "success") {
        // the job failed before writing a receipt
        applyCancelResult(entry, { ok: false, error: "RUN_FAILED", runUrl: run.html_url });
        return;
      }
    }
  } finally {
    running.cancels.delete(entry.ref);
  }
}

/**
 * Cancellation agent. For every subscription waiting for cancellation it looks for proof:
 *  1. an e-mail that replies to our request or comes from the provider and SAYS it is cancelled -> "cancelled"
 *  2. a mere reply (e.g. "cancel on our website") -> shown, still waiting
 *  3. a new card charge after the request -> alert (alerts())
 * Savings are counted only for billing dates that passed with no charge on the card.
 */
function cancelAgent() {
  if (!state) return;
  const conf = [...allConfirmations(), ...state.outbox.flatMap((o) => (o.result?.replies || []).map((r) => ({ ...r, outboxRef: o.ref })))];
  const rows = allRows();
  let changed = false;
  for (const s of state.subs.filter((x) => x.status === "requested")) {
    const ids = state.outbox.filter((o) => o.subId === s.id && o.result?.messageId).map((o) => o.result.messageId);
    const svc = I.identify(s.raw || s.name);
    const domains = [...new Set([...(s.confirmDomains || []), ...(svc?.confirmFrom || []), ...(s.email ? [s.email.split("@")[1]] : [])].filter(Boolean))];
    const c = I.confirmationFor(s, conf, { messageIds: ids, domains });
    const after = s.cancelRequestedAt ? E.chargesAfter(s, rows, E.addPeriod(s.cancelRequestedAt, "weekly")) : [];
    if (c && c.kind === "confirmed" && !after.length) {
      s.status = "cancelled";
      s.cancelledAt = c.date > s.cancelRequestedAt ? c.date : s.cancelRequestedAt;
      s.cancelProof = { from: c.from, fromAddress: c.fromAddress, subject: c.subject, date: c.date };
      s.cancellationNote = `אומת: מייל אישור ביטול "${c.subject}" מ-${c.fromAddress || c.from} (${c.date}).`;
      const perYear = I.savings({ ...s, ...(liveOf(s) || {}) }, rows, today()).perYearILS;
      log(s.name, "הסוכן אימת ביטול" + (perYear ? ` · חיסכון צפוי ${fmt(perYear, "ILS")} בשנה` : ""));
      toast(`${s.name} בוטל ואומת במייל${perYear ? ` · חוסך ${fmt(perYear, "ILS")} בשנה` : ""}`);
      changed = true;
    } else if (c && (!s.reply || s.reply.subject !== c.subject)) {
      s.reply = { from: c.from, fromAddress: c.fromAddress, subject: c.subject, date: c.date, kind: c.kind, snippet: c.snippet || "" };
      log(s.name, "התקבלה תשובה מהספק (עדיין לא אישור ביטול)");
      changed = true;
    }
  }
  if (changed) save();
}

/** Verified savings across cancelled subscriptions. */
function savingsTotal() {
  const rows = allRows();
  let saved = 0, perYear = 0;
  for (const s of state.subs.filter((x) => x.status === "cancelled" && x.cancelledAt)) {
    const v = I.savings({ ...s, ...(liveOf(s) || {}), cancelledAt: s.cancelledAt }, rows, today());
    saved += v.savedILS;
    perYear += v.perYearILS;
  }
  return { saved: Math.round(saved * 100) / 100, perYear: Math.round(perYear * 100) / 100 };
}

function applyCancelResult(entry, res) {
  if (!state) return;
  const sub = state.subs.find((s) => s.id === entry.subId);
  entry.status = res.ok ? "sent" : "failed";
  const wasSent = entry.status === "sent";
  entry.result = { ok: !!res.ok, messageId: res.messageId || null, error: res.error || null, response: res.response || "", runUrl: res.runUrl || "", replies: res.replies || [], waitedUntil: res.waitedUntil || null };
  if (wasSent && res.ok) {
    cancelAgent();
    save();
    render();
    return;
  }
  if (sub) {
    if (res.ok) {
      sub.cancellationNote = `נשלח מ-${res.from || mailLabel(entry.slot)} אל ${entry.to} ב-${when(res.at)}. שרת הדואר אישר קבלה${res.messageId ? " (Message-ID: " + res.messageId + ")" : ""}. ממתין לאישור מהספק.`;
      log(sub.name, "בקשת ביטול נשלחה ואומתה ע״י שרת הדואר");
    } else {
      sub.status = sub.prevStatus && sub.prevStatus !== "requested" ? sub.prevStatus : "active";
      sub.cancellationNote = `השליחה נכשלה (${res.error || "שגיאה"}). לא נשלחה בקשה.`;
      log(sub.name, "שליחת בקשת ביטול נכשלה: " + (res.error || ""));
    }
  }
  toast(res.ok ? "בקשת הביטול נשלחה" : "שליחת בקשת הביטול נכשלה");
  save();
}

function resumeOutbox() {
  for (const e of state.outbox) if (e.status === "dispatched" && Date.now() - Date.parse(e.at) < 15 * 60 * 1000) watchCancel(e);
  for (const e of state.outbox) if (e.status === "dispatched" && Date.now() - Date.parse(e.at) >= 15 * 60 * 1000) checkOutboxOnce(e);
}
async function checkOutboxOnce(e) {
  try {
    const env = await gh().dataFile(`outbox/${e.ref}.enc.json`);
    if (env) applyCancelResult(e, await vault.openEnvelope(env, state.dataKey, "outbox"));
  } catch {}
}
const mailLabel = (slot) => state.mails.find((m) => m.slot === Number(slot))?.address || "תיבה " + slot;

// ------------------------------------------------------------------ pages
const titles = { setup: "הגדרה ראשונית", home: "המנויים שלי", subs: "מנויים", accounts: "כרטיסים ותיבות", cancel: "ביטולים ואימות", settings: "הגדרות ופרטיות" };

function render() {
  if (!state) return;
  document.querySelectorAll("#nav button").forEach((b) => b.classList.toggle("active", b.dataset.page === page));
  const views = { setup, home, subs, accounts, cancel: cancelPage, settings };
  $("#main").innerHTML = `<h1>${esc(titles[page])}</h1>` + views[page]();
  if (page === "subs") {
    const refresh = () => ($("#results").innerHTML = subList(filtered()));
    $("#search").oninput = (e) => ((search = e.target.value), refresh());
    $("#filter").onchange = (e) => ((filter = e.target.value), refresh());
  }
}
function go(p) {
  page = p;
  search = "";
  filter = "all";
  render();
  scrollTo(0, 0);
}

function setupSteps() {
  const steps = [
    [!!state.gh, "חיבור למאגר הפרטי בענן", "המאגר מריץ את הסנכרון בענן, בחינם, גם כשהטלפון כבוי."],
    [!!state.dataKey, "מפתח הצפנה לנתוני הסנכרון", "נוצר אוטומטית בטלפון ונשמר כסוד מוצפן במאגר."],
    [state.cards.length > 0, "הוספת כרטיסי אשראי (עד 10)", "פרטי הכניסה נשלחים מוצפנים ישירות לכספת הסודות של המאגר."],
    [state.mails.length > 0, "הוספת תיבות דואר (עד 10)", "בעזרת סיסמת אפליקציה. משמשת לזיהוי קבלות ולשליחת בקשות ביטול."],
    [!!state.lastSync, "סנכרון ראשון", "בדרך כלל 3–10 דקות."],
  ];
  return `<ol class="steps">${steps.map(([done, t, d]) => `<li class="${done ? "done" : ""}"><b>${esc(t)}</b><small>${esc(d)}</small></li>`).join("")}</ol>`;
}

function setup() {
  return (
    `<section class="panel">${setupSteps()}</section>` +
    (!state.gh || !state.dataKey
      ? `<section class="panel"><h2>חיבור המאגר הפרטי</h2>
        <p>הסנכרון רץ בחינם ב-GitLab. צריך רק חשבון GitLab מאומת וטוקן אחד. האפליקציה תקים את המאגר הפרטי לבד.</p>
        ${btn("חיבור ובדיקה", "connect", "", "primary")}</section>`
      : `<section class="panel"><h2>השלב הבא</h2><p>הוסף כרטיסים ותיבות דואר, ואז הפעל סנכרון.</p><div class="flex">${btn("לחשבונות ולתיבות", "accounts", "", "primary")}${state.cards.length || state.mails.length ? btn("סנכרן עכשיו", "sync") : ""}</div></section>`)
  );
}

function syncPanel() {
  const ls = state.lastSync;
  const r = running.sync;
  return `<section class="panel"><div class="flex"><h2 class="grow">סנכרון</h2>${r ? "" : btn("סנכרן עכשיו", "sync", "", "primary")}</div>
    ${r?.offline ? `<p class="notice warn">אין כרגע חיבור לאינטרנט בטלפון. הסנכרון ממשיך לרוץ בענן, והתצוגה תתעדכן כשהחיבור יחזור.</p>` : ""}${r ? (r.stages ? `<p>הסנכרון רץ. כך הוא מתקדם כרגע:</p>${stagesHtml(r.stages, true)}${r.tail ? `<details open><summary>מה כתוב עכשיו ביומן הריצה</summary><pre class="logtail" dir="ltr">${esc(r.tail)}</pre></details>` : ""}${r.jobUrl ? `<p><a href="${esc(safeUrl(r.jobUrl))}" target="_blank" rel="noopener">היומן המלא ב-GitLab</a></p>` : ""}` : `<p>הסנכרון ${r.status === "in_progress" ? "רץ ב-" + SVC() : r.status === "queued" ? "ממתין בתור ב-" + SVC() : "מופעל"}…</p><div class="progress"><i></i></div>`) : ""}
    ${!r && state.lastRunStages ? `<details><summary>שלבי הסנכרון האחרון</summary>${stagesHtml(state.lastRunStages, false)}</details>` : ""}
    ${syncError ? `<p class="notice bad">${esc(syncError)}${state.lastRunUrl ? ` <a href="${esc(safeUrl(state.lastRunUrl))}" target="_blank" rel="noopener">ליומן הריצה</a>` : ""}</p>` : ""}
    ${ls ? `<dl class="kv"><dt>עדכון אחרון</dt><dd>${esc(when(ls.at))}</dd><dt>כרטיסים</dt><dd>${ls.cardsOk}/${ls.cards} תקינים</dd><dt>תיבות דואר</dt><dd>${ls.mailsOk}/${ls.mails} תקינות</dd></dl>` : `<p class="muted">עדיין לא בוצע סנכרון. סנכרון אוטומטי רץ כל בוקר.</p>`}
    ${sync && (sync.cards.some((c) => !c.ok) || sync.mails.some((m) => m.ok === false)) ? `<p class="notice warn">יש חשבונות עם שגיאה. ${btn("לפרטים", "accounts", "", "ghost small")}</p>` : ""}
  </section>`;
}

function alerts() {
  const rows = allRows();
  const out = [];
  for (const s of state.subs.filter((s) => (s.status === "requested" || s.status === "cancelled") && (s.cancelRequestedAt || s.cancelledAt))) {
    const since = s.cancelledAt || s.cancelRequestedAt;
    const after = E.chargesAfter(s, rows, E.addPeriod(since, "weekly"));
    if (after.length) out.push(`<p class="notice bad"><b>${esc(s.name)}</b>: נמצא חיוב אחרי בקשת הביטול — ${after.map((t) => esc(t.date + " " + fmt(t.amount, t.currency))).join(", ")}</p>`);
  }
  return out.join("");
}

function home() {
  const a = active();
  const c = candidates();
  const next = a.filter((s) => s.next && s.next >= today()).sort((x, y) => x.next.localeCompare(y.next));
  return (
    (!state.gh || !state.dataKey ? `<p class="notice warn">ההגדרה לא הושלמה. ${btn("להמשך הגדרה", "setup", "", "primary small")}</p>` : "") +
    codeUpdatePanel() +
    verifyPanel() +
    `<div class="hero"><div class="flex"><span class="grow">עלות חודשית משוערת</span>${btn("פירוט", "subs")}</div><strong>${esc(sum(a))}</strong>
      <div class="stats"><span><b>${a.length}</b>במעקב</span><span><b>${c.length}</b>לבדיקה</span><span><b>${state.subs.filter((s) => s.status === "requested").length}</b>בתהליך ביטול</span></div></div>` +
    alerts() +
    (c.length ? `<section class="panel"><div class="flex"><h2 class="grow">זוהו ${c.length} מנויים אפשריים</h2>${btn("לבדיקה", "subs", "", "primary small")}</div><p class="muted">זיהוי אוטומטי אינו הוכחה למנוי פעיל — אשר או דחה כל אחד.</p></section>` : "") +
    (state.gh && state.dataKey ? syncPanel() : "") +
    `<section class="panel"><h2>חיובים קרובים</h2>${next.length ? subList(next.slice(0, 5)) : empty("אין חיובים מתוזמנים", "מועדי החיוב של מנויים מאושרים יופיעו כאן.")}</section>`
  );
}

const filtered = () => state.subs.filter((s) => (filter === "all" || s.status === filter) && E.norm(s.name).includes(E.norm(search)));
const cardLabel = (slot) => state.cards.find((c) => c.slot === Number(slot))?.label;

/** The subscription's current statement data: charges, ILS actually charged, real service. */
function liveOf(s) {
  if (!sync || !s.key) return null;
  for (const g of I.perCard(sync.cards, { today: today() }))
    if (String(g.slot) === String(s.card) && (!s.account || g.account === s.account)) {
      const hit = g.subs.find((x) => x.key === s.key && x.currency === s.currency);
      if (hit) return hit;
    }
  return null;
}
const safeUrl = (u) => (/^https:\/\/[^\s"'<>]+$/i.test(String(u || "")) ? String(u) : "");
const ils = (n) => (n == null ? "—" : fmt(n, "ILS"));
const cardName = (slot, account) => (cardLabel(slot) || "כרטיס " + slot) + (account ? " •••• " + account : "");

function paysHtml(s) {
  const live = liveOf(s) || s;
  const svc = live.service || (s.raw ? I.identify(s.raw) : null);
  const rec = svc?.ambiguous && sync ? I.receiptFor(live, sync.mails.flatMap((m) => m.receipts || [])) : null;
  const ch = (live.charges || []).slice(0, 8);
  return `<section class="pays"><h3>על מה אתה משלם בפועל</h3>
    <dl class="kv">
      <dt>השירות</dt><dd>${esc(svc ? (svc.ambiguous ? svc.name + " (חיוב דרך " + (svc.via || svc.name) + ")" : svc.name) : s.name)}${svc?.category ? ` <span class="tag">${esc(svc.category)}</span>` : ""}</dd>
      ${rec ? `<dt>המוצר לפי הקבלה במייל</dt><dd>${esc(rec.from)} · "${esc(rec.subject)}" (${esc(rec.date)})</dd>` : ""}
      <dt>כך זה כתוב בדף החיובים</dt><dd dir="ltr">${esc(live.raw || s.raw || s.name)}</dd>
      <dt>כרטיס</dt><dd>${esc(s.card ? cardName(s.card, s.account) : "לא משויך")}</dd>
      <dt>חיוב אחרון בפועל</dt><dd>${esc(ils(live.chargedILS))}${live.currency && live.currency !== "ILS" ? ` <small>(${esc(fmt(live.amount, live.currency))} במקור)</small>` : ""}</dd>
      <dt>עלות לחודש</dt><dd>${esc(ils(live.monthlyILS))}</dd><dt>עלות לשנה</dt><dd><b>${esc(ils(live.yearlyILS))}</b></dd>
    </dl>
    ${live.priceChange ? `<p class="notice warn">המחיר השתנה ב-${esc(dd(live.priceChange.date))}: ${esc(fmt(live.priceChange.from, live.priceChange.currency))} ← ${esc(fmt(live.priceChange.to, live.priceChange.currency))}</p>` : ""}
    ${ch.length ? `<table class="charges"><thead><tr><th>תאריך</th><th>הטקסט בחיוב</th><th>בפועל</th></tr></thead><tbody>${ch.map((t) => `<tr><td>${esc(dd(t.date))}</td><td dir="ltr">${esc(t.raw)}</td><td>${esc(t.charged != null ? fmt(t.charged, "ILS") : fmt(t.amount, t.currency))}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">אין עדיין חיובים מהכרטיס עבור הרשומה הזו.</p>`}
  </section>`;
}

/** Subscriptions grouped by physical card, with the monthly total actually charged on each. */
function byCardPanel() {
  if (!sync) return "";
  const groups = I.perCard(sync.cards, { today: today() }).filter((g) => g.subs.length);
  if (!groups.length) return "";
  const dup = I.duplicates(groups);
  return `<section class="panel"><h2>לפי כרטיס וחשבון</h2><p class="muted">חיובים חוזרים שזוהו בכל כרטיס בנפרד, בסכום שחויב בפועל בשקלים.</p>
    ${dup.map((list) => `<p class="notice bad">אותו שירות מחויב ביותר מכרטיס אחד: <b>${esc(list[0].name)}</b> — ${list.map((x) => esc(cardName(x.card, x.account))).join(" + ")}</p>`).join("")}
    ${groups
      .map((g) => {
        const total = g.subs.reduce((a, x) => a + (x.monthlyILS || 0), 0);
        return `<div class="cardgroup"><div class="flex"><b class="grow">${esc(g.label)}${g.account ? " •••• " + esc(g.account) : ""}</b><span class="money">${esc(fmt(total, "ILS"))} לחודש</span></div>
          ${g.subs.map((x) => `<div class="row"><div class="grow"><b>${esc(x.name)}</b><small dir="ltr">${esc(x.raw)}</small><small>${esc(periods[x.period])} · אחרון ${esc(dd(x.lastCharge))}${x.priceChange ? " · המחיר השתנה" : ""}</small></div><span class="money">${esc(ils(x.chargedILS))}</span></div>`).join("")}</div>`;
      })
      .join("")}</section>`;
}

function notSubNote(s) {
  if (!s.raw && !s.name) return "";
  const k = I.classify({ merchant: s.raw || s.name, desc: s.desc, memo: s.memo });
  return k.kind === "excluded" ? `<small class="error">נראה שזה לא מנוי: ${esc(k.reason)}. אפשר למחוק את הרשומה בפרטי המנוי.</small>` : "";
}
function subList(items) {
  if (!items.length) return empty("אין מנויים להצגה");
  return items
    .map(
      (s) => `<div class="row"><div class="grow"><b>${esc(s.name)}</b><small>${esc(periods[s.period] || "")} · הבא: ${esc(dd(s.next) || "לא ידוע")}${s.card ? " · " + esc(cardLabel(s.card) || "כרטיס " + s.card) : ""}</small>${notSubNote(s)}</div>
      <span class="money">${esc(fmt(s.amount, s.currency))}</span>${tag(s)}
      <div class="flex">${btn("פרטים", "edit", s.id, "ghost small")}${s.status === "cancelled" ? "" : btn(s.status === "requested" ? "מעקב ביטול" : "ביטול", "startcancel", s.id, "danger small")}</div></div>`,
    )
    .join("");
}

/** Recurring debits that are NOT subscriptions (card bills, loans, transfers…), with the reason. */
function excludedList() {
  if (!sync) return [];
  return I.perCard(sync.cards, { today: today() }).flatMap((g) => (g.excluded || []).map((x) => ({ ...x, where: g.label + (g.account ? " •••• " + g.account : ""), company: g.company })));
}

function candidateList() {
  const c = candidates();
  window.__cands = c;
  const row = (x, i) => `<div class="row"><div class="grow"><b>${esc(x.name)}</b>${x.service?.category || x.category === "bill" ? `<span class="tag">${esc(x.category === "bill" ? "הוראת קבע / חשבון" : x.service.category)}</span>` : ""}
      <small>${esc(x.source)} · ${esc(dd(x.evidence))} · ביטחון ${esc(x.confidence)}${x.service?.via ? " · חיוב דרך " + esc(x.service.via) : ""}</small>
      ${x.raw ? `<small>כתוב בחיוב: <span dir="ltr">${esc(x.raw)}</span>${x.desc && x.desc !== x.raw ? ` · <span dir="auto">${esc(x.desc)}</span>` : ""}</small>` : ""}
      ${x.memo ? `<small dir="auto">${esc(x.memo.slice(0, 120))}</small>` : ""}</div>
      <span class="money">${esc(x.chargedILS != null ? fmt(x.chargedILS, "ILS") : fmt(x.amount, x.currency))} / ${esc(periods[x.period])}</span>
      <div class="flex">${btn("זה מנוי", "accept", i, "primary small")}${btn("לא מנוי", "dismiss", i, "ghost small")}</div></div>`;
  const subsC = c.map((x, i) => [x, i]).filter(([x]) => x.kind !== "bill");
  const bills = c.map((x, i) => [x, i]).filter(([x]) => x.kind === "bill");
  const ex = excludedList();
  const calMissing = ex.some((x) => x.category === "card") && !state.cards.some((k) => k.company !== "hapoalim" && COMPANIES[k.company]?.kind === "card" && sync.cards.find((r) => r.slot === k.slot)?.ok);
  if (!c.length && !ex.length) return "";
  return (
    (subsC.length ? `<section class="panel"><h2>מנויים שזוהו (${subsC.length})</h2><p class="muted">חיובים שחוזרים באותו סכום ובאותו מרווח זמן. השירות האמיתי מזוהה מהקטלוג. אשר רק מה שאתה מזהה.</p>${subsC.map(([x, i]) => row(x, i)).join("")}</section>` : "") +
    (bills.length ? `<section class="panel"><h2>הוראות קבע וחשבונות קבועים (${bills.length})</h2><p class="muted">ביטוח, חשמל, ארנונה, גנים וכדומה. חיובים קבועים שאינם מנוי דיגיטלי.</p>${bills.map(([x, i]) => row(x, i)).join("")}</section>` : "") +
    (ex.length
      ? `<section class="panel"><details><summary><b>לא נחשבו מנויים (${ex.length})</b> · למה</summary>
        ${calMissing ? `<p class="notice warn">בחשבון הבנק יש חיוב חודשי של כרטיס אשראי. המנויים עצמם (Netflix, Spotify וכו') מופיעים רק בפירוט של הכרטיס. חבר את חברת הכרטיס (למשל כאל) כדי לראות על מה אתה משלם בפועל. ${btn("חיבור כאל", "pickco", "visaCal", "primary small")}</p>` : ""}
        ${ex.map((x) => `<div class="row"><div class="grow"><b dir="auto">${esc(x.raw)}</b><small>${esc(x.reason)} · ${esc(x.where)}</small></div><span class="money">${esc(fmt(x.chargedILS ?? x.amount, x.chargedILS != null ? "ILS" : x.currency))}</span></div>`).join("")}</details></section>`
      : "")
  );
}

function subs() {
  return (
    byCardPanel() +
    candidateList() +
    `<section class="panel"><div class="filters"><input id="search" placeholder="חיפוש…" value="${esc(search)}" aria-label="חיפוש"><select id="filter" aria-label="סינון"><option value="all">הכול</option>${Object.entries(statusLabel)
      .filter(([k]) => k !== "candidate")
      .map(([k, v]) => `<option value="${k}" ${filter === k ? "selected" : ""}>${v}</option>`)
      .join("")}</select></div>
      <div id="results">${subList(filtered())}</div><div class="flex">${btn("＋ מנוי ידני", "new", "", "secondary")}</div></section>`
  );
}

/** Live verification of a just-saved account: real login (with the company's SMS code when it asks) → verified / failed. */
let verifying = null;
function verifyPanel() {
  const v = verifying;
  if (!v) return "";
  const card = state.cards.find((c) => c.slot === v.slot);
  if (!card) return "";
  const name = COMPANIES[card.company]?.name || card.label;
  const steps = [
    ["start", `מתחבר לאתר של ${name} בענן`],
    ...(v.sms ? [["code", `${name} שולחת לך קוד SMS · הזן אותו בחלון שנפתח`]] : []),
    ["done", "כניסה אמיתית לחשבון ושליפת החיובים"],
  ];
  const order = ["start", "code", "done"];
  const at = order.indexOf(v.phase === "ok" || v.phase === "fail" ? "done" : v.phase);
  const body =
    v.phase === "ok"
      ? `<p class="notice ok"><b>החיבור ל${esc(name)} אומת${v.by === "sms" ? " בקוד SMS שכאל שלחה לך" : ""}.</b> נכנסנו לחשבון באמת ונשלפו ${v.count} חיובים${v.cards ? " מ-" + v.cards + " כרטיסים" : ""}.</p>`
      : v.phase === "fail"
        ? `<p class="notice bad"><b>האימות נכשל.</b> ${esc(v.msg || "")}</p>${v.diag ? diagHtml({ diag: v.diag }) : ""}<div class="flex">${btn("שליחת קוד חדש ואימות מחדש", "verifycard", v.slot, "primary small")}${btn("עדכון פרטים", "editcard", v.slot, "ghost small")}</div>`
        : `<ol class="stages">${steps.map(([k, l], i) => `<li class="${order.indexOf(k) === at ? (k === "code" ? "otp cur" : "cur") : ""}"><span class="ico">${order.indexOf(k) < at ? "✓" : order.indexOf(k) === at ? "●" : "○"}</span>${esc(l)}</li>`).join("")}</ol>
           <small class="muted">החשבון יסומן "מאומת" רק אחרי שהכניסה עם הקוד תצליח.</small>`;
  return `<section class="panel" id="verifyPanel"><div class="flex"><h2 class="grow">אימות החיבור · ${esc(card.label)}</h2>${v.phase === "ok" || v.phase === "fail" ? btn("סגירה", "verifyclose", "", "ghost small") : ""}</div>${body}</section>`;
}
async function verifyCard(slot) {
  const card = state.cards.find((c) => c.slot === slot);
  if (!card || !isGL()) return syncNow({ only: "card:" + slot });
  verifying = { slot, phase: "start", sms: card.company === "visaCal" && card.method === "quick", since: Date.now() };
  render();
  await syncNow({ only: "card:" + slot });
  const r = sync?.cards.find((c) => c.slot === slot);
  if (!verifying || verifying.slot !== slot) return;
  const fresh = r && Date.parse(r.checkedAt) >= verifying.since - 60 * 1000;
  if (fresh && r.ok) {
    verifying = { ...verifying, phase: "ok", by: r.verifiedBy, count: r.txns.length, cards: (r.accounts || []).length };
    log(card.label, r.verifiedBy === "sms" ? "החיבור אומת בכניסה אמיתית עם קוד SMS" : "החיבור אומת בכניסה אמיתית");
  } else {
    const msg = !fresh ? syncError || "הבדיקה לא הסתיימה. נסה שוב." : (verifying.sms && r.errorType === "INVALID_PASSWORD" ? "כאל לא קיבלה את תעודת הזהות או את 4 הספרות ולא שלחה קוד." + (r.calSaid ? ` כאל השיבה: "${r.calSaid}".` : "") + " בדוק שהספרות הן של כרטיס פעיל שלך בכאל (כמו שאתה מזין באפליקציה של כאל)." : CARD_ERRORS[r.errorType]) || "שגיאה: " + (r.errorMessage || r.errorType);
    verifying = { ...verifying, phase: "fail", msg, diag: fresh ? r.diag : null };
    log(card.label, "האימות נכשל: " + msg);
  }
  await save();
  render();
}

function diagHtml(r) {
  if (!r?.diag?.length) return "";
  const text = r.diag.join("\n");
  return `<details class="diag"><summary>פרטים טכניים לאבחון (בלי מידע אישי)</summary><pre dir="ltr">${esc(text)}</pre></details>`;
}
function cardStatus(card) {
  const r = sync?.cards.find((c) => c.slot === card.slot);
  const quick = card.company === "visaCal" && card.method === "quick";
  if (!r || (card.addedAt && Date.parse(r.checkedAt) < Date.parse(card.addedAt) && !r.skipped))
    return `<span class="tag warn">ממתין לאימות</span><small>${quick ? "יאומת כשכאל תשלח לך קוד SMS ותזין אותו באפליקציה" : "יאומת בכניסה האמיתית הראשונה שתצליח"}</small>`;
  if (r.ok) return `<span class="tag ok">${r.verifiedBy === "sms" ? "אומת בקוד SMS" : "מחובר ומאומת"}</span><small>נבדק ${esc(when(r.checkedAt))} · ${r.txns.length} חיובים ב-13 חודשים${r.needsManual ? " · בסנכרון היומי האוטומטי לא נבדק (צריך קוד SMS): לחץ \"סנכרון\"" : ""}</small>`;
  if (r.errorType === "NEEDS_MANUAL") return `<span class="tag warn">ממתין לאימות</span><small>לחץ "סנכרון" ליד החשבון והזן את קוד ה-SMS מכאל</small>`;
  const unknownPage = /UNKNOWN_ERROR/.test(r.errorMessage || "");
  const msg = CARD_ERRORS[r.errorType] || (unknownPage ? (card.company === "visaCal" && card.method !== "quick" ? "אחרי הכניסה האתר הציג מסך לא מוכר (לרוב בקשת קוד SMS או שינוי בממשק). בכאל מומלץ לעבור לכניסה עם תעודת זהות + 4 ספרות + קוד SMS: עדכון פרטים." : "אחרי הכניסה האתר הציג מסך לא מוכר. ביומן הריצה מופיע תיאור המסך (שורות cal-diag) לאבחון.") : "שגיאה: " + (r.errorMessage || r.errorType));
  const said = r.calSaid ? `<small class="error">כאל השיבה: "${esc(r.calSaid)}"</small>` : "";
  return `<span class="tag bad">שגיאה</span><small class="error">${esc(quick && r.errorType === "INVALID_PASSWORD" ? "כאל לא קיבלה את תעודת הזהות / 4 הספרות ולכן לא שלחה קוד." : msg)}${r.skipped ? " · מושהה בסנכרון האוטומטי. לחיצה על \"סנכרון\" מנסה שוב ושולחת קוד." : ""}</small>${said}${diagHtml(r)}${r.txns?.length ? `<small>מוצגים נתונים קודמים${r.lastOkAt ? " מ-" + esc(when(r.lastOkAt)) : ""}</small>` : ""}`;
}
function mailStatus(m) {
  const r = sync?.mails.find((x) => x.slot === m.slot);
  if (!r) return `<span class="tag warn">עדיין לא אומת</span><small>יאומת בבדיקה הראשונה שתצליח להיכנס לחשבון</small>`;
  if (r.ok !== false) return `<span class="tag ok">מחובר ומאומת</span><small>נבדק ${esc(when(r.checkedAt))} · ${r.scanned} הודעות רלוונטיות · ${r.receipts.length} קבלות</small>`;
  return `<span class="tag bad">שגיאה</span><small class="error">${esc(MAIL_ERRORS[r.error] || r.error)}</small>`;
}
function targetName(only) {
  const [k, n] = String(only).split(":");
  const x = k === "card" ? state.cards.find((c) => c.slot === Number(n)) : state.mails.find((m) => m.slot === Number(n));
  return x ? x.label || x.address : only;
}
/** A sync button for one connection: only that account is checked, the rest keep their last data. */
function syncBtn(target) {
  const busy = running.sync && running.sync.only === target;
  if (busy) return `<button type="button" class="secondary small" disabled>מסתנכרן…</button>`;
  return `<button type="button" class="secondary small" data-action="syncone" data-id="${esc(target)}" ${running.sync ? "disabled" : ""}>סנכרון</button>`;
}
function accounts() {
  if (!state.gh || !state.dataKey) return `<p class="notice warn">קודם יש לחבר את המאגר הפרטי. ${btn("להגדרה", "setup", "", "primary small")}</p>`;
  return (
    verifyPanel() +
    `<section class="panel"><div class="flex"><h2 class="grow">בנקים וכרטיסי אשראי</h2><span class="tag">${state.cards.length}/10</span></div>
      <p class="muted">חיבור דרך אתר חברת האשראי עם הספרייה הפתוחה israeli-bank-scrapers. הפרטים נשמרים מוצפנים בכספת הסודות של המאגר בלבד — לא בטלפון ולא בקבצים.</p>
      ${state.cards.map((c) => `<div class="row"><div class="grow"><b>${esc(c.label)}</b><small>${esc(COMPANIES[c.company]?.name || c.company)}${c.hint ? " · " + esc(c.hint) : ""}</small>${cardStatus(c)}</div><div class="flex">${syncBtn("card:" + c.slot)}${btn("עדכון פרטים", "editcard", c.slot, "ghost small")}${btn("הסרה", "rmcard", c.slot, "danger small")}</div></div>`).join("") || empty("לא חוברו כרטיסים")}
      ${state.cards.length < MAX_SLOTS ? btn("＋ חיבור בנק / כרטיס אשראי", "addcard", "", "primary") : ""}</section>` +
    `<section class="panel"><div class="flex"><h2 class="grow">תיבות דואר</h2><span class="tag">${state.mails.length}/10</span></div>
      <p class="muted">חיבור באמצעות סיסמת אפליקציה (לא הסיסמה הרגילה). משמש לזיהוי קבלות מנוי, לאיתור אישורי ביטול ולשליחת בקשות ביטול מהכתובת שלך.</p>
      ${state.mails.map((m) => `<div class="row"><div class="grow"><b>${esc(m.address)}</b><small>${esc(MAIL_PROVIDERS[m.provider]?.name || "")}</small>${mailStatus(m)}</div><div class="flex">${syncBtn("mail:" + m.slot)}${btn("עדכון סיסמה", "editmail", m.slot, "ghost small")}${btn("הסרה", "rmmail", m.slot, "danger small")}</div></div>`).join("") || empty("לא חוברו תיבות")}
      ${state.mails.length < MAX_SLOTS ? btn("＋ חיבור תיבת דואר", "addmail", "", "primary") : ""}</section>` +
    syncPanel()
  );
}

function cancelPage() {
  const list = state.subs.filter((s) => s.status === "requested" || s.status === "cancelled");
  const conf = allConfirmations();
  const rows = allRows();
  return (
    alerts() +
    (() => {
      const t = savingsTotal();
      return state.subs.some((x) => x.status === "cancelled")
        ? `<div class="hero"><span>חסכת עד היום (חיובים שלא ירדו, מאומת מול הכרטיס)</span><strong>${esc(fmt(t.saved, "ILS"))}</strong><div class="stats"><span><b>${esc(fmt(t.perYear, "ILS"))}</b>חיסכון צפוי בשנה</span><span><b>${state.subs.filter((x) => x.status === "cancelled").length}</b>בוטלו</span></div></div>`
        : "";
    })() +
    `<section class="panel"><h2>מעקב ואימות ביטולים</h2>
     <p class="muted">מנוי מסומן "בוטל" רק כשיש אישור. המערכת בודקת בכל סנכרון: האם הגיע מייל אישור ביטול, והאם עדיין יורד חיוב.</p>
     ${list.length ? list.map((s) => {
       const found = E.confirmationsFor(s, conf, s.cancelRequestedAt);
       const after = s.cancelRequestedAt ? E.chargesAfter(s, rows, E.addPeriod(s.cancelRequestedAt, "weekly")) : [];
       return `<div class="row"><div class="grow"><b>${esc(s.name)}</b> ${tag(s)}<small>${esc(s.cancellationNote || "")}</small>
         ${s.cancelProof ? `<p class="notice ok">אומת: "${esc(s.cancelProof.subject)}" מ-${esc(s.cancelProof.fromAddress || s.cancelProof.from)} (${esc(s.cancelProof.date)})</p>` : found.length && s.status === "requested" ? `<p class="notice">נמצא מייל בנושא ביטול: "${esc(found[0].subject)}" (${esc(found[0].date)}) — הסוכן בודק אם זה אישור</p>` : ""}
         ${s.status === "requested" && s.reply ? `<p class="notice warn">תשובה מהספק (לא אישור ביטול): "${esc(s.reply.subject)}" (${esc(s.reply.date)})${s.reply.snippet ? `<br><small>${esc(s.reply.snippet.slice(0, 240))}</small>` : ""}</p>` : ""}
         ${s.status === "cancelled" ? (() => { const v = I.savings({ ...s, ...(liveOf(s) || {}) }, rows, today()); return `<small>חיסכון מאומת: ${esc(fmt(v.savedILS, "ILS"))} (${v.missed.length} חיובים שלא ירדו) · צפוי ${esc(fmt(v.perYearILS, "ILS"))} בשנה</small>`; })() : ""}
         ${after.length ? `<p class="notice bad">חיוב אחרי בקשת הביטול: ${after.map((t) => esc(t.date + " " + fmt(t.amount, t.currency))).join(", ")}</p>` : ""}
         ${s.status === "requested" && !after.length && !s.reply ? `<small>הסוכן ממתין לאישור מהספק: סורק את תיבת הדואר בכל סנכרון ובבדיקת מיילים. ${btn("בדוק מיילים עכשיו", "mailcheck", "", "ghost small")}</small>` : ""}
         </div><div class="flex">${s.status === "requested" ? btn("המשך ביטול", "startcancel", s.id, "secondary small") + btn("סימון כבוטל", "markcancelled", s.id, "primary small") : btn("פרטים", "edit", s.id, "ghost small")}</div></div>`;
     }).join("") : empty("אין ביטולים בתהליך", "בחר מנוי ולחץ ״ביטול״.")}</section>` +
    `<section class="panel"><h2>בקשות שנשלחו</h2>${state.outbox.length ? state.outbox.slice(0, 20).map((o) => `<div class="row"><div class="grow"><b>${esc(o.service)}</b><small>${esc(when(o.at))} · אל ${esc(o.to)} · מ-${esc(mailLabel(o.slot))}</small>${o.result?.messageId ? `<small>Message-ID: ${esc(o.result.messageId)}</small>` : ""}</div><span class="tag ${o.status === "sent" ? "ok" : o.status === "failed" ? "bad" : "warn"}">${o.status === "sent" ? "נשלח ואומת" : o.status === "failed" ? "נכשל" : "בשליחה…"}</span></div>`).join("") : empty("לא נשלחו בקשות")}</section>` +
    `<section class="panel"><h2>יומן פעילות</h2>${state.logs.slice(0, 40).map((x) => `<div class="row"><div class="grow"><b>${esc(x.name)}</b><small>${esc(x.action)}</small></div><small>${esc(when(x.time))}</small></div>`).join("") || empty("אין פעולות")}</section>`
  );
}

let tokenInfo = null, tokenInfoAt = 0;
function loadTokenInfo() {
  if (!isGL() || Date.now() - tokenInfoAt < 5 * 60 * 1000) return;
  tokenInfoAt = Date.now();
  gh().tokenInfo().then((t) => {
    tokenInfo = t;
    if (page === "settings") render();
  }).catch(() => {});
}

function settings() {
  const lockMin = Number(state.settings?.lockMin) || 5;
  const t = tokenInfo;
  const days = t?.expires_at ? Math.round((Date.parse(t.expires_at) - Date.now()) / 86400000) : null;
  if (state.gh) loadTokenInfo();
  return (
    codeUpdatePanel() +
    `<section class="panel"><h2>אבטחת הכספת בטלפון</h2>
      <p class="muted">כל מה שבטלפון (הטוקן, מפתח ההצפנה, המנויים) שמור מוצפן בסיסמת הכספת. בלי הסיסמה אין דרך לפתוח אותו.</p>
      <label>נעילה אוטומטית אחרי חוסר פעילות</label>
      <div class="seg">${[1, 5, 15, 30].map((m) => `<button type="button" class="${m === lockMin ? "on" : ""}" data-action="setlock" data-id="${m}">${m} דק׳</button>`).join("")}</div>
      <small>וגם כשהאפליקציה ברקע יותר מדקה. סנכרון שרץ ממשיך בענן גם כשהכספת נעולה ומוצג שוב אחרי פתיחה.</small>
      <div class="flex">${btn("נעילה עכשיו", "lock", "", "primary")}${btn("החלפת סיסמת כספת", "changepass", "", "ghost")}</div></section>` +
    `<section class="panel"><h2>חיבור לענן (${state.gh ? SVC() : "לא מחובר"})</h2>${
      state.gh
        ? `<dl class="kv"><dt>מאגר</dt><dd dir="ltr">${esc(state.gh.owner + "/" + state.gh.repo)}</dd><dt>ענף</dt><dd dir="ltr">${esc(state.gh.branch)}</dd>
          ${isGL() ? `<dt>גרסת קוד הסנכרון</dt><dd dir="ltr">${esc(state.gh.bundle || "—")}</dd>
          <dt>הטוקן</dt><dd>${t ? `${esc(t.name || "")} · הרשאות: <span dir="ltr">${esc((t.scopes || []).join(", "))}</span> · ${days != null ? `בתוקף עוד ${days} ימים` : "ללא תאריך תפוגה"}` : "נבדק…"}</dd>` : ""}</dl>
          ${days != null && days < 30 ? `<p class="notice warn">תוקף הטוקן מסתיים בעוד ${days} ימים. צור טוקן חדש והחלף אותו כאן לפני כן.</p>` : ""}
          <p class="muted">הטוקן מאפשר גישה מלאה לחשבון ה-GitLab, ולכן גם לפרטי ההתחברות לבנקים שבמאגר. אם הטלפון אבד או שהטוקן נחשף: בטל אותו מיד.</p>`
        : `<p>לא מחובר</p>`
    }
      <div class="flex">${btn(state.gh ? "החלפת טוקן / מאגר" : "חיבור", "connect")}${isGL() ? btn("ביטול הטוקן ב-GitLab", "revoketoken", "", "danger") : ""}</div></section>` +
    (state.gh && state.dataKey
      ? `<section class="panel"><h2>הצפנת נתוני הסנכרון</h2><p class="muted">התוצאות מהבנקים ומהמייל נשמרות בענן רק מוצפנות (AES-256-GCM) במפתח שנמצא בכספת שלך ובמשתנה מוסתר במאגר.</p>${btn("החלפת מפתח הצפנה", "rotatekey", "", "ghost")}</section>`
      : "") +
    `<section class="panel"><h2>פרטים לבקשות ביטול</h2><p class="muted">השם שיופיע במייל הביטול כדי שהספק יזהה אותך. נשלח לענן מוצפן.</p>${btn("עריכה", "profile", "", "ghost")}</section>` +
    `<section class="panel"><h2>גיבוי</h2><div class="flex">${btn("גיבוי מנויים (ללא סודות)", "export", "", "ghost")}${btn("ייבוא מהגרסה הקודמת", "import", "", "ghost")}</div></section>` +
    `<section class="panel"><details><summary><b>מה נשמר איפה</b></summary>
      <dl class="kv"><dt>בטלפון</dt><dd>כספת מוצפנת בלבד: טוקן, מפתח הצפנה, מנויים, יומן.</dd>
      <dt>משתני המאגר (מוסתרים)</dt><dd>פרטי הכניסה לבנקים ולמייל, מפתח ההצפנה, עותק הטוקן לשמירת התוצאות.</dd>
      <dt>ענף data במאגר</dt><dd>קבצים מוצפנים בלבד: תוצאות סנכרון, קבלות שליחה, בקשת קוד SMS.</dd>
      <dt>יומן הריצה ב-GitLab</dt><dd>שלבים ותוצאות. סיסמאות, תעודות זהות וטוקנים מוסתרים ב-[MASKED].</dd></dl></details></section>` +
    `<section class="panel"><h2>אזור מסוכן</h2><div class="flex">${state.gh ? btn("מחיקת כל הסודות מ-" + SVC(), "wipesecrets", "", "danger") : ""}${btn("מחיקת הכספת מהמכשיר", "wipe", "", "danger")}</div></section>` +
    `<p class="muted">Subvault 3.7.1 · <a href="LICENSE.txt" target="_blank" rel="noopener">רישיון</a> · <a href="THIRD_PARTY_NOTICES.txt" target="_blank" rel="noopener">רכיבי צד שלישי</a></p>`
  );
}

function changePassDialog() {
  open(
    "החלפת סיסמת כספת",
    `<label for="old">הסיסמה הנוכחית</label><input id="old" name="old" type="password" required autocomplete="current-password">
     <label for="new1">סיסמה חדשה (12 תווים לפחות)</label><input id="new1" name="new1" type="password" required minlength="12" autocomplete="new-password">
     <label for="new2">שוב הסיסמה החדשה</label><input id="new2" name="new2" type="password" required minlength="12" autocomplete="new-password">
     <small>מומלץ משפט של כמה מילים. אין דרך לשחזר סיסמה שנשכחה.</small>`,
    submitBtn("החלפה"),
    async (d) => {
      const n1 = String(d.get("new1")), n2 = String(d.get("new2"));
      if (n1 !== n2) throw new Error("שתי הסיסמאות החדשות לא זהות");
      if (n1 === String(d.get("old"))) throw new Error("הסיסמה החדשה זהה לנוכחית");
      await vault.changePass(String(d.get("old")), n1, state);
      log("כספת", "סיסמת הכספת הוחלפה");
      await save();
      close();
      toast("סיסמת הכספת הוחלפה");
    },
  );
}

// ------------------------------------------------------------------ dialogs
function connectDialog() {
  open(
    "חיבור GitLab (חינם)",
    `<ol class="steps">
       <li><b>חשבון GitLab מאומת</b><small>נרשמים ב-gitlab.com ומשלימים אימות זהות (בדרך כלל קוד SMS). בלי האימות GitLab לא מריצים את הסנכרון.</small></li>
       <li><b>טוקן</b><small>בכפתור למטה: Token name: subvault · Expiration date: הכי רחוק שמותר · Scopes: לסמן רק <b dir="ltr">api</b> · Create. מעתיקים את הטוקן (מתחיל ב-glpat-).</small></li>
       <li><b>הקמה אוטומטית</b><small>מדביקים כאן. האפליקציה יוצרת מאגר פרטי בשם subvault, מעלה אליו את קוד הסנכרון, שומרת את מפתח ההצפנה וקובעת סנכרון יומי.</small></li>
     </ol>
     <a class="btn ghost" href="https://gitlab.com/-/user_settings/personal_access_tokens?name=subvault&scopes=api" target="_blank" rel="noopener">יצירת טוקן ב-GitLab</a>
     <label for="token">הטוקן (glpat-…)</label><input id="token" name="token" type="password" dir="ltr" required autocomplete="off" spellcheck="false">
     <p class="muted">הטוקן נשמר רק בכספת המוצפנת בטלפון, ובמאגר הפרטי כמשתנה מוסתר (כדי שהסנכרון יוכל לשמור את התוצאות המוצפנות). לא להדביק אותו בשום מקום אחר.</p>
     <p class="muted">יש לך מאגר GitHub פעיל? ${btn("חיבור ל-GitHub במקום", "connectgh", "", "ghost small")}</p>`,
    submitBtn("הקמה וחיבור"),
    async (d) => {
      const token = d.get("token").trim();
      if (!/^[A-Za-z0-9_.:-]{20,}$/.test(token)) throw new Error("הטוקן לא נראה תקין. העתק אותו שוב מ-GitLab.");
      const r = await fetch("./gitlab-bundle.json", { cache: "no-store" });
      if (!r.ok) throw new Error("לא ניתן לטעון את קוד הסנכרון. בדוק חיבור לאינטרנט.");
      const bundle = await r.json();
      const cfg = await bootstrap(token, bundle, (t) => ($("#formError").textContent = t));
      const g = { provider: "gitlab", token, owner: cfg.owner, repo: cfg.repo, projectId: cfg.projectId, branch: cfg.branch, webUrl: cfg.webUrl, bundle: bundle.version };
      const c = glClient(g);
      $("#formError").textContent = "שומר מפתח הצפנה…";
      const secrets = await c.secretNames();
      const switched = state.gh?.provider !== "gitlab";
      state.gh = g;
      if (switched || !state.dataKey || !secrets.includes("SV_DATA_KEY")) {
        const k = vault.newDataKey();
        await c.putSecret("SV_DATA_KEY", k);
        state.dataKey = k;
        log("GitLab", "נוצר מפתח הצפנה לנתוני הסנכרון");
      }
      // reconcile slots with what actually exists in the new project (moving from GitHub = re-enter, secrets can't be read back)
      const before = state.cards.length + state.mails.length;
      state.cards = state.cards.filter((x) => secrets.includes("SV_CARD_" + x.slot));
      state.mails = state.mails.filter((x) => secrets.includes("SV_MAIL_" + x.slot));
      if (switched) sync = null;
      log("GitLab", "המאגר הוקם, חובר ואומת");
      close();
      page = "accounts";
      await save();
      loadData();
      toast(before && switched ? "GitLab חובר. עכשיו הוסף מחדש את הכרטיסים והתיבות" : "GitLab חובר ואומת");
    },
  );
}

function connectGithubDialog() {
  const g = state.gh?.provider === "gitlab" ? {} : state.gh || {};
  open(
    "חיבור המאגר הפרטי",
    `<p class="notice">צור טוקן ב-GitHub: Settings → Developer settings → Fine-grained tokens. Repository access: <b>רק המאגר הפרטי</b>. הרשאות: Actions – Read and write · Secrets – Read and write · Contents – Read-only.</p>
     <a class="btn ghost" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">יצירת טוקן ב-GitHub</a>
     <label for="owner">שם המשתמש ב-GitHub</label><input id="owner" name="owner" dir="ltr" required autocapitalize="off" spellcheck="false" value="${esc(g.owner)}">
     <label for="repo">שם המאגר הפרטי</label><input id="repo" name="repo" dir="ltr" required autocapitalize="off" spellcheck="false" value="${esc(g.repo || "subvault")}">
     <label for="token">טוקן (github_pat_…)</label><input id="token" name="token" type="password" dir="ltr" required autocomplete="off" spellcheck="false">`,
    submitBtn("בדיקה וחיבור"),
    async (d) => {
      const cfg = { owner: d.get("owner").trim(), repo: d.get("repo").trim(), token: d.get("token").trim() };
      if (!/^[A-Za-z0-9-]{1,39}$/.test(cfg.owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(cfg.repo)) throw new Error("שם משתמש או מאגר לא תקין");
      const c = client(cfg);
      $("#formError").textContent = "בודק…";
      const info = await c.repoInfo();
      if (!info.private) throw new Error("המאגר ציבורי! הסנכרון חייב לרוץ במאגר פרטי. שנה אותו ל-Private ב-Settings של המאגר.");
      const wf = await c.workflows();
      const names = wf.map((w) => w.path);
      for (const f of ["sync.yml", "cancel.yml"])
        if (!names.includes(".github/workflows/" + f)) throw new Error(`הקובץ .github/workflows/${f} חסר במאגר. העלה את קבצי הסנכרון לפי המדריך.`);
      const secrets = await c.secretNames(); // proves Secrets permission
      state.gh = { ...cfg, provider: "github", branch: info.default_branch || "main" };
      if (!state.dataKey || !secrets.includes("SV_DATA_KEY")) {
        const k = vault.newDataKey();
        await c.putSecret("SV_DATA_KEY", k);
        state.dataKey = k;
        log(SVC(), "נוצר מפתח הצפנה לנתוני הסנכרון");
      }
      // reconcile slots with what actually exists in GitHub
      state.cards = state.cards.filter((x) => secrets.includes("SV_CARD_" + x.slot));
      state.mails = state.mails.filter((x) => secrets.includes("SV_MAIL_" + x.slot));
      log(SVC(), "המאגר חובר ואומת");
      close();
      page = "accounts";
      await save();
      loadData();
      toast("המאגר חובר ואומת");
    },
  );
}

function cardDialog(slot, preset, method) {
  const existing = state.cards.find((c) => c.slot === slot);
  const co = existing?.company || preset;
  if (!co) return pickSource();
  const C0 = COMPANIES[co];
  const m = C0.methods ? method || existing?.method || Object.keys(C0.methods)[0] : null;
  const C = m ? { ...C0, fields: C0.methods[m].fields } : C0;
  const methodPick = m
    ? `<label>איך אתה נכנס לאתר של ${esc(C0.name)}?</label><div class="seg">${Object.entries(C0.methods).map(([k, v]) => `<button type="button" class="${k === m ? "on" : ""}" data-action="calmethod" data-id="${esc((slot || "") + ":" + co + ":" + k)}">${esc(v.label)}</button>`).join("")}</div>
       ${m === "quick" ? `<p class="muted">בכל סנכרון כאל שולחת קוד ב-SMS לטלפון שרשום אצלה. כשזה קורה ייפתח באפליקציה חלון "קוד אימות" ותזין בו את הקוד. הקוד עובר מוצפן ונמחק מיד אחרי השימוש.</p>` : ""}`
    : "";
  const fieldLabel = (f) => (f === "password" ? `הסיסמה שלך לאזור האישי ב${C.name}` : f === "username" ? `שם המשתמש שלך באתר ${C.name}` : FIELD[f][0]);
  const fields = C.fields.map((f) => `<label for="f_${f}">${fieldLabel(f)}</label>${f === "password" ? `<small>אותה סיסמה שאיתה אתה נכנס לאתר או לאפליקציה של ${esc(C.name)}. לא קוד ה-PIN ולא 3 הספרות שבגב הכרטיס. נכנס רק עם קוד SMS? הגדר סיסמה קבועה דרך "שכחתי סיסמה" באתר של ${esc(C.name)}.</small>` : ""}<input id="f_${f}" name="${f}" type="${FIELD[f][1]}" required autocomplete="off" dir="ltr" ${FIELD[f][2]}>`).join("");
  open(
    (existing ? "עדכון פרטים · " : "חיבור · ") + C.name,
    `<p class="notice">הזן את <b>אותם פרטים שאתה מזין באתר או באפליקציה של ${esc(C.name)}</b>. הפרטים מוצפנים כבר בטלפון ונשמרים רק בכספת הסודות של המאגר הפרטי שלך. אי אפשר לקרוא אותם בחזרה, גם לא מהאפליקציה.</p>
     ${methodPick}${fields}
     <label for="label">שם לתצוגה (לא חובה)</label><small>שם שתזהה בו את החשבון ברשימה, למשל "הכרטיס שלי". לא נשלח לאף אחד.</small><input id="label" name="label" maxlength="40" value="${esc(existing?.label || "")}" placeholder="${esc(C.name)}">
     <p class="muted">${C.kind === "bank" ? "מחשבון הבנק המערכת מזהה הוראות קבע וחיובים ישירים." : "מהכרטיס המערכת מזהה חיובים חוזרים."} האימות הוא כניסה אמיתית לאתר של ${esc(C.name)} בבדיקה הראשונה. רק אם היא מצליחה החשבון יסומן "מחובר ומאומת".</p>`,
    submitBtn(existing ? "עדכון ובדיקה" : "חיבור ובדיקה"),
    async (d) => {
      const secret = { company: co, label: String(d.get("label") || "").trim() || C.name };
      for (const f of C.fields) secret[f] = String(d.get(f) || "").trim();
      for (const f of ["id", "nationalID"]) if (secret[f] && !validId(secret[f])) throw new Error("מספר תעודת הזהות לא תקין (9 ספרות כולל ספרת ביקורת)");
      if (secret.card6Digits && !/^\d{6}$/.test(secret.card6Digits)) throw new Error("נדרשות 6 ספרות");
      if (secret.last4Digits && !/^\d{4}$/.test(secret.last4Digits)) throw new Error("נדרשות 4 ספרות");
      const s = existing ? existing.slot : freeSlot(state.cards);
      if (!s) throw new Error("הגעת למגבלה של 10 חשבונות");
      await gh().putSecret("SV_CARD_" + s, JSON.stringify(secret));
      if (!(await gh().secretNames()).includes("SV_CARD_" + s)) throw new Error(SVC() + " לא אישר את שמירת הפרטים");
      const digits = secret.card6Digits || secret.last4Digits;
      const hint = digits ? "•••• " + digits.slice(-4) : "";
      const meta = { slot: s, company: co, label: secret.label, hint, method: m || undefined, addedAt: new Date().toISOString() };
      state.cards = [...state.cards.filter((c) => c.slot !== s), meta].sort((a, b) => a.slot - b.slot);
      log(meta.label, existing ? "פרטים עודכנו" : "חשבון נוסף, ממתין לאימות");
      close();
      await save();
      toast(co === "visaCal" && m === "quick" ? "נשמר. כאל תשלח לך עכשיו קוד SMS לאימות…" : "נשמר. מתחיל בדיקת חיבור אמיתית…");
      verifyCard(s);
    },
  );
}

function pickSource() {
  open(
    "חיבור חשבון · שלב 1",
    `<p>באיזה בנק החשבון שלך?</p>
     <div class="choices">${BANKS.map((b) => btn(COMPANIES[b].name, "pickbank", b, "secondary")).join("")}</div>
     <p class="muted">הכרטיס לא קשור לבנק (למשל כרטיס של ארגון)? ${btn("כל חברות הכרטיסים", "pickbank", "", "ghost small")}</p>`,
    "",
  );
}

function pickCard(bank) {
  const B = COMPANIES[bank];
  const main = ["visaCal", "isracard", "max", "amex"];
  const others = CARD_COS.filter((c) => !main.includes(c));
  const opt = (k) => `<button type="button" class="secondary choice" data-action="pickco" data-id="${k}"><b>${esc(COMPANIES[k].name)}</b>${COMPANIES[k].site ? `<small dir="ltr">${COMPANIES[k].site}</small>` : ""}</button>`;
  open(
    "חיבור חשבון · שלב 2" + (B ? " · " + B.name : ""),
    (B ? `<h3>חשבון הבנק</h3><div class="choices"><button type="button" class="secondary choice" data-action="pickco" data-id="${bank}"><b>חשבון העו״ש ב${esc(B.name)}</b><small>הוראות קבע וחיובים ישירים</small></button></div>` : "") +
      `<h3>כרטיס אשראי · איזו חברה כתובה על הכרטיס?</h3>
       <p class="notice">Visa או Mastercard הם רק סוג הכרטיס. חפש את <b>שם החברה</b>: כאל, ישראכרט, MAX או אמריקן אקספרס. הוא מופיע על הכרטיס, בהודעות ה-SMS על עסקאות ובאפליקציה שבה אתה רואה את החיובים.</p>
       <div class="choices">${main.map(opt).join("")}</div>
       <details><summary>כרטיסי ארגונים (ביחד בשבילך, בהצדעה)</summary><div class="choices">${others.map(opt).join("")}</div></details>`,
    btn("חזרה", "addcard", "", "ghost"),
  );
}

function mailDialog(slot) {
  const existing = state.mails.find((m) => m.slot === slot);
  const prov = existing?.provider || "gmail";
  open(
    existing ? "עדכון סיסמת אפליקציה" : "חיבור תיבת דואר",
    `<label for="provider">ספק</label><select id="provider" name="provider" ${existing ? "disabled" : ""}>${Object.entries(MAIL_PROVIDERS).map(([k, v]) => `<option value="${k}" ${k === prov ? "selected" : ""}>${esc(v.name)}</option>`).join("")}</select>
     <p class="notice" id="mailhelp"></p>
     <label for="address">כתובת המייל</label><input id="address" name="address" type="email" dir="ltr" required autocomplete="email" value="${esc(existing?.address || "")}" ${existing ? "readonly" : ""}>
     <label for="appPassword">סיסמת אפליקציה</label><input id="appPassword" name="appPassword" type="password" dir="ltr" required minlength="8" autocomplete="off" spellcheck="false">
     <div id="custom" hidden><label for="imapHost">שרת IMAP</label><input id="imapHost" name="imapHost" dir="ltr" placeholder="imap.example.com"><label for="smtpHost">שרת SMTP</label><input id="smtpHost" name="smtpHost" dir="ltr" placeholder="smtp.example.com"><label for="smtpPort">פורט SMTP</label><input id="smtpPort" name="smtpPort" inputmode="numeric" value="465"></div>`,
    submitBtn(existing ? "עדכון" : "חיבור"),
    async (d) => {
      const provider = existing?.provider || d.get("provider");
      const secret = { provider, address: (existing?.address || d.get("address")).trim().toLowerCase(), appPassword: String(d.get("appPassword")).replace(/\s/g, ""), label: (existing?.address || d.get("address")).trim() };
      if (provider === "other") {
        Object.assign(secret, { imapHost: d.get("imapHost").trim(), smtpHost: d.get("smtpHost").trim(), smtpPort: Number(d.get("smtpPort")) || 465 });
        if (!secret.imapHost || !secret.smtpHost) throw new Error("נדרשים שרתי IMAP ו-SMTP");
      }
      if (!existing && state.mails.some((m) => m.address === secret.address)) throw new Error("הכתובת כבר מחוברת");
      const s = existing ? existing.slot : freeSlot(state.mails);
      if (!s) throw new Error("הגעת למגבלה של 10 תיבות");
      await gh().putSecret("SV_MAIL_" + s, JSON.stringify(secret));
      if (!(await gh().secretNames()).includes("SV_MAIL_" + s)) throw new Error(SVC() + " לא אישר את שמירת הסוד");
      state.mails = [...state.mails.filter((m) => m.slot !== s), { slot: s, address: secret.address, label: secret.label, provider, addedAt: new Date().toISOString() }].sort((a, b) => a.slot - b.slot);
      log(secret.address, existing ? "סיסמת אפליקציה עודכנה" : "תיבת דואר חוברה");
      close();
      await save();
      toast("נשמר. מתחיל בדיקת חיבור אמיתית…");
      syncNow({ only: "mail:" + s });
    },
  );
  const help = () => {
    const p = $("#provider").value;
    $("#custom").hidden = p !== "other";
    $("#mailhelp").innerHTML =
      p === "gmail"
        ? `ב-Gmail: הפעל אימות דו-שלבי, ואז צור סיסמת אפליקציה (16 אותיות). <a href="${MAIL_PROVIDERS.gmail.help}" target="_blank" rel="noopener">יצירת סיסמת אפליקציה</a>`
        : p === "other"
          ? "נדרשים שרת IMAP (פורט 993, TLS) ושרת SMTP. Outlook/Hotmail אינם תומכים יותר בסיסמת אפליקציה ל-IMAP."
          : `צור סיסמת אפליקציה בהגדרות האבטחה של החשבון. <a href="${MAIL_PROVIDERS[p].help}" target="_blank" rel="noopener">הגדרות אבטחה</a>`;
  };
  $("#provider").onchange = help;
  help();
}

function editDialog(s) {
  const opt = (list, cur, lab) => `<option value="">ללא</option>` + list.map((x) => `<option value="${x.slot}" ${Number(cur) === x.slot ? "selected" : ""}>${esc(lab(x))}</option>`).join("");
  open(
    s ? "פרטי מנוי" : "מנוי חדש",
    `<label for="name">שם הספק</label><input id="name" name="name" required maxlength="100" value="${esc(s?.name)}">
     <div class="flex"><div class="grow"><label for="amount">סכום לחיוב</label><input id="amount" name="amount" type="number" min="0.01" step="0.01" required value="${esc(s?.amount)}"></div>
     <div class="grow"><label for="currency">מטבע</label><select id="currency" name="currency">${E.currencies.map((c) => `<option ${c === (s?.currency || "ILS") ? "selected" : ""}>${c}</option>`).join("")}</select></div></div>
     <div class="flex"><div class="grow"><label for="period">תדירות</label><select id="period" name="period">${Object.entries(periods).map(([k, v]) => `<option value="${k}" ${k === (s?.period || "monthly") ? "selected" : ""}>${v}</option>`).join("")}</select></div>
     <div class="grow"><label for="next">חיוב הבא</label><input id="next" name="next" type="date" value="${esc(s?.next)}"></div></div>
     <label for="card">כרטיס</label><select id="card" name="card">${opt(state.cards, s?.card, (x) => x.label)}</select>
     <label for="url">קישור רשמי לביטול (https)</label><input id="url" name="url" type="url" dir="ltr" value="${esc(s?.url)}" placeholder="https://">
     <label for="email">כתובת רשמית של הספק לבקשות ביטול</label><input id="email" name="email" type="email" dir="ltr" value="${esc(s?.email)}">
     ${s?.evidence ? `<p class="notice">${esc(s.source || "")} · ${esc(s.evidence)}</p>` : ""}
     ${s ? paysHtml(s) : ""}`,
    (s ? `<button type="button" class="danger" data-action="delete" data-id="${esc(s.id)}">מחיקת רשומה</button>` : "") + submitBtn("שמירה"),
    async (d) => {
      const url = String(d.get("url")).trim();
      if (url && !/^https:\/\//i.test(url)) throw new Error("קישור חייב להתחיל ב-https://");
      const vals = {
        name: String(d.get("name")).trim(),
        key: s?.raw ? s.key : E.merchantKey(String(d.get("name"))),
        amount: Number(d.get("amount")),
        currency: d.get("currency"),
        period: d.get("period"),
        next: d.get("next"),
        card: Number(d.get("card")) || null,
        url,
        email: String(d.get("email")).trim(),
      };
      if (!vals.name || !(vals.amount > 0)) throw new Error("שם וסכום חיוביים נדרשים");
      if (s) {
        Object.assign(s, vals);
        log(s.name, "פרטים עודכנו");
      } else {
        state.subs.unshift({ ...vals, id: uid(), status: "active", source: "ידני" });
        log(vals.name, "מנוי נוסף ידנית");
      }
      close();
      await save();
    },
  );
}

function cancelDialog(s) {
  const svc = (s.raw || s.name) && I.identify(s.raw || s.name);
  const link = safeUrl(s.url || svc?.cancelUrl || cancelLink(s));
  if (!s.email && svc?.cancelEmail) s.email = svc.cancelEmail;
  if (!s.confirmDomains?.length && svc?.confirmFrom?.length) s.confirmDomains = svc.confirmFrom;
  const mails = state.mails;
  open(
    "ביטול מנוי · " + s.name,
    `<p class="notice">שתי דרכים לביטול בפועל. מחיקה מהרשימה <b>אינה</b> מבטלת חיוב.</p>
     <p class="muted">אחרי שתבטל, הסוכן ממשיך לבד: סורק את תיבת הדואר שלך לאישור הביטול מ${esc(svc?.name || s.name)}, מוודא שלא יורד חיוב נוסף בכרטיס, ומסמן "בוטל" רק עם הוכחה — ואז מציג כמה חסכת.</p>
     <h3>1. דרך הספק</h3>${link ? `<a class="btn secondary" href="${esc(link)}" target="_blank" rel="noopener noreferrer">פתיחת עמוד הביטול של הספק</a>` : `<p class="muted">אין קישור ידוע. אפשר להוסיף קישור רשמי בפרטי המנוי.</p>`}
     ${btn("ביטלתי באתר הספק", "manualcancel", s.id, "ghost small")}
     <h3>2. בקשת ביטול בכתב מהמייל שלך</h3>
     ${mails.length
       ? `<p class="muted">נשלחת מהתיבה שלך דרך הסנכרון בענן, עם הפניה לסעיף 13ד לחוק הגנת הצרכן. ההצלחה מוצגת רק אחרי ששרת הדואר מאשר קבלה.</p>
       <label for="slot">לשלוח מתיבה</label><select id="slot" name="slot">${mails.map((m) => `<option value="${m.slot}" ${s.mail === m.slot ? "selected" : ""}>${esc(m.address)}</option>`).join("")}</select>
       <label for="to">כתובת רשמית של הספק לביטולים</label><input id="to" name="to" type="email" dir="ltr" required value="${esc(s.email)}">
       <small>חובה לוודא את הכתובת באתר הספק (עמוד "צור קשר" או תנאי השימוש). Subvault לא מנחש כתובות.</small>
       <label for="cname">שמך המלא (יופיע בבקשה)</label><input id="cname" name="name" maxlength="80" value="${esc(state.profile.name)}">
       <label for="account">מספר לקוח / חשבון אצל הספק (רשות)</label><input id="account" name="account" maxlength="80" dir="ltr">
       <label class="check"><input type="checkbox" name="confirm" required> אני מאשר לשלוח עכשיו בקשת ביטול בשמי לכתובת שהזנתי</label>`
       : `<p class="notice warn">כדי לשלוח בקשת ביטול במייל, חבר קודם תיבת דואר. ${btn("חיבור תיבה", "addmail", "", "ghost small")}</p>`}`,
    mails.length ? submitBtn("שליחת בקשת ביטול") : "",
    async (d) => {
      const to = String(d.get("to")).trim();
      if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(to)) throw new Error("כתובת לא תקינה");
      if (state.outbox.some((o) => o.subId === s.id && o.status === "dispatched")) throw new Error("כבר נשלחת בקשה למנוי הזה. המתן לתוצאה.");
      if (d.get("name")) state.profile.name = String(d.get("name")).trim();
      await dispatchCancel(s, { slot: Number(d.get("slot")), to, name: d.get("name"), account: d.get("account"), domains: (s.confirmDomains || []).join(",") });
      close();
      go("cancel");
      toast("הבקשה הופעלה — ממתין לאישור שרת הדואר");
    },
  );
}

function markCancelledDialog(s) {
  const found = E.confirmationsFor(s, allConfirmations(), s.cancelRequestedAt);
  open(
    "סימון כבוטל",
    `<label for="note">אסמכתה (מספר פנייה, אישור במייל וכו')</label><textarea id="note" name="note" required>${esc(found[0] ? `מייל אישור: "${found[0].subject}" מ-${found[0].from} (${found[0].date})` : s.cancellationNote || "")}</textarea>
     <label class="check"><input type="checkbox" name="ok" required> קיבלתי אישור אמיתי שהמנוי בוטל</label>`,
    submitBtn("סימון כבוטל"),
    async (d) => {
      s.status = "cancelled";
      s.cancelledAt = today();
      s.cancellationNote = String(d.get("note")).trim();
      log(s.name, "סומן כבוטל: " + s.cancellationNote.slice(0, 80));
      close();
      await save();
    },
  );
}

// ------------------------------------------------------------------ actions
document.addEventListener("click", async (e) => {
  const nav = e.target.closest("#nav [data-page]");
  if (nav && state) return go(nav.dataset.page);
  const b = e.target.closest("[data-action]");
  if (!b) return;
  const a = b.dataset.action, id = b.dataset.id;
  const sub = state?.subs.find((x) => x.id === id);
  try {
    switch (a) {
      case "forgot":
        open("שכחתי סיסמה", `<p>אין דרך לשחזר את הכספת. אפשר למחוק אותה ולהתחיל מחדש: הכרטיסים והתיבות נשארים במאגר, והמנויים שזוהו יחזרו בסנכרון הבא. מנויים שהוספת ידנית יימחקו.</p><label class="check"><input type="checkbox" required> מחק את הכספת מהמכשיר</label>`, submitBtn("מחיקה והתחלה מחדש"), () => { vault.wipe(); close(); showLock(); }, { locked: false });
        break;
      case "setup": case "home": case "subs": case "accounts": case "cancel": case "settings":
        go(a);
        break;
      case "connect": connectDialog(); break;
      case "connectgh": connectGithubDialog(); break;
      case "sync": close(); syncNow(); break;
      case "syncone": id.startsWith("card:") ? verifyCard(Number(id.slice(5))) : syncNow({ only: id }); break;
      case "verifycard": verifyCard(Number(id)); break;
      case "verifyclose": verifying = null; render(); break;
      case "setlock":
        state.settings = { ...(state.settings || {}), lockMin: Number(id) };
        await save();
        render();
        break;
      case "changepass": changePassDialog(); break;
      case "revoketoken":
        if (!confirm("לבטל את הטוקן ב-GitLab? אחרי זה הסנכרון והביטולים יפסיקו לעבוד עד שתחבר טוקן חדש.")) return;
        await gh().deleteSecret("SV_PUSH_TOKEN").catch(() => {});
        await gh().revokeToken();
        tokenInfo = null;
        log("GitLab", "הטוקן בוטל ב-GitLab");
        await save();
        toast("הטוקן בוטל. צור טוקן חדש ב-GitLab ולחץ \"החלפת טוקן\"");
        render();
        break;
      case "approvecode":
        if (!pendingCode) break;
        state.gh.approvedCode = pendingCode.version + ":" + pendingCode.hash;
        await save();
        await ensureGitLabCode();
        toast("קוד הסנכרון עודכן");
        render();
        break;
      case "lock": relock(); break;
      case "addcard": cardDialog(null); break;
      case "pickbank": pickCard(id); break;
      case "pickco": cardDialog(null, id); break;
      case "calmethod": { const [sl, co, k] = id.split(":"); cardDialog(sl ? Number(sl) : null, co, k); break; }
      case "editcard": cardDialog(Number(id)); break;
      case "addmail": close(); mailDialog(null); break;
      case "editmail": mailDialog(Number(id)); break;
      case "rmcard": case "rmmail": {
        const isCard = a === "rmcard", slot = Number(id);
        const list = isCard ? state.cards : state.mails;
        const item = list.find((x) => x.slot === slot);
        if (!confirm(`להסיר את ${item.label || item.address}? הסוד יימחק מ-${SVC()}.`)) return;
        await gh().deleteSecret((isCard ? "SV_CARD_" : "SV_MAIL_") + slot);
        if (isCard) state.cards = state.cards.filter((x) => x.slot !== slot);
        else state.mails = state.mails.filter((x) => x.slot !== slot);
        log(item.label || item.address, "הוסר והסוד נמחק מ-" + SVC());
        await save();
        break;
      }
      case "new": editDialog(null); break;
      case "edit": if (sub) editDialog(sub); break;
      case "delete":
        if (sub && confirm("למחוק את הרשומה בלבד? זה לא מבטל את השירות.")) {
          state.subs = state.subs.filter((x) => x.id !== sub.id);
          log(sub.name, "רשומה נמחקה");
          close();
          await save();
        }
        break;
      case "accept": case "dismiss": {
        const c = (window.__cands || [])[Number(id)];
        if (!c) return;
        if (a === "accept") {
          const { card, mail, charges, ...rest } = c;
          const svc = c.service || null;
          state.subs.unshift({ ...rest, id: uid(), status: "active", card: card || null, mail: mail || null, url: svc?.cancelUrl || "", email: svc?.cancelEmail || "", confirmDomains: svc?.confirmFrom || [] });
          log(c.name, "אושר כמנוי");
        } else {
          state.dismissed.push(candKey(c));
          log(c.name, "סומן כלא-מנוי");
        }
        await save();
        break;
      }
      case "startcancel": if (sub) cancelDialog(sub); break;
      case "manualcancel":
        if (sub) {
          sub.prevStatus = sub.status;
          sub.status = "requested";
          sub.cancelRequestedAt = today();
          sub.cancellationNote = "בוצע ביטול באתר הספק " + today() + " · ממתין לאימות (אין חיוב חדש / מייל אישור)";
          log(sub.name, "ביטול באתר הספק דווח");
          close();
          await save();
          go("cancel");
        }
        break;
      case "markcancelled": if (sub) markCancelledDialog(sub); break;
      case "mailcheck": state.lastMailCheck = new Date().toISOString(); syncNow({ only: "mail" }); break;
      case "profile":
        open("פרטים לבקשות ביטול", `<label for="pname">שם מלא</label><input id="pname" name="name" maxlength="80" value="${esc(state.profile.name)}">`, submitBtn("שמירה"), async (d) => { state.profile.name = String(d.get("name")).trim(); close(); await save(); });
        break;
      case "rotatekey":
        if (!confirm("ליצור מפתח הצפנה חדש? הנתונים הקיימים יוחלפו בסנכרון הבא.")) return;
        {
          const k = vault.newDataKey();
          await gh().putSecret("SV_DATA_KEY", k);
          state.dataKey = k;
          sync = null;
          log(SVC(), "מפתח הצפנה הוחלף");
          await save();
          syncNow();
        }
        break;
      case "export": {
        const data = JSON.stringify({ app: "subvault", v: 3, exportedAt: new Date().toISOString(), subs: state.subs, logs: state.logs }, null, 2);
        const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
        const l = document.createElement("a");
        l.href = url;
        l.download = "subvault-subscriptions.json";
        l.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        break;
      }
      case "import":
        open("ייבוא מנויים מגרסה קודמת", `<p>הדבק את תוכן קובץ הגיבוי (subvault-backup.json) מהגרסה הקודמת.</p><textarea name="json" required dir="ltr"></textarea>`, submitBtn("ייבוא"), async (d) => {
          let v;
          try { v = JSON.parse(d.get("json")); } catch { throw new Error("JSON לא תקין"); }
          if (!Array.isArray(v.subs)) throw new Error("לא נמצאה רשימת מנויים");
          let n = 0;
          for (const s of v.subs) {
            if (!s || typeof s.name !== "string" || !(Number(s.amount) > 0) || !periods[s.period]) continue;
            state.subs.push({ id: uid(), name: s.name.slice(0, 100), key: E.merchantKey(s.name), amount: Number(s.amount), currency: E.currencies.includes(s.currency) ? s.currency : "ILS", period: s.period, next: /^\d{4}-\d{2}-\d{2}$/.test(s.next || "") ? s.next : "", status: statusLabel[s.status] ? s.status : "active", url: /^https:\/\//.test(s.url || "") ? s.url : "", email: typeof s.email === "string" ? s.email : "", source: "ייבוא", cancellationNote: typeof s.cancellationNote === "string" ? s.cancellationNote : "" });
            n++;
          }
          log("ייבוא", n + " מנויים יובאו");
          close();
          await save();
          toast(n + " מנויים יובאו");
        });
        break;
      case "wipesecrets":
        if (!confirm("למחוק מ-" + SVC() + " את כל פרטי הכרטיסים, התיבות, מפתח ההצפנה, עותק הטוקן והסנכרון היומי?")) return;
        for (const n of await gh().secretNames()) if (/^SV_[A-Z0-9_]+$/.test(n)) await gh().deleteSecret(n);
        if (isGL()) await gh().removeSchedules().catch(() => {});
        state.cards = [];
        state.mails = [];
        state.dataKey = null;
        sync = null;
        log(SVC(), "כל הסודות נמחקו");
        await save();
        toast("כל הסודות נמחקו מ-" + SVC());
        break;
      case "wipe":
        if (confirm("למחוק את הכספת מהמכשיר? פעולה בלתי הפיכה.")) {
          vault.wipe();
          showLock();
        }
        break;
    }
  } catch (err) {
    toast((err.message || "הפעולה נכשלה") + (err.hint ? " — " + err.hint : ""));
  }
});

// ------------------------------------------------------------------ boot
if ("serviceWorker" in navigator && location.protocol === "https:") {
  // a new version takes over by itself: reload once so the phone never keeps running old code
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController && !running.sync && !reloading) { reloading = true; location.reload(); }
  });
  navigator.serviceWorker.register("sw.js").then((reg) => {
    document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && reg.update().catch(() => {}));
  }).catch(() => {});
}
showLock();

// Reads a card statement that the owner downloaded from the card company (XLSX / CSV / an HTML or XML table named .xls).
// Everything happens on the phone; the file itself is never uploaded or stored. No external library.
// Columns are found by their Hebrew headings, never by position. A line that cannot be understood is reported, not guessed.
const MAX_FILE = 10e6, MAX_PART = 40e6, MAX_PARTS = 300, MAX_ROWS = 20000;
const fail = (m) => { throw new Error(m); };
const clean = (s) => String(s ?? "").replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim();

// ------------------------------------------------------------------ containers
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", shekel: "₪", euro: "€", pound: "£" };
const decode = (s) => s.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|\w{2,8});/gi, (m, e) => {
  if (e[0] !== "#") return ENT[e.toLowerCase()] ?? m;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
});
/** Flat walk over markup: [isTag, name, closing, attributes text, text]. Linear, no nesting, no entity expansion. */
function noComments(s) {
  if (!s.includes("<!--")) return s;
  const out = [];
  for (let i = 0; ; ) {
    const a = s.indexOf("<!--", i);
    if (a < 0) return out.join("") + s.slice(i);
    out.push(s.slice(i, a));
    const b = s.indexOf("-->", a + 4);
    if (b < 0) return out.join("");
    i = b + 3;
  }
}
function* walk(xml) {
  for (const [t] of noComments(xml).matchAll(/<[^<>]*>|[^<]+/g)) {
    if (t[0] !== "<") yield { text: t };
    else {
      const m = /^<(\/?)(?:[\w.-]+:)?([\w.-]+)([\s\S]*?)(\/?)>$/.exec(t);
      if (m) yield { tag: m[2], close: !!m[1], attr: m[3], self: !!m[4] };
    }
  }
}
const attr = (s, name) => { const m = new RegExp(`(?:^|\\s)(?:\\w+:)?${name}\\s*=\\s*("[^"]*"|'[^']*')`).exec(s || ""); return m ? decode(m[1].slice(1, -1)) : null; };

async function unzip(u8) {
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let end = -1;
  for (let i = u8.length - 22; i >= 0 && i > u8.length - 65600; i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) fail("הקובץ פגום או שההורדה נקטעה. הורד אותו שוב.");
  const n = v.getUint16(end + 10, true);
  if (n > MAX_PARTS) fail("זה לא קובץ חיובים רגיל (יותר מדי חלקים).");
  const parts = new Map();
  let p = v.getUint32(end + 16, true), budget = MAX_PART;
  for (let i = 0; i < n; i++) {
    if (p + 46 > u8.length || v.getUint32(p, true) !== 0x02014b50) fail("הקובץ פגום. הורד אותו שוב.");
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), at = v.getUint32(p + 42, true);
    parts.set(new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl)).replace(/^\//, ""), { method, size, at });
    p += 46 + nl + xl + cl;
  }
  return {
    names: [...parts.keys()],
    async read(name) {
      const e = parts.get(name);
      if (!e) return null;
      if (e.at + 30 > u8.length) fail("הקובץ פגום. הורד אותו שוב.");
      const start = e.at + 30 + v.getUint16(e.at + 26, true) + v.getUint16(e.at + 28, true);
      const raw = u8.subarray(start, start + e.size);
      if (e.method !== 0 && e.method !== 8) fail("הקובץ דחוס בשיטה לא מוכרת.");
      if (e.method === 0) { if ((budget -= raw.length) < 0) fail("הקובץ גדול מדי."); return new TextDecoder().decode(raw); }
      if (typeof DecompressionStream === "undefined") fail("הדפדפן ישן מדי לקריאת אקסל. עדכן את הטלפון, או הורד את הקובץ בפורמט CSV.");
      const rd = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      const dec = new TextDecoder();
      let out = "";
      for (;;) {
        const { done, value } = await rd.read().catch(() => fail("הקובץ פגום. הורד אותו שוב."));
        if (done) return out + dec.decode();
        if ((budget -= value.length) < 0) { rd.cancel().catch(() => {}); fail("הקובץ גדול מדי."); }
        out += dec.decode(value, { stream: true });
      }
    },
  };
}

const SYMBOL = [[/₪|ש["״]?ח|\bILS\b|\bNIS\b|שקל/i, "ILS"], [/\$|\bUSD\b|דולר/i, "USD"], [/€|\bEUR\b|אירו|יורו/i, "EUR"], [/£|\bGBP\b|לירה שטרלינג/i, "GBP"], [/¥|\bJPY\b/i, "JPY"], [/\bCAD\b/i, "CAD"], [/\bAUD\b/i, "AUD"], [/\bCHF\b/i, "CHF"]];
const currencyIn = (s) => SYMBOL.find(([re]) => re.test(s || ""))?.[1] || null;

/** A cell: { s: text, n: number | null, cur: currency from the cell's number format, date: is a date format }. */
async function xlsx(u8) {
  const zip = await unzip(u8);
  if (!zip.names.some((x) => /^xl\//.test(x))) fail("זה לא קובץ אקסל. צריך את קובץ החיובים שהורדת מאתר חברת האשראי.");
  const shared = [];
  let cur = null, inT = false, skip = false;
  for (const x of walk((await zip.read("xl/sharedStrings.xml")) || "")) {
    if (x.tag === "si") { if (x.close || x.self) { shared.push(clean(cur || "")); cur = null; } else cur = ""; }
    else if (x.tag === "rPh") skip = !x.close;
    else if (x.tag === "t") inT = !x.close && !x.self;
    else if (x.text && inT && !skip && cur !== null) cur += decode(x.text);
  }
  const formats = {}, styles = [];
  let inXfs = false;
  for (const x of walk((await zip.read("xl/styles.xml")) || "")) {
    if (x.tag === "numFmt") formats[attr(x.attr, "numFmtId")] = attr(x.attr, "formatCode") || "";
    else if (x.tag === "cellXfs") inXfs = !x.close;
    else if (x.tag === "xf" && inXfs && !x.close) {
      const id = Number(attr(x.attr, "numFmtId")), code = formats[id] || "";
      const bare = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
      styles.push({ date: (id >= 14 && id <= 17) || id === 22 || (/[dy]/i.test(bare) && !/[0#]/.test(bare)), cur: currencyIn(code) });
    }
  }
  const sheets = zip.names.filter((x) => /^xl\/worksheets\/[^/]+\.xml$/.test(x)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const out = [];
  cells = 0;
  for (const name of sheets) {
    const rows = [];
    let row = null, cell = null, take = false;
    for (const x of walk(await zip.read(name))) {
      if (x.tag === "row") { if (!x.close && !x.self) { const at = Math.min(Number(attr(x.attr, "r")) || 0, MAX_ROWS + 1); while (rows.length < at - 1) rows.push([]); row = []; rows.push(row); if (rows.length > MAX_ROWS) fail("יש בקובץ יותר מדי שורות."); } }
      else if (x.tag === "c" && row) {
        if (!x.close) {
          const ref = /^[A-Z]{1,3}/.exec(attr(x.attr, "r") || "")?.[0];
          const col = ref ? [...ref].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1 : row.length;
          if (col > 200) { cell = null; continue; }
          cell = { col, t: attr(x.attr, "t"), st: styles[Number(attr(x.attr, "s") || 0)] || {}, v: "" };
        }
        if ((x.close || x.self) && cell) {
          const text = cell.t === "s" ? shared[Number(cell.v)] ?? "" : clean(cell.v);
          const num = !cell.t || cell.t === "n" ? (text === "" ? null : Number(text)) : null;
          while (row.length < cell.col) row.push(plain(""));
          count();
          row[cell.col] = { s: text, n: Number.isFinite(num) ? num : null, cur: cell.st.cur || null, date: !!cell.st.date };
          cell = null;
        }
      } else if (x.tag === "v" || x.tag === "t") take = !x.close && !x.self;
      else if (x.text && take && cell) cell.v += decode(x.text);
    }
    out.push(rows);
  }
  return out;
}

let cells = 0; // of the file being read: a hostile file must not fill the memory
const count = () => { if (++cells > 400000) fail("יש בקובץ יותר מדי תאים."); };
const plain = (s) => (count(), { s: clean(s), n: null });
function markup(text) {
  cells = 0;
  const rows = [];
  let row = null, cell = null, off = false;
  for (const x of walk(text)) {
    const t = x.tag?.toLowerCase();
    if (t === "script" || t === "style") off = !x.close && !x.self;
    else if (t === "tr" || t === "row") { if (cell !== null && row) row.push(plain(cell)); cell = null; row = x.close ? null : []; if (row) rows.push(row); if (rows.length > MAX_ROWS) fail("יש בקובץ יותר מדי שורות."); }
    else if ((t === "td" || t === "th" || t === "cell") && row) { if (cell !== null) row.push(plain(cell)); cell = x.close ? null : ""; if (x.self) { row.push(plain("")); cell = null; } }
    else if (t === "br" && cell !== null) cell += " ";
    else if (x.text && cell !== null && !off) cell += decode(x.text);
  }
  return [rows];
}
function csv(text) {
  cells = 0;
  const head = text.split(/\r?\n/).find((l) => /תאריך/.test(l)) || text.slice(0, 2000);
  const sep = [",", "\t", ";", "|"].map((c) => [head.split(c).length, c]).sort((a, b) => b[0] - a[0])[0][1];
  const rows = [[]];
  let buf = [], q = false;
  const push = () => { rows[rows.length - 1].push(plain(buf.join(""))); buf = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c !== '"') buf.push(c); else if (text[i + 1] === '"') { buf.push('"'); i++; } else q = false; }
    else if (c === '"' && !buf.length) q = true; // a quote inside a word (בע"מ) is just a letter
    else if (c === sep) push();
    else if (c === "\n") { push(); rows.push([]); if (rows.length > MAX_ROWS) fail("יש בקובץ יותר מדי שורות."); }
    else if (c !== "\r") buf.push(c);
  }
  push();
  return [rows];
}
function textOf(u8) {
  if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder("utf-16le").decode(u8);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(u8); } catch { return new TextDecoder("windows-1255").decode(u8); }
}
async function tables(u8) {
  if (!u8.length) fail("הקובץ ריק.");
  if (u8.length > MAX_FILE) fail("הקובץ גדול מדי (עד 10MB). קובץ חיובים רגיל קטן בהרבה.");
  const is = (...b) => b.every((x, i) => u8[i] === x);
  if (is(0x50, 0x4b, 3, 4)) return xlsx(u8);
  if (is(0x25, 0x50, 0x44, 0x46)) fail("זה קובץ PDF, ואי אפשר לקרוא ממנו חיובים בצורה אמינה. באתר חברת האשראי בחר \"ייצוא לאקסל\".");
  if (is(0xd0, 0xcf, 0x11, 0xe0)) fail("זה אקסל בפורמט ישן (xls) או קובץ נעול בסיסמה. פתח אותו באקסל או ב-Google Sheets, שמור כ-xlsx או כ-CSV, ונסה שוב.");
  const text = textOf(u8);
  if (/\u0000/.test(text)) fail("הקובץ לא מוכר. צריך קובץ אקסל (xlsx) או CSV מאתר חברת האשראי.");
  return /^\s*</.test(text) ? markup(text) : csv(text);
}

// ------------------------------------------------------------------ meaning
const HEAD = [
  ["date", /^תאריך ה?(עסקה|רכישה|קניה|קנייה)/],
  ["bill", /^(תאריך|מועד) ה?חיוב/],
  ["merchant", /^(שם )?בית ה?עסק|^שם ה?עסק/],
  ["charged", /^סכום ה?חיוב|^סכום ב?(ש["״']{0,2}ח|₪)/],
  ["deal", /^סכום ה?(עסקה|קניה|קנייה)/],
  ["type", /^סוג ה?עסקה/],
  ["notes", /^הערות|^פירוט נוסף|^פרוט נוסף|^פרטים/],
  ["last4", /^4 ספרות/],
];
/** Column positions, or null when the row is not a headings row. */
function heading(row) {
  const c = {};
  let amount = null;
  row.forEach((x, i) => {
    const s = clean(x?.s);
    if (/^מטבע/.test(s)) {
      const of = /חיוב/.test(s) ? "charged" : /עסקה|מקור/.test(s) ? "deal" : amount;
      if (of) c[of + "Cur"] ??= i;
      return;
    }
    const k = HEAD.find(([, re]) => re.test(s))?.[0];
    if (!k) return;
    c[k] ??= i;
    if (k === "charged" || k === "deal") amount = k;
  });
  return c.date != null && c.merchant != null && (c.charged != null || c.deal != null) ? c : null;
}
const iso = (y, m, d) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return y >= 2000 && y < 2100 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};
function dateOf(x) {
  if (!x) return null;
  if (x.n != null) return x.n > 36000 && x.n < 73000 ? new Date(Date.UTC(1899, 11, 30) + Math.floor(x.n) * 86400000).toISOString().slice(0, 10) : null;
  const s = clean(x.s);
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?: .*)?$/.exec(s);
  return m ? iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]) : null;
}
/** { v, cur } or null. "1.234,50" and other unclear numbers are refused rather than read wrong. */
function moneyOf(x) {
  if (!x) return null;
  if (x.n != null) return { v: x.n, cur: x.cur };
  const s = clean(x.s).replace(/[−–]/g, "-");
  const m = /^(\()?(-)?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(-)?(\))?$/.exec(s.replace(/₪|ש["״]?ח|[$€£¥]|\b[A-Z]{3}\b/g, "").trim());
  return m ? { v: Number(m[3].replace(/,/g, "")) * (m[1] || m[2] || m[4] ? -1 : 1), cur: currencyIn(s) } : null;
}
const TOTAL = /סה["״']{0,2}כ|^סך|^total/i;
const CARD_NO = /(?:כרטיס|ויזה|visa|מסטרקארד|מסטרקרד|master ?card|ישראכרט|אמריקן|american express|amex|כאל|diners|דיינרס|gold|זהב|פלטינום|platinum)[^\d]{0,40}(?<![\d/.])(\d{4})(?![\d/.])/i;

/**
 * bytes -> { rows, account list, company guess, counts }.
 * rows are Engine rows (debits only). Refunds, instalments and charges that are not final yet are counted, not hidden.
 */
export async function readStatement(bytes, { today = new Date().toISOString().slice(0, 10), engine = globalThis.Engine } = {}) {
  const sheets = await tables(bytes);
  const txns = [], unread = [], seen = new Set();
  let refunds = 0, pending = 0, installments = 0, headings = 0, company = null;
  const say = (s) => {
    if (company) return;
    if (/ויזה כאל|\bכאל\b|cal-online/i.test(s)) company = "visaCal";
    else if (/אמריקן אקספרס|american express/i.test(s)) company = "amex";
    else if (/ישראכרט|isracard/i.test(s)) company = "isracard";
    else if (/לאומי קארד|\bmax\b/i.test(s)) company = "max";
  };
  let mostlike = null;
  for (const rows of sheets) {
    let c = null, account = "";
    rows.forEach((row, i) => {
      const words = row.map((x) => clean(x?.s)).filter(Boolean);
      if (!words.length) return;
      const h = heading(row);
      if (h) {
        c = h;
        headings++;
        mostlike ??= h.last4 != null ? "max" : row.some((x) => /^תאריך ה?רכישה/.test(clean(x?.s))) ? "isracard" : "visaCal";
        return;
      }
      const date = c && dateOf(row[c.date]);
      const charged = c && moneyOf(row[c.charged]), deal = c && moneyOf(row[c.deal]);
      const merchant = c ? clean(row[c.merchant]?.s) : "";
      if (!c || !date) {
        const line = words.join(" ");
        if (!charged) { const m = CARD_NO.exec(line); if (m) account = m[1]; say(line); }
        // an amount next to a shop name without a readable date is a charge we failed to read; a total is not
        if (c && (charged || deal) && merchant && !words.some((w) => TOTAL.test(w))) unread.push({ line: i + 1, text: line.slice(0, 120) });
        return;
      }
      if (words.some((w) => TOTAL.test(w)) && !merchant) return;
      const unclear = !charged && c.charged != null && clean(row[c.charged]?.s) !== ""; // something is written there, but not a clear amount
      if (!merchant || (!charged && !deal) || unclear || date > today) {
        unread.push({ line: i + 1, text: words.join(" ").slice(0, 120) });
        return;
      }
      const cell = (k) => (c[k] != null ? clean(row[c[k]]?.s) : "");
      const chargedCur = (charged && (currencyIn(cell("chargedCur")) || charged.cur)) || "ILS";
      if (!charged && (c.charged != null || (currencyIn(cell("dealCur")) || deal.cur || "ILS") !== "ILS")) { pending++; return; } // what will really be charged is not known yet
      const paid = charged || deal;
      if (paid.v === 0) { pending++; return; }
      if (paid.v < 0) { refunds++; return; }
      const notes = [cell("type"), cell("notes")].filter(Boolean).join(" · ");
      if (/תשלום\s*\d+\s*(מתוך|מ-?|\/)\s*\d+|\bתשלומים\b|קרדיט/.test(notes)) { installments++; return; }
      const dealCur = deal ? currencyIn(cell("dealCur")) || deal.cur : null;
      const foreign = dealCur && dealCur !== "ILS" && deal.v > 0; // without a stated currency only the charged amount is trusted
      const last4 = /(\d{4})\s*$/.exec(cell("last4"))?.[1] || account;
      txns.push({ account: last4, t: { status: "completed", type: "normal", date, description: merchant, memo: notes, originalAmount: -(foreign ? deal.v : paid.v), originalCurrency: foreign ? dealCur : chargedCur, chargedAmount: -paid.v, chargedCurrency: chargedCur } });
    });
  }
  if (!headings) fail("לא נמצאה בקובץ טבלת חיובים (עמודות תאריך עסקה, שם בית העסק וסכום חיוב). ודא שזה קובץ פירוט החיובים מאתר חברת האשראי.");
  const rows = txns.flatMap(({ account, t }) => engine.fromScraper([t]).map((x) => ({ ...x, account })));
  if (!rows.length && !refunds && !installments && !pending) fail("הטבלה בקובץ ריקה או שלא הצלחנו לקרוא ממנה אף חיוב.");
  rows.sort((a, b) => a.date.localeCompare(b.date));
  return {
    rows, refunds, installments, pending, unread,
    company: company || mostlike, sure: !!company,
    accounts: [...new Set(rows.map((r) => r.account).filter(Boolean))],
    from: rows[0]?.date || null, to: rows.at(-1)?.date || null,
    total: Math.round(rows.reduce((a, r) => a + r.charged, 0) * 100) / 100,
  };
}

// ------------------------------------------------------------------ joining with what is already known
const sig = (r) => r.date + "|" + r.charged.toFixed(2);
/** Rows of b that a does not have yet. Two equal charges in one source stay two; the same charge in both sources is one. */
export function missingFrom(a, b, { byCard = false } = {}) {
  const have = new Map(), key = (r) => sig(r) + (byCard ? "|" + (r.account || "") : "");
  for (const r of a) have.set(key(r), (have.get(key(r)) || 0) + 1);
  return b.filter((r) => {
    const n = have.get(key(r)) || 0;
    if (n) have.set(key(r), n - 1);
    return !n;
  });
}
/** The stored file these charges belong to: same company and a shared card number. Two cards of one company never mix. */
export function fileFor(files, company, rows) {
  const cards = new Set(rows.map((r) => r.account).filter(Boolean));
  return files.find((f) => f.company === company && f.txns.some((t) => cards.has(t.account)));
}
/** A newer file for the same card adds only what is new. */
export function addFile(files, { company, label, rows, at, to, slot }) {
  const old = files.find((f) => (slot ? f.slot === slot : false));
  const txns = old ? [...old.txns, ...missingFrom(old.txns, rows, { byCard: true })] : rows;
  const s = old?.slot || Array.from({ length: 20 }, (_, i) => 101 + i).find((n) => !files.some((f) => f.slot === n));
  if (!s) fail("הגעת למגבלה של 20 כרטיסים מקובץ. הסר אחד כדי להוסיף.");
  const entry = { slot: s, company, label: label || old?.label, at, to: [old?.to, to].filter(Boolean).sort().at(-1) || null, txns: txns.sort((x, y) => x.date.localeCompare(y.date)) };
  return { files: [...files.filter((f) => f.slot !== s), entry].sort((x, y) => x.slot - y.slot), entry, added: old ? txns.length - old.txns.length : rows.length };
}
/** Cloud cards + file cards as one list. A physical card known from both appears once, under its cloud connection. */
export function joinCards(cloud, files) {
  const out = (cloud || []).map((c) => ({ ...c, txns: [...(c.txns || [])] }));
  for (const f of files || []) {
    const rest = [];
    for (const account of new Set(f.txns.map((t) => t.account || ""))) {
      const mine = f.txns.filter((t) => (t.account || "") === account);
      const same = out.filter((c) => !c.file && c.company === f.company);
      const host = account && same.find((c) => c.txns.some((t) => t.account === account));
      if (host) host.txns.push(...missingFrom(host.txns.filter((t) => t.account === account), mine));
      else rest.push(...(account ? mine : missingFrom(same.flatMap((c) => c.txns), mine))); // card number unknown: drop only exact repeats
    }
    if (rest.length) out.push({ slot: f.slot, company: f.company, label: f.label, ok: true, file: true, checkedAt: f.at, accounts: [...new Set(rest.map((t) => t.account).filter(Boolean))], txns: rest });
  }
  return out;
}
export const STALE_DAYS = 35;
export const isStale = (f, today) => (Date.parse(today) - Date.parse(f.to || f.at)) / 86400000 > STALE_DAYS;

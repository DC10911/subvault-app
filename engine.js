/*
 * Subvault detection engine — shared by the phone app (browser) and the sync job (Node).
 * Pure functions, no I/O. UMD: window.Engine in the browser, module.exports in Node.
 */
(function (root) {
  "use strict";
  const currencies = ["ILS", "USD", "EUR", "GBP", "JPY", "CAD", "AUD", "CHF", "KWD", "BHD"];
  const DAY = 86400000;

  const norm = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();

  /**
   * Stable merchant key. Card statements append reference numbers, phone numbers,
   * city names and payment-processor prefixes that change between charges
   * ("NETFLIX.COM 866-579-7172", "PAYPAL *SPOTIFY 4029357733").
   */
  function merchantKey(s) {
    // \b is ASCII-only in JS, so word boundaries are spelled out (Hebrew-safe).
    const STOP = new Set(["www", "com", "co", "il", "net", "org", "inc", "ltd", "llc", "bv", "gmbh", "בע", "מ", "בעמ", "ltd"]);
    let words = norm(s)
      .split(" ")
      .filter((w) => w && !STOP.has(w) && !/^\d{3,}$/.test(w) && !(w.length >= 4 && /\d/.test(w))); // reference / phone numbers, codes like p1234
    // "PAYPAL *SPOTIFY" and "SPOTIFY" are the same merchant
    if (words.length > 1 && ["paypal", "pp"].includes(words[0])) words = words.slice(1);
    return words.slice(0, 3).join(" ");
  }

  const amount = (v) => Number(String(v).replace(/[₪$€£\s]/g, "").replace(/,/g, ""));

  const PERIODS = [
    ["weekly", 7, 1.5],
    ["monthly", 30.44, 5],
    ["quarterly", 91.3, 10],
    ["yearly", 365.25, 20],
  ];
  const addPeriod = (iso, period) => {
    const d = new Date(iso + "T00:00:00Z");
    if (period === "weekly") return new Date(+d + 7 * DAY).toISOString().slice(0, 10);
    const add = { monthly: 1, quarterly: 3, yearly: 12 }[period];
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + add);
    const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, end));
    return d.toISOString().slice(0, 10);
  };

  /**
   * Recurring-charge detection.
   * rows: [{date:'YYYY-MM-DD', merchant, amount>0, currency}]
   * - groups by merchant key + currency (use the ORIGINAL currency: a $15.49 plan is
   *   stable in USD while its ILS charge drifts with the exchange rate)
   * - tolerates one skipped cycle (gap ≈ 2× period) and ±12% price changes
   * - drops series whose last charge is older than 2 periods (likely already ended)
   */
  function detect(rows, opts = {}) {
    const today = opts.today || new Date().toISOString().slice(0, 10);
    const map = new Map();
    for (const t of rows) {
      if (!t || !t.date || !(t.amount > 0) || !t.merchant) continue;
      const key = merchantKey(t.merchant) + "|" + t.currency;
      if (!map.has(key)) map.set(key, []);
      const list = map.get(key);
      if (!list.some((x) => x.date === t.date && x.amount === t.amount)) list.push(t);
    }
    const found = [];
    for (const list of map.values()) {
      if (list.length < 2) continue;
      list.sort((a, b) => a.date.localeCompare(b.date));
      const last = list[list.length - 1];
      const same = list.filter((x) => Math.abs(x.amount - last.amount) <= Math.max(0.5, last.amount * 0.12));
      if (same.length < 2) continue;
      const gaps = same.slice(1).map((x, i) => (Date.parse(x.date) - Date.parse(same[i].date)) / DAY);
      const fit = PERIODS.find(([, len, tol]) =>
        gaps.every((g) => {
          const cycles = Math.round(g / len);
          return cycles >= 1 && cycles <= 2 && Math.abs(g - cycles * len) <= tol * cycles;
        }) && gaps.some((g) => Math.round(g / len) === 1),
      );
      if (!fit) continue;
      const [period, len] = fit;
      const age = (Date.parse(today) - Date.parse(last.date)) / DAY;
      if (age > len * 2 + 10) continue;
      found.push({
        name: last.merchant,
        key: merchantKey(last.merchant),
        amount: last.amount,
        currency: last.currency,
        period,
        next: addPeriod(last.date, period),
        lastCharge: last.date,
        status: "candidate",
        source: opts.source || "אשראי",
        evidence: same.length + " חיובים דומים בין " + same[0].date + " ל-" + last.date,
        confidence: same.length >= 3 ? "גבוהה" : "בינונית",
      });
    }
    return found;
  }

  /** Extracts a subscription candidate from a receipt e-mail. Conservative: returns null when unsure. */
  function receipt(text) {
    const lines = String(text || "").split(/\r?\n/);
    const from = lines.find((x) => /^From:|^מאת:/i.test(x));
    const subject = lines.find((x) => /^Subject:|^נושא:/i.test(x)) || "";
    const body = String(text || "");
    if (!/subscription|renewal|renews|recurring|membership|billed (monthly|annually|yearly)|מנוי|חידוש|חיוב חוזר|הוראת קבע/i.test(body)) return null;
    if (/cancel(l)?ed|refund|בוטל|ביטול המנוי|זיכוי/i.test(subject)) return null;
    const re = /(?:(USD|ILS|EUR|GBP|₪|\$|€|£)\s*([\d][\d,]*(?:\.\d{1,2})?))|(?:([\d][\d,]*(?:\.\d{1,2})?)\s*(USD|ILS|EUR|GBP|₪|ש"ח|ש״ח|שח))/gi;
    const hits = [];
    for (const m of body.matchAll(re)) {
      const val = amount(m[2] || m[3]);
      if (!(val > 0) || val > 100000) continue;
      const ctx = body.slice(Math.max(0, m.index - 40), m.index).toLowerCase();
      const score = /total|amount|charged|price|סה"כ|סה״כ|סכום|לתשלום|חויב/.test(ctx) ? 2 : 1;
      const sym = (m[1] || m[4] || "").toUpperCase();
      const cur = /\$|USD/.test(sym) ? "USD" : /€|EUR/.test(sym) ? "EUR" : /£|GBP/.test(sym) ? "GBP" : "ILS";
      hits.push({ val, cur, score });
    }
    if (!hits.length) return null;
    hits.sort((a, b) => b.score - a.score);
    const best = hits[0];
    const period = /\b(annual|annually|yearly|per year|\/year|\/yr)\b|שנתי|לשנה/i.test(body)
      ? "yearly"
      : /\b(weekly|per week)\b|שבועי/i.test(body)
        ? "weekly"
        : /\bquarterly\b|רבעוני/i.test(body)
          ? "quarterly"
          : /\b(monthly|per month|\/month|\/mo)\b|חודשי|לחודש/i.test(body)
            ? "monthly"
            : null;
    const name = from
      ? from.replace(/^From:|^מאת:/i, "").replace(/<[^>]*>/g, "").replace(/^\s*"|"\s*$/g, "").trim()
      : "";
    if (!name || !period) return null;
    return {
      name: name.slice(0, 100),
      key: merchantKey(name),
      amount: best.val,
      currency: best.cur,
      period,
      status: "candidate",
      next: "",
      source: "מייל",
      confidence: best.score > 1 ? "בינונית" : "נמוכה",
      evidence: subject.replace(/^Subject:|^נושא:/i, "").trim().slice(0, 120) || "קבלה עם מילות חידוש",
    };
  }

  const similar = (a, b) => {
    const x = merchantKey(a), y = merchantKey(b);
    if (!x || !y) return false;
    return x === y || x.split(" ")[0] === y.split(" ")[0] && x.split(" ")[0].length >= 4;
  };

  /** Charges from the same merchant on/after a date — used to verify a cancellation really stopped billing. */
  function chargesAfter(sub, rows, sinceIso) {
    return rows.filter((t) => t.date >= sinceIso && t.amount > 0 && similar(t.merchant, sub.name));
  }

  /** Cancellation-confirmation e-mails that plausibly belong to a subscription. */
  function confirmationsFor(sub, confirmations, sinceIso) {
    return confirmations.filter(
      (c) => (!sinceIso || c.date >= sinceIso) && (similar(c.from, sub.name) || similar(c.fromAddress?.split("@")[1] || "", sub.name)),
    );
  }

  /**
   * Is a cancellation-related e-mail an actual confirmation, or only a reply (e.g. "cancel on our website")?
   * Conservative: "confirmed" only when the text states the subscription IS cancelled / will end.
   */
  function confirmationKind(subject, text) {
    const s = String(subject || "") + "\n" + String(text || "").slice(0, 3000);
    if (/we (couldn'?t|could not|were unable to)|unable to cancel|not (been )?cancel|לא (ניתן|הצלחנו) לבטל|לא בוטל|יש לבטל (דרך|באתר|באפליקציה)|please (log ?in|visit|go to)/i.test(s)) return "reply";
    if (/(has|have) been (cancel(l)?ed|terminated)|(is|was) (now )?cancel(l)?ed|cancellation (is )?(confirmed|complete)|we('ve| have) cancel(l)?ed|your (subscription|membership|plan) (will )?(end|expire)s?|membership (has )?ended|confirm(ation)? of (your )?cancellation|בוטל(ה)? בהצלחה|המנוי (שלך )?בוטל|אישור ביטול|ביטול המנוי (בוצע|אושר)|המנוי יסתיים|הביטול (בוצע|נקלט|אושר)/i.test(s)) return "confirmed";
    return "reply";
  }

  /** Normalises israeli-bank-scrapers transactions to engine rows (debits only, no installments/pending). */
  // Bank and card dates arrive as midnight in Israel, which is the previous day in UTC: use the Israeli calendar day.
  const ilDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(v)) ? String(v).slice(0, 10) : new Date(v).toLocaleDateString("sv-SE", { timeZone: "Asia/Jerusalem" }));
  function fromScraper(txns) {
    return (txns || [])
      .filter((t) => t && t.status === "completed" && t.type !== "installments" && !t.installments && typeof t.description === "string" && t.description.trim())
      .map((t) => {
        const useOriginal = currencies.includes(t.originalCurrency) && t.originalAmount < 0;
        const desc = t.description.trim().slice(0, 120);
        const memo = typeof t.memo === "string" ? t.memo.trim().slice(0, 200) : "";
        // Bank Hapoalim puts the real payee of a standing order / transfer in the memo: "לטובת: X. עבור: Y."
        // (format verified in the caspion project's tests and in israeli-bank-scrapers' hapoalim converter)
        const payee = /^לטובת:?\s*([^.]{2,80})\./.exec(memo);
        const generic = /^(הוראת[-\s]?קבע|הו["״]?ק|חיוב לפי הרשאה|הרשאה לחיוב|העב['׳]?|העברה|הע\.)/.test(desc);
        return {
          date: ilDay(t.date),
          merchant: generic && payee ? payee[1].trim() : desc,
          desc,
          memo,
          amount: Math.round(-(useOriginal ? t.originalAmount : t.chargedAmount) * 100) / 100,
          currency: useOriginal ? t.originalCurrency : t.chargedCurrency || "ILS",
          charged: Math.round(-t.chargedAmount * 100) / 100,
        };
      })
      .filter((t) => t.amount > 0 && currencies.includes(t.currency) && /^\d{4}-\d{2}-\d{2}$/.test(t.date));
  }

  root.Engine = { norm, merchantKey, detect, receipt, chargesAfter, confirmationsFor, confirmationKind, fromScraper, addPeriod, currencies };
  if (typeof module !== "undefined") module.exports = root.Engine;
})(typeof window !== "undefined" ? window : globalThis);

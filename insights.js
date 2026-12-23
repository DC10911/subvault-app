/*
 * Subvault insights — what exactly you pay for, per physical card, and what a cancellation saved.
 * Pure functions on top of Engine (detection) and Merchants (descriptor -> real service).
 * UMD: window.Insights in the browser, module.exports in Node.
 */
(function (root) {
  "use strict";
  const E = root.Engine || (typeof require === "function" ? require("./engine.js") : null);
  const merchants = () => root.Merchants || (typeof require === "function" ? safeRequire("./merchants.js") : null);
  function safeRequire(p) {
    try {
      return require(p);
    } catch {
      return null;
    }
  }
  const DAY = 86400000;
  const PER_MONTH = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3, yearly: 1 / 12 };
  const r2 = (n) => Math.round(n * 100) / 100;

  /** Real service behind a statement descriptor (null when the catalog does not know it). */
  function identify(raw) {
    const M = merchants();
    try {
      return (M && M.identify(raw)) || null;
    } catch {
      return null;
    }
  }

  /**
   * What a recurring debit really is. Bank statements mix subscriptions with things that are not:
   * the monthly credit-card bill (its contents come from the card connection), loans, savings, transfers
   * to people, cash, fees and taxes. Those are excluded, each with the reason shown to the user.
   * Utilities / insurance / schools are "bill": a fixed obligation, listed separately from subscriptions.
   */
  const EXCLUDE = [
    [/^(מסטרקרד|מאסטרקארד|ויזה|visa|כאל|ויזה כאל|ישראכרט|אמריקן|אמקס|american express|מקס\s*איט|מקס\s*פיננסים|max\s*it|לאומי קארד|דיינרס|diners)(?![א-תa-z])|כרטיס(י)?\s*אשראי|חיוב\s*כרטיס|תשלום\s*לכרטיס/i, "card", "חיוב חודשי של כרטיס אשראי. מה שבתוכו מופיע בפירוט של הכרטיס עצמו"],
    [/הלוואה|משכנתא|משכנתה|החזר\s*הלו|פרעון|פירעון/, "loan", "החזר הלוואה / משכנתא"],
    [/חיסכון|חסכון|פיקדון|פקדון|ני["״]?ע|ניירות\s*ערך|קופת\s*גמל|קרן\s*השתלמות|השקעה/, "saving", "חיסכון / השקעה"],
    [/^העב|^העברה|^הע\.|^ביט(?![א-תa-z])|\bbit\b|פייבוקס|paybox|^שיק|^צ['׳]ק|כספומט|משיכ(ה|ת)\s*מזומן|מזומן/i, "transfer", "העברה לאדם / מזומן / שיק"],
    [/עמלה|ריבית|דמי\s*ניהול\s*חשבון|מס\s*הכנסה|ביטוח\s*לאומי|מע["״]?מ|מס\s*שבח|קנס/, "fee", "עמלה / ריבית / מס"],
    [/משכורת|קצבה|קצבת|החזר\s*מס|זיכוי/, "income", "הכנסה / החזר"],
  ];
  const BILL = /ארנונה|חשמל|חברת\s*החשמל|תאגיד\s*מים|מי\s|מים(?![א-תa-z])|גז(?![א-תa-z])|סופרגז|אמישראגז|פזגז|ועד\s*בית|ביטוח|הפניקס|הראל|מגדל|כלל(?![א-תa-z])|מנורה|איילון|הכשרה|ליברה|ישיר(?![א-תa-z])|קופת\s*חולים|מכבי|כללית|מאוחדת|לאומית|גן(?![א-תa-z])|גנים|צהרון|מעון|חוג|בית\s*ספר|אגרה|רשות|עירית|עיריית|מועצה|דמי\s*כרטיס/;

  function classify(row) {
    const text = [row.desc || row.raw || row.name || row.merchant || "", row.merchant || "", row.memo || ""].join(" ");
    const svc = identify(row.merchant || row.raw || row.name || "");
    if (svc) return { kind: svc.recurring === false ? "excluded" : "subscription", reason: svc.recurring === false ? "רכישות חוזרות, לא מנוי" : "", category: svc.category || "" };
    for (const [re, cat, reason] of EXCLUDE) if (re.test(text)) return { kind: "excluded", reason, category: cat };
    if (BILL.test(text)) return { kind: "bill", reason: "הוראת קבע / חשבון קבוע", category: "bill" };
    return { kind: "subscription", reason: "", category: "" };
  }

  /**
   * Recurring charges per PHYSICAL card: one card-company login can hold several cards,
   * each reported as its own account (last 4 digits), so detection runs per (login, account).
   * cards: [{slot, label, company, txns:[engine rows with .account]}]
   */
  function perCard(cards, { today = new Date().toISOString().slice(0, 10) } = {}) {
    const out = [];
    for (const c of cards || []) {
      const rows = c.txns || [];
      const accounts = [...new Set(rows.map((t) => t.account || ""))];
      for (const account of accounts) {
        const mine = rows.filter((t) => (t.account || "") === account);
        const all = E.detect(mine, { today, source: "כרטיס · " + c.label }).map((d) => enrich(d, mine, { slot: c.slot, label: c.label, account }));
        const subs = all.filter((x) => x.kind !== "excluded");
        const excluded = all.filter((x) => x.kind === "excluded");
        out.push({ slot: c.slot, label: c.label, company: c.company, account, subs, excluded, charges: mine.length });
      }
    }
    return out;
  }

  /** Adds: real service, statement text, charge history, ILS actually charged, monthly/yearly cost, price change. */
  function enrich(d, rows, card) {
    const key = d.key || E.merchantKey(d.name);
    const charges = rows
      .filter((t) => E.merchantKey(t.merchant) === key && t.currency === d.currency)
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((t) => ({ date: t.date, raw: t.merchant, desc: t.desc || "", memo: t.memo || "", amount: t.amount, currency: t.currency, charged: typeof t.charged === "number" ? t.charged : t.currency === "ILS" ? t.amount : null }));
    const last = charges[0];
    const chargedILS = last && last.charged != null ? last.charged : null;
    const svc = identify(d.name);
    let priceChange = null;
    for (let i = 0; i < charges.length - 1; i++) {
      const now = charges[i], before = charges[i + 1];
      if (Math.abs(now.amount - before.amount) > Math.max(0.5, before.amount * 0.03)) {
        priceChange = { from: before.amount, to: now.amount, currency: d.currency, date: now.date };
        break;
      }
    }
    const perMonth = PER_MONTH[d.period] || 1;
    const cls = classify({ merchant: d.name, desc: last?.desc, memo: last?.memo });
    return {
      ...d,
      kind: cls.kind,
      reason: cls.reason,
      category: cls.category,
      desc: last?.desc || "",
      memo: last?.memo || "",
      raw: d.name,
      key,
      service: svc,
      name: svc && !svc.ambiguous ? (svc.nameHe && /[א-ת]/.test(d.name) ? svc.nameHe : svc.name) : d.name,
      card: card.slot,
      cardLabel: card.label,
      account: card.account,
      charges,
      chargedILS,
      monthlyILS: chargedILS != null ? r2(chargedILS * perMonth) : null,
      yearlyILS: chargedILS != null ? r2(chargedILS * perMonth * 12) : null,
      priceChange,
    };
  }

  /** The same real service billed on more than one card/account — usually a forgotten duplicate. */
  function duplicates(groups) {
    const by = new Map();
    for (const g of groups)
      for (const s of g.subs) {
        const id = s.service && !s.service.ambiguous ? s.service.id : s.key;
        if (!by.has(id)) by.set(id, []);
        by.get(id).push(s);
      }
    return [...by.values()].filter((list) => new Set(list.map((s) => s.card + "|" + s.account)).size > 1);
  }

  /**
   * For billing intermediaries (APPLE.COM/BILL, GOOGLE *...) the statement does not say which product it is:
   * a receipt e-mail from the same day (±3) with the same amount names it.
   */
  function receiptFor(sub, receipts) {
    if (!sub.charges || !sub.charges.length) return null;
    for (const ch of sub.charges.slice(0, 6))
      for (const r of receipts || []) {
        const c = E.receipt(`From: ${r.from}\nSubject: ${r.subject}\n${r.text || ""}`);
        if (!c) continue;
        const days = Math.abs(Date.parse(r.date) - Date.parse(ch.date)) / DAY;
        if (days <= 3 && c.currency === ch.currency && Math.abs(c.amount - ch.amount) <= 0.05) return { ...r, amount: c.amount, currency: c.currency };
      }
    return null;
  }

  /**
   * Verified savings of a cancelled subscription: billing dates that came after the cancellation and
   * were NOT charged (checked against the statement rows). Nothing is counted for dates not yet reached,
   * or when a charge still appeared (then `stillCharged` lists it).
   */
  function savings(sub, rows, today = new Date().toISOString().slice(0, 10)) {
    const since = sub.cancelledAt || sub.cancelRequestedAt;
    const per = sub.chargedILS != null ? sub.chargedILS : sub.currency === "ILS" ? sub.amount : null;
    if (!since || !sub.period) return { missed: [], savedILS: 0, perMonthILS: 0, perYearILS: 0, stillCharged: [] };
    const after = E.chargesAfter(sub, rows || [], since);
    let d = sub.lastCharge || since;
    const missed = [];
    for (let i = 0; i < 200; i++) {
      d = E.addPeriod(d, sub.period);
      if (d > today) break;
      if (d < since) continue;
      // a charge within a few days of the due date means it was NOT saved
      const charged = after.some((t) => Math.abs(Date.parse(t.date) - Date.parse(d)) <= 6 * DAY);
      if (!charged) missed.push(d);
    }
    const perMonth = per != null ? r2(per * (PER_MONTH[sub.period] || 1)) : 0;
    return { missed, savedILS: per != null ? r2(per * missed.length) : 0, perMonthILS: perMonth, perYearILS: r2(perMonth * 12), stillCharged: after };
  }

  /** Confirmation e-mails for a cancellation: linked by reply headers to our request, or from the service's domains. */
  function confirmationFor(sub, confirmations, { messageIds = [], domains = [] } = {}) {
    const since = sub.cancelRequestedAt || "";
    const ids = messageIds.filter(Boolean);
    const doms = domains.map((d) => String(d).toLowerCase());
    const hits = (confirmations || []).filter((c) => {
      if (since && c.date < since) return false;
      const refs = [c.inReplyTo, ...(c.references || [])].filter(Boolean);
      if (refs.some((r) => ids.includes(r))) return true;
      const dom = String(c.fromAddress || "").split("@")[1]?.toLowerCase() || "";
      if (dom && doms.some((d) => dom === d || dom.endsWith("." + d))) return true;
      return E.confirmationsFor(sub, [c], since).length > 0;
    });
    // a real "it is cancelled" message beats a mere reply
    hits.sort((a, b) => (b.kind === "confirmed") - (a.kind === "confirmed") || b.date.localeCompare(a.date));
    return hits[0] || null;
  }

  root.Insights = { perCard, enrich, classify, duplicates, receiptFor, savings, confirmationFor, identify, PER_MONTH };
  if (typeof module !== "undefined") module.exports = root.Insights;
})(typeof window !== "undefined" ? window : globalThis);

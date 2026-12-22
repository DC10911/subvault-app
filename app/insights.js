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
        const subs = E.detect(mine, { today, source: "כרטיס · " + c.label }).map((d) => enrich(d, mine, { slot: c.slot, label: c.label, account }));
        out.push({ slot: c.slot, label: c.label, company: c.company, account, subs, charges: mine.length });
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
      .map((t) => ({ date: t.date, raw: t.merchant, amount: t.amount, currency: t.currency, charged: typeof t.charged === "number" ? t.charged : t.currency === "ILS" ? t.amount : null }));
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
    return {
      ...d,
      raw: d.name,
      key,
      service: svc,
      name: svc && !svc.ambiguous ? svc.name : d.name,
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

  root.Insights = { perCard, enrich, duplicates, receiptFor, savings, confirmationFor, identify, PER_MONTH };
  if (typeof module !== "undefined") module.exports = root.Insights;
})(typeof window !== "undefined" ? window : globalThis);

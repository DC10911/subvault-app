// The "look around" mode: invented data, kept in memory only, marked on every page. It never touches the vault or the network.
export function demo(engine, today) {
  const at = new Date().toISOString();
  const months = (n) => Array.from({ length: n }, (_, i) => { const d = new Date(today + "T00:00:00Z"); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - i); return d.toISOString().slice(0, 7); });
  const services = [["NETFLIX.COM", 24, 54.9, 1], ["SPOTIFY P1", 5, 23.9, 1], ["OPENAI *CHATGPT", 9, 74, 2], ["ICLOUD.COM/BILL", 12, 11.9, 1], ["YES TV", 14, 189, 2], ["CELLCOM", 26, 49.9, 1], ["ADOBE", 28, 97, 2]];
  const shops = [["שופרסל דיל", 3, 312.4, 1], ["סונול", 11, 240, 1], ["קפה גרג", 16, 38, 2], ["סופר פארם", 7, 129.9, 2], ["רכבת ישראל", 2, 27.5, 1]];
  const rows = (slot) => [...services, ...shops].filter((s) => s[3] === slot).flatMap(([m, d, a]) => months(4).map((x) => ({ date: `${x}-${String(d).padStart(2, "0")}`, merchant: m, desc: m, memo: "", amount: a, currency: "ILS", charged: a, account: slot === 1 ? "1234" : "5678" }))).filter((t) => t.date <= today);
  const card = (slot, company, label, more) => ({ slot, company, label, ok: true, checkedAt: at, accounts: [], txns: [], ...more });
  const [m0, m1] = months(2);
  const moves = [[`${m0}-09`, 9000, "משכורת"], [`${m0}-10`, -2548, "חיוב כרטיס אשראי"], [`${m0}-02`, -99.9, "בזק"], [`${m0}-15`, -350, "הוראת קבע"], [`${m1}-09`, 9000, "משכורת"]].filter((m) => m[0] <= today).map(([date, amount, desc]) => ({ account: "0123", date, amount, currency: "ILS", desc, memo: "" }));
  const next = (d) => { const x = `${m0}-${String(d).padStart(2, "0")}`; return x >= today ? x : engine.addPeriod(x, "monthly"); };
  const names = ["Netflix", "Spotify", "ChatGPT", "iCloud", "yes", "סלקום", "Adobe"];
  return {
    state: {
      cards: [{ slot: 1, company: "visaCal", label: "כאל" }, { slot: 2, company: "isracard", label: "ישראכרט" }, { slot: 3, company: "leumi", label: "לאומי" }],
      subs: services.map(([m, d, a, slot], i) => ({ id: "demo" + i, name: names[i], key: engine.merchantKey(m), raw: m, amount: a, currency: "ILS", period: "monthly", next: next(d), status: "active", card: slot, account: slot === 1 ? "1234" : "5678", source: "הדגמה" })),
    },
    sync: { v: 1, generatedAt: at, cards: [card(1, "visaCal", "כאל", { txns: rows(1), accounts: ["1234"], verifiedBy: "sms" }), card(2, "isracard", "ישראכרט", { txns: rows(2), accounts: ["5678"] }), card(3, "leumi", "לאומי", { accounts: ["0123"], bank: { accounts: [{ account: "0123", balance: 4321.5 }], moves } })], mails: [], problems: [] },
  };
}

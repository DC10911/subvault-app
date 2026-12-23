// The connection flow: one question on every full screen, from "which card" to a proven result.
// Two complete routes: automatic (the owner's private GitLab logs in) and a statement file (everything stays on the phone).
// What was typed lives only in memory (f.data) and is dropped when the flow closes.
import { readStatement, missingFrom, addFile, fileFor } from "./statement.js";

const MAIN = ["visaCal", "isracard", "max", "amex"];

export function createConnect(x) {
  const { esc, btn, submitBtn, open, close, COMPANIES, BANKS, CARD_COS, FIELD, fmt, dd } = x;
  let f = null; // { step, co, method, i, data, slot, after, trail: [] }
  const S = () => x.state();
  const pre = (l, n) => l + (/^[A-Za-z]/.test(n) ? "-" : "") + n; // כאל -> לכאל, MAX -> ל-MAX
  const C = () => COMPANIES[f.co];
  const fieldsOf = () => (C().methods ? C().methods[f.method].fields : C().fields);
  const tile = (k) => `<button type="button" class="tile c-${k}" data-action="flow" data-id="co:${k}"><span class="mark" aria-hidden="true">${esc(COMPANIES[k].short[0])}</span><b>${esc(COMPANIES[k].short)}</b></button>`;
  const option = (id, title, text, points, cls = "") => `<button type="button" class="option ${cls}" data-action="flow" data-id="${id}"><b>${title}</b><span>${text}</span>${points.map((p) => `<small>${p}</small>`).join("")}</button>`;

  // a generic card (not a copy of a real one) that shows where the digits are
  const drawing = (n) => `<svg class="cardpic" viewBox="0 0 320 190" role="img" aria-label="איפה הספרות על הכרטיס: בסוף המספר הארוך"><rect class="body" x="1" y="1" width="318" height="188" rx="18"/><rect class="chip" x="28" y="52" width="44" height="32" rx="6"/><g class="dots">${[0, 1, 2, 3].map((g) => [0, 1, 2, 3].map((i) => { const at = g * 4 + i, on = at >= 16 - n; return `<rect class="${on ? "on" : ""}" x="${28 + g * 68 + i * 14}" y="${on ? 108 : 114}" width="9" height="${on ? 24 : 12}" rx="2"/>`; }).join("")).join("")}</g></svg>`;

  const screens = {
    co: () => ({
      title: "איזה כרטיס לחבר?",
      html: `<div class="tiles pick">${MAIN.map(tile).join("")}</div>
        <button type="button" class="option" data-action="flow" data-id="bank"><b>חשבון בנק</b><span>יתרה, תנועות והוראות קבע בעו״ש</span></button>
        <details><summary>לא יודע איזו חברה?</summary><p>Visa ו-Mastercard הם רק סוג הכרטיס, לא החברה. שם החברה מופיע על הכרטיס (לפעמים קטן, מאחור), בהודעות ה-SMS על עסקאות, ובאפליקציה שבה אתה רואה את החיובים. גם אם הבנק הנפיק את הכרטיס, החיובים נמצאים באתר של חברת האשראי.</p></details>
        <details><summary>כרטיס של ארגון</summary><div class="tiles pick">${CARD_COS.filter((k) => !MAIN.includes(k)).map(tile).join("")}</div></details>`,
    }),
    bank: () => ({
      title: "באיזה בנק החשבון?",
      html: `<label for="bankq">חיפוש</label><input id="bankq" autocomplete="off"><div class="tiles pick" id="banklist">${BANKS.map(tile).join("")}</div>
        <p class="muted">מחפש את חיובי האשראי עצמם? הם אצל חברת האשראי, לא בבנק. ${btn("לכרטיסי אשראי", "flow", "co", "ghost small")}</p>`,
      ready: () => (document.querySelector("#bankq").oninput = (e) => document.querySelectorAll("#banklist .tile").forEach((b) => (b.hidden = !b.textContent.includes(e.target.value.trim())))),
    }),
    how: () => ({
      title: `איך לחבר את ${C().short}?`,
      html: `<div class="options">${option("auto", "חיבור אוטומטי", `המערכת נכנסת לאתר של ${esc(C().short)} עם הפרטים שלך וקוראת את החיובים.`, [f.co === "visaCal" ? "עם תעודת זהות ו-4 ספרות, כאל שולחת קוד SMS בכל עדכון" : "מתעדכן לבד כל בוקר, אם החברה לא מבקשת קוד", S().gh ? "הענן הפרטי שלך כבר מחובר" : "דורש הקמה חד-פעמית של חשבון GitLab חינמי"])}
        ${option("file", "קובץ חיובים", `אתה מוריד קובץ אקסל מאתר ${esc(C().short)} ובוחר אותו כאן.`, ["בלי למסור סיסמה, בלי קוד ובלי הקמה", "מתעדכן רק כשתבחר קובץ חדש"])}</div>
        <p class="muted">מספר הכרטיס המלא וה-CVV לא נדרשים באף אחת מהדרכים. אל תמסור אותם לאף אפליקציה כדי לראות חיובים.</p>`,
    }),
    cloud: () => ({
      title: "ענן פרטי, פעם אחת",
      html: `<p>כדי להיכנס לאתר של ${esc(f.co ? C().short : "ספק הדואר")} גם כשהטלפון כבוי צריך מחשב שרץ בענן. GitLab נותן אותו בחינם, והוא שלך בלבד.</p>
        <ol class="steps"><li><b>פותחים חשבון ב-GitLab</b><small>ומשלימים את אימות הזהות שהאתר מבקש. בלי האימות הבדיקות לא ירוצו.</small></li><li><b>חוזרים לכאן</b><small>במסך הבא מעתיקים מפתח אחד. את כל השאר האפליקציה מקימה לבד.</small></li></ol>
        <a class="btn secondary" href="https://gitlab.com/users/sign_up" target="_blank" rel="noopener">פתיחת חשבון ב-GitLab</a>`,
      actions: btn("יש לי חשבון, המשך", "flow", "token", "primary") + (f.co && C().kind === "card" ? btn("מעדיף עם קובץ", "flow", "file", "ghost") : ""),
    }),
    token: () => ({
      title: "המפתח לענן שלך",
      html: `<ol class="steps"><li><b>פותחים את עמוד המפתחות</b><small>השם וההרשאה <b dir="ltr">api</b> כבר ממולאים. בוחרים את התאריך הכי רחוק ולוחצים Create.</small><a class="btn secondary" href="https://gitlab.com/-/user_settings/personal_access_tokens?name=subvault&scopes=api" target="_blank" rel="noopener">לעמוד המפתחות</a></li><li><b>מעתיקים ומדביקים כאן</b><small>המפתח מתחיל באותיות <span dir="ltr">glpat</span>. אל תשלח אותו לאף אחד, גם לא בצ׳אט.</small></li></ol>
        <label for="token">המפתח</label><input id="token" name="token" type="password" dir="ltr" required autocomplete="off" spellcheck="false">
        <p class="muted">הוא נשמר מוצפן בטלפון, ובמאגר הפרטי שלך כמשתנה מוסתר.</p>`,
      actions: submitBtn("הקמה וחיבור"),
      submit: async (d) => {
        const mine = f;
        await x.connectCloud(String(d.get("token")).trim());
        if (f !== mine) return;
        if (f.after === "mail") { close(); return x.mailDialog(null); }
        f.trail = f.trail.filter((s) => s !== "cloud" && s !== "token");
        show(f.co ? firstField() : "co", { push: false });
      },
    }),
    method: () => ({
      title: `איך אתה נכנס ${pre("ל", C().short)}?`,
      html: `<div class="options">${option("m:quick", "תעודת זהות ו-4 ספרות", "כאל שולחת קוד ב-SMS, ואתה מקליד אותו כאן.", ["לא צריך לזכור סיסמה", "בכל עדכון יגיע קוד חדש, ולכן אין עדכון אוטומטי"])}
        ${option("m:password", "שם משתמש וסיסמה", "הפרטים שאיתם אתה נכנס לאתר כאל.", ["ייתכן עדכון אוטומטי, אם כאל לא תבקש קוד"])}</div>`,
    }),
    field: () => {
      const list = fieldsOf(), k = list[f.i], last = f.i === list.length - 1, n = C().short;
      const label = k === "password" ? `הסיסמה שלך ${pre("ב", n)}` : k === "username" ? `שם המשתמש שלך ${pre("ב", n)}` : FIELD[k][0];
      const help = k === "password" ? `אותה סיסמה שאיתה אתה נכנס לאתר או לאפליקציה של ${esc(n)}. לא הקוד הסודי של הכרטיס ולא 3 הספרות שמאחור.` : k === "last4Digits" ? "של כרטיס פעיל אחד. כל שאר הכרטיסים שלך בכאל יתחברו איתו." : k === "id" || k === "nationalID" ? "9 ספרות, כולל ספרת הביקורת." : `כמו באתר של ${esc(n)}.`;
      return {
        title: label,
        html: `${/Digits$/.test(k) ? drawing(k === "last4Digits" ? 4 : 6) : ""}<label for="f_${k}" class="sr">${esc(label)}</label><input class="big" id="f_${k}" name="${k}" type="${FIELD[k][1]}" required autocomplete="off" dir="ltr" autofocus ${FIELD[k][2]}><p class="muted">${help}</p>
          ${last ? `<p class="notice">הפרטים מוצפנים כבר בטלפון ונשמרים רק במאגר הפרטי שלך, כמשתנה מוסתר. החיבור ייחשב מאומת רק אחרי כניסה אמיתית.</p>` : ""}`,
        actions: submitBtn(last ? "חיבור ובדיקה" : "המשך"),
        submit: async (d) => {
          const v = String(d.get(k) || "").trim();
          if ((k === "id" || k === "nationalID") && !x.validId(v)) throw new Error("מספר תעודת הזהות לא תקין. בדוק את 9 הספרות.");
          if (k === "last4Digits" && !/^\d{4}$/.test(v)) throw new Error("צריך בדיוק 4 ספרות");
          if (k === "card6Digits" && !/^\d{6}$/.test(v)) throw new Error("צריך בדיוק 6 ספרות");
          if (!v) throw new Error("השדה ריק");
          f.data[k] = v;
          if (!last) { f.i++; return show("field"); }
          const mine = f;
          const slot = await x.saveCard({ co: f.co, method: f.method, slot: f.slot, values: Object.fromEntries(list.map((n) => [n, f.data[n]])) });
          x.verifyCard(slot);
          if (f !== mine) return; // the screen was closed meanwhile: the check runs anyway
          f.data = {};
          f.slot = slot;
          f.trail = [];
          watch();
        },
      };
    },
    check: () => {
      const v = x.verifying();
      if (!v || v.phase === "ok" || v.phase === "fail") return screens.result();
      const steps = [["השרת הפרטי שלך עולה"], [`כניסה לאתר של ${esc(nameOf(v.slot))}`], ...(v.sms ? [["קוד SMS", "הקוד יגיע לטלפון. המסך להקלדה ייפתח כאן לבד."]] : []), ["קריאת החיובים ושמירה מוצפנת"]];
      const at = progress(v, steps.length);
      return {
        status: steps[Math.min(at, steps.length - 1)][0],
        title: `מתחברים ${pre("ל", nameOf(v.slot))}`,
        html: `<ol class="bigsteps">${steps.map(([t, d], i) => `<li class="${i < at ? "done" : i === at ? "cur" : ""}"${i === at ? ' aria-current="step"' : ""}><b>${t}</b>${i < at ? `<span class="sr">, הושלם</span>` : ""}${d && i >= at ? `<small>${d}</small>` : ""}</li>`).join("")}</ol>
          ${v.phase === "wait" ? `<p class="notice">בדיקה אחרת רצה עכשיו. הבדיקה הזו תתחיל מיד אחריה.</p>` : ""}${x.running()?.offline ? `<p class="notice warn">אין כרגע אינטרנט בטלפון. הבדיקה ממשיכה בענן.</p>` : ""}
          <p class="muted">עברו <span dir="ltr" data-since="${v.since}"></span>. אפשר לצאת מהמסך, הבדיקה ממשיכה בענן${v.sms ? ", אבל את הקוד צריך להקליד תוך 5 דקות מרגע שהגיע" : ""}.</p>`,
        actions: (x.otpWaiting() ? btn("הזנת הקוד", "enterotp", "", "primary") : "") + btn("יציאה, זה ממשיך", "flow", "exit", "ghost"),
        noback: true,
      };
    },
    result: () => {
      const v = x.verifying() || { phase: "fail", msg: "הבדיקה לא הסתיימה." };
      const card = S().cards.find((c) => c.slot === (v.slot ?? f.slot)), file = card && COMPANIES[card.company].kind === "card";
      if (v.phase === "ok")
        return {
          title: `${nameOf(v.slot)} מחובר`, noback: true,
          html: `<p class="count"><b>${v.count}</b> ${v.bank ? "חיובים נקראו מהחשבון" : "חיובים נקראו"}${v.cards > 1 ? ` מ-${v.cards} ${v.bank ? "חשבונות" : "כרטיסים"}` : ""}</p><p class="notice ok">החיבור אומת בכניסה אמיתית${v.by === "sms" ? " עם הקוד שהקלדת" : ""}.</p>${v.partial ? `<p class="notice warn">${esc(v.partial)}. נסה סנכרון נוסף.</p>` : ""}${v.count ? "" : `<p class="notice warn">הכניסה הצליחה, אבל לא נמצאו חיובים בחשבון הזה.</p>`}`,
          actions: btn(v.bank ? "לעובר ושוב" : "למנויים שנמצאו", "flow", v.bank ? "go:bank" : "go:subs", "primary") + btn("לבית", "flow", "go:home", "ghost"),
        };
      return {
        title: `${card ? nameOf(card.slot) : "החיבור"} לא התחבר`, noback: true,
        html: `<p class="notice bad">${esc(v.msg || "")}</p>${v.diag ? x.diagHtml({ diag: v.diag }) : ""}
          ${file ? `<div class="options">${option("tofile", "להמשיך עם קובץ", "מורידים את פירוט החיובים מהאתר ובוחרים אותו כאן. עובד בלי כניסה מהענן.", [])}</div>` : ""}`,
        actions: btn(v.sms ? "ניסיון נוסף עם קוד חדש" : "ניסיון נוסף", "flow", "retry", file ? "secondary" : "primary") + btn("תיקון הפרטים", "flow", "fix", "ghost"),
      };
    },
    file: () => ({
      title: `קובץ ${pre("מ", C().short)}`,
      html: `<ol class="steps"><li><b>נכנסים לאתר של ${esc(C().short)}</b><small>עם אותם פרטים שבהם אתה נכנס תמיד.</small>${C().site ? `<a class="btn secondary small" href="https://www.${C().site}" target="_blank" rel="noopener" dir="ltr">${C().site}</a>` : ""}</li><li><b>פותחים את פירוט החיובים או העסקאות</b><small>שלושה חודשים אחרונים לפחות. מנוי חודשי מזוהה רק אחרי שני חיובים.</small></li><li><b>מורידים לאקסל</b><small>הכפתור נקרא בדרך כלל "ייצוא לאקסל". לא PDF.</small></li></ol>
        <input class="sr" id="sfile" name="sfile" type="file" multiple required accept=".xlsx,.csv,.xls,.html,.htm,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"><label for="sfile" class="filepick"><b>בחירת קובץ</b><span id="picked" aria-live="polite">אפשר לבחור כמה קבצים יחד</span></label>
        ${["visaCal", "max", "isracard"].includes(f.co) ? "" : `<p class="notice warn">מבנה הקובץ של ${esc(C().short)} עוד לא נבדק. אם הוא לא ייקרא, תקבל על כך הודעה.</p>`}
        <p class="muted">הקובץ נקרא בטלפון בלבד ולא נשלח לשום מקום.</p>`,
      actions: submitBtn("קריאת הקובץ"),
      ready: () => (document.querySelector("#sfile").onchange = (e) => (document.querySelector("#picked").textContent = [...e.target.files].map((q) => q.name).join(", ") || "לא נבחר קובץ")),
      submit: async (d) => { await take(d.getAll("sfile")); show("preview"); },
    }),
    whose: () => ({
      title: "של איזו חברה הקובץ?",
      html: `<p>שם החברה לא מופיע בקובץ.</p><div class="tiles pick">${CARD_COS.map((k) => tile(k).replace('data-id="co:', 'data-id="asco:')).join("")}</div>`,
    }),
    preview: () => {
      const r = f.read, other = r.sure && r.company !== f.co && COMPANIES[r.company], none = r.rows.some((t) => !t.account);
      const cards = [...new Set(((S().files || []).find((e) => e.slot === f.fileSlot)?.txns || []).map((t) => t.account))], oldCard = cards.length === 1 ? cards[0] || "" : "";
      const months = r.from ? `${dd(r.from)} עד ${dd(r.to)}` : "";
      return {
        title: r.rows.length ? `${r.rows.length} חיובים בקובץ` : "אין בקובץ חיובים רגילים",
        html: `${f.fromShare ? `<p class="notice warn">הקובץ הגיע משיתוף. שמור אותו רק אם אתה שיתפת אותו עכשיו.</p>` : ""}${!r.sure && !f.fromShare ? `<p class="notice">שם החברה לא מופיע בקובץ. הוא יישמר תחת ${esc(C().short)}, כמו שבחרת.</p>` : ""}${other ? `<p class="notice warn">הקובץ נראה של ${esc(other.short)}, ובחרת ${esc(C().short)}. ${btn("זה באמת " + other.short, "flow", "asco:" + r.company, "ghost small")}</p>` : ""}
          <dl class="kv">${months ? `<dt>תאריכים</dt><dd>${esc(months)}</dd><dt>סכום</dt><dd>${esc(fmt(r.total, "ILS"))}</dd>` : ""}${r.accounts.length ? `<dt>כרטיסים</dt><dd dir="ltr">${r.accounts.map((a) => "•••• " + esc(a)).join(" ")}</dd>` : ""}</dl>
          ${r.installments || r.refunds || r.pending ? `<p class="muted">לא נספרו: ${[r.installments && `${r.installments} עסקאות בתשלומים`, r.refunds && `${r.refunds} זיכויים`, r.pending && `${r.pending} שעוד לא חויבו סופית`].filter(Boolean).join(", ")}.</p>` : ""}
          ${r.unread.length ? `<details open><summary>${r.unread.length} שורות לא הובנו ולא ייכללו</summary>${r.unread.slice(0, 20).map((u) => `<small>שורה ${u.line}: <span dir="auto">${esc(u.text)}</span></small>`).join("")}</details>` : ""}
          ${none && r.rows.length ? `<label for="last4">4 הספרות האחרונות של הכרטיס</label><input id="last4" name="last4" required value="${esc(oldCard)}" dir="ltr" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" autocomplete="off"><small>הן לא מופיעות בקובץ, והן מפרידות בין כרטיסים של אותה חברה. בחרת קבצים של כמה כרטיסים? חזור ובחר כל כרטיס לבד.</small>` : ""}
          <h3>החיובים האחרונים</h3>${r.rows.slice(-6).reverse().map((t) => `<div class="row"><div class="grow"><b dir="auto">${esc(t.merchant)}</b><small>${esc(dd(t.date))}</small></div><span class="money">${esc(fmt(t.charged, "ILS"))}</span></div>`).join("")}`,
        actions: r.rows.length ? submitBtn("נכון, לשמור") + btn("קובץ אחר", "flow", "file", "ghost") : btn("קובץ אחר", "flow", "file", "primary"),
        submit: async (d) => {
          const digits = String(d.get("last4") || "").trim();
          if ((digits || (none && r.rows.length)) && !/^\d{4}$/.test(digits)) throw new Error("צריך בדיוק 4 ספרות");
          const rows = r.rows.map((t) => (t.account || !digits ? t : { ...t, account: digits }));
          const files = S().files || [], into = fileFor(files, f.co, rows);
          const res = addFile(files, { company: f.co, label: into?.label || C().short, rows, at: new Date().toISOString(), to: r.to, slot: into?.slot });
          S().files = res.files;
          f.done = { ...res, total: rows.length };
          f.trail = [];
          x.log(res.entry.label, `קובץ נקרא: ${res.added} חיובים חדשים`);
          if (!(await x.save())) { S().files = files; throw new Error("הטלפון לא הצליח לשמור. פנה מקום באחסון ונסה שוב."); }
          if (!f) return;
          f.read = null;
          show("saved", { push: false });
        },
      };
    },
    saved: () => {
      const n = x.candidates().filter((c) => x.sameCard(c.card, f.done.entry.slot) && f.done.entry.txns.some((t) => t.account === c.account)).length;
      return {
        title: "הקובץ נקלט", noback: true,
        html: `<p class="count"><b>${f.done.added}</b> ${f.done.added === f.done.total ? "חיובים נוספו" : `חיובים חדשים. ${f.done.total - f.done.added} כבר היו`}</p>
          <p class="notice ok">${esc(C().short)} מקובץ, נכון ל-${esc(dd(f.done.entry.to || ""))}. ${n ? (n === 1 ? "זוהה מנוי אפשרי אחד." : `זוהו ${n} מנויים אפשריים.`) : "עוד לא זוהו מנויים. קובץ עם יותר חודשים עוזר."}</p>
          <p class="muted">הנתונים לא מתעדכנים לבד. אחרי 35 יום תופיע תזכורת לבחור קובץ חדש.</p>`,
        actions: btn(n ? "לבדיקת המנויים" : "לבית", "flow", n ? "go:subs" : "go:home", "primary") + btn("חיבור כרטיס נוסף", "flow", "again", "ghost"),
      };
    },
  };
  const nameOf = (slot) => { const c = S().cards.find((k) => k.slot === slot); return COMPANIES[c?.company]?.short || c?.label || "החשבון"; };
  const firstField = () => (C().methods && !f.method ? "method" : ((f.i = 0), "field"));

  /** Which of the visible steps is running, from the job's own log. */
  function progress(v, n) {
    const st = x.running()?.stages || [], last = st.at(-1)?.key || "";
    if (v.phase === "code") return 2;
    if (/^(charges|save)/.test(last) || v.phase === "done") return n - 1;
    if (/^otp/.test(last)) return n > 3 ? 2 : 1;
    if (/^card/.test(last)) return st.some((s) => /^otp/.test(s.key)) ? n - 1 : 1;
    return 0;
  }

  async function take(files) {
    const list = files.filter((q) => q?.size);
    if (!list.length) throw new Error("לא נבחר קובץ");
    if (list.length > 24) throw new Error("אפשר עד 24 קבצים בבת אחת");
    let all = null;
    for (const file of list) {
      if (file.size > 10e6) throw new Error("הקובץ גדול מדי (עד 10MB)");
      let r;
      try { r = await readStatement(new Uint8Array(await file.arrayBuffer()), { today: x.today(), engine: x.engine }); }
      catch (e) { throw new Error((list.length > 1 ? file.name + ": " : "") + e.message); }
      if (!all) { all = r; continue; }
      all.rows = [...all.rows, ...missingFrom(all.rows, r.rows, { byCard: true })].sort((a, b) => a.date.localeCompare(b.date));
      for (const k of ["refunds", "installments", "pending"]) all[k] += r[k];
      all.unread.push(...r.unread);
      if (!all.sure && r.sure) Object.assign(all, { sure: true, company: r.company });
    }
    all.accounts = [...new Set(all.rows.map((t) => t.account).filter(Boolean))];
    all.from = all.rows[0]?.date || null;
    all.to = all.rows.at(-1)?.date || null;
    all.total = Math.round(all.rows.reduce((a, t) => a + t.charged, 0) * 100) / 100;
    f.read = all;
  }

  let drawn = "";
  function show(step, { push = true } = {}) {
    if (push && f.step && f.step !== "check" && f.step !== "result") f.trail.push([f.step, f.i]);
    f.step = step;
    const s = screens[step]();
    drawn = s.html + (s.actions || "");
    // only the place is remembered across a lock, never what was typed
    if (S() && ["method", "field", "how", "cloud", "token", "file"].includes(step)) x.remember({ step: step === "field" ? "method" : step, co: f.co, method: f.method, slot: f.slot, at: Date.now() });
    else x.remember(null);
    open(s.title, s.html, s.actions || "", s.submit, { flow: true, status: s.status, back: !s.noback && f.trail.length ? back : null });
    s.ready?.();
  }
  /** The live screen. The older GitHub variant has no live progress: there the accounts page shows the result. */
  function watch() {
    if (x.verifying()) return show("check", { push: false });
    close();
    x.go("accounts");
  }
  function back() {
    const [step, i] = f.trail.pop() || ["co"];
    if (i != null) f.i = i;
    show(step, { push: false });
  }
  function begin(o) { f = { trail: [], data: {}, i: 0, ...o }; }

  return {
    active: () => !!f,
    /** The vault was locked: forget what was typed or read, keep only the remembered place. */
    drop: () => { f = null; drawn = ""; },
    closed: () => { if (!f?.step) return; // a flow that has not shown a screen yet: the event belongs to the window before it
      f = null; x.remember(null); x.seen(); },
    /** Starts at the right screen: a known company and/or an existing connection skip the questions already answered. */
    start({ co, slot, after, way, fileSlot } = {}) {
      const old = slot && S().cards.find((c) => c.slot === slot);
      begin({ co: old?.company || co, slot, after, fileSlot, method: null });
      if (after === "mail") return show("cloud");
      if (way === "file") return show("file");
      if (old) return show(firstField());
      show(f.co ? (C().kind === "card" ? "how" : S().gh ? firstField() : "cloud") : "co");
    },
    resume(m) {
      begin({ co: m.co, method: m.method, slot: m.slot });
      show(m.step === "method" ? firstField() : m.step);
    },
    check(slot) { if (!f) begin({ slot, co: S().cards.find((c) => c.slot === slot)?.company }); watch(); },
    /** A statement shared into the app from another app (Android). */
    async shared(file) {
      begin({ co: "visaCal" });
      try { await take([file]); f.fromShare = true; f.co = f.read.company; show(f.read.sure ? "preview" : "whose"); } catch (e) { close(); f = null; x.toast(e.message); }
    },
    /** Called on every redraw: the live screen follows the real run. */
    tick() {
      if (f?.step !== "check" || document.querySelector('#form input[name="otp"]') || document.querySelector('#modal [data-action="approvecode"]')) return;
      const s = screens.check();
      if (s.html + (s.actions || "") !== drawn) show("check", { push: false });
    },
    act(id) {
      const [k, v] = id.split(":");
      if (k === "exit") return close();
      if (k === "go") { close(); return x.go(v); }
      if (k === "again") { begin({}); return show("co"); }
      if (k === "co" && v) { f.co = v; f.method = null; f.slot = undefined; return show(C().kind === "card" ? "how" : S().gh ? firstField() : "cloud"); }
      if (k === "asco") { f.co = v; f.fileSlot = null; return show("preview", { push: false }); }
      if (k === "auto") return show(S().gh ? firstField() : "cloud");
      if (k === "m") { f.method = v; f.i = 0; return show("field"); }
      if (k === "retry") { const s = x.verifying()?.slot ?? f.slot; x.verifyCard(s); return watch(); }
      if (k === "fix") { f.slot = x.verifying()?.slot ?? f.slot; f.co = S().cards.find((c) => c.slot === f.slot).company; f.method = null; f.data = {}; return show(firstField()); }
      if (k === "tofile") { f.co = S().cards.find((c) => c.slot === (x.verifying()?.slot ?? f.slot)).company; return show("file"); }
      if (screens[k]) return show(k);
    },
  };
}

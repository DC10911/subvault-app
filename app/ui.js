// Everything about fitting the screen: TV mode, remote-control navigation, keeping focus, the month timeline.
const TV_UA = /\b(SMART-TV|SmartTV|Tizen.*TV|Web0S|WebOS\.TV|NetCast|HbbTV|BRAVIA|GoogleTV|Google TV|Android TV|AFT[A-Z0-9]+|CrKey|Roku|VIDAA)\b/i;
const root = document.documentElement;
const KEY = "subvault-screen"; // "tv" | "normal" | missing = by device. Not sensitive.

export const tvChoice = () => { try { return localStorage.getItem(KEY) || "auto"; } catch { return "auto"; } };
export function setTv(v) {
  try { v === "auto" ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, v); } catch {}
  detect();
}
// ---- light / dark: like the phone, unless chosen
const THEME = "subvault-theme", night = matchMedia("(prefers-color-scheme: dark)");
export const themeChoice = () => { try { return localStorage.getItem(THEME) || "auto"; } catch { return "auto"; } };
export function setTheme(v) {
  try { v === "auto" ? localStorage.removeItem(THEME) : localStorage.setItem(THEME, v); } catch {}
  paint();
}
function paint() {
  const c = themeChoice(), dark = c === "dark" || (c === "auto" && night.matches);
  root.classList.toggle("dark", dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#15151b" : "#ffffff");
}
night.addEventListener("change", paint);
paint();
export const isTv = () => root.classList.contains("tv");
export function detect() {
  const c = tvChoice();
  root.classList.toggle("tv", c === "tv" || (c === "auto" && TV_UA.test(navigator.userAgent)));
  const rem = parseFloat(getComputedStyle(root).fontSize) || 16;
  const main = document.getElementById("main");
  root.classList.toggle("wide", main.clientWidth / rem >= 44); // enough room for the 31-day timeline
  placeLabels();
}

// ---- remote control / arrow keys
const FOCUSABLE = 'button:not([disabled]),a[href],input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea,summary';
const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; };
export function nextFocus(from, dir, list) {
  const a = from.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  let best = null, score = Infinity;
  for (const el of list) {
    if (el === from) continue;
    const b = el.getBoundingClientRect(), dx = b.left + b.width / 2 - ax, dy = b.top + b.height / 2 - ay;
    const horizontal = dir === "ArrowLeft" || dir === "ArrowRight";
    const gap = dir === "ArrowLeft" ? a.left - b.right : dir === "ArrowRight" ? b.left - a.right : dir === "ArrowUp" ? a.top - b.bottom : b.top - a.bottom;
    if (gap < -2) continue;
    const overlap = horizontal ? Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) : Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const s = Math.max(gap, 0) + (overlap > 0 ? 0 : 2 * -overlap + 40) + Math.abs(horizontal ? dy : dx) * 0.2;
    if (s < score) { score = s; best = el; }
  }
  return best;
}
addEventListener("keydown", (e) => {
  if (!e.key.startsWith("Arrow") || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const cur = document.activeElement, idle = !cur || cur === document.body || cur.tagName === "DIALOG";
  if (idle && !isTv()) return; // on a computer the arrows keep scrolling the page
  const sideways = e.key === "ArrowLeft" || e.key === "ArrowRight";
  if (cur?.matches?.("textarea")) return;
  if (cur?.matches?.("input:not([type=checkbox])") && sideways) return;
  if (cur?.matches?.("select") && !sideways) return;
  const modal = document.querySelector("dialog[open]");
  const list = [...(modal || document).querySelectorAll(FOCUSABLE)].filter(shown);
  const to = idle ? list.find((x) => x.closest(modal ? "dialog" : "#main")) || list[0] : nextFocus(cur, e.key, list);
  if (!to) return;
  e.preventDefault();
  to.focus({ preventScroll: true });
  to.scrollIntoView({ block: "nearest", inline: "nearest" });
});

/** Pages are redrawn when data arrives; the focused control and opened details must survive that. */
export function keepPlace(draw) {
  const f = document.activeElement?.closest?.("#main button, #main a, #main input, #main select, #main summary");
  const sig = (x) => x.tagName + "|" + (x.id || (x.dataset.action ? x.dataset.action + ":" + x.dataset.id : x.getAttribute("href") || x.textContent));
  const main = document.getElementById("main"), was = f && sig(f);
  const opened = new Map([...main.querySelectorAll("details")].map((d) => [d.querySelector("summary")?.textContent, d.open]));
  const y = scrollY;
  draw();
  for (const d of main.querySelectorAll("details")) { const o = opened.get(d.querySelector("summary")?.textContent); if (o !== undefined) d.open = o; }
  if (was) [...main.querySelectorAll("button,a,input,select,summary")].find((x) => sig(x) === was)?.focus({ preventScroll: true });
  if (scrollY !== y) scrollTo(0, y);
  detect();
}

/** Bar sizes come from data attributes (the page's security policy forbids inline styles). Crowded labels move up. */
function placeLabels() {
  for (const e of document.querySelectorAll("[data-size]")) e.style.setProperty("--size", e.dataset.size + "%");
  if (!root.classList.contains("wide")) return;
  // the bars themselves are obstacles too: a label never covers the bar next to it
  const bars = [...document.querySelectorAll(".days .bar")].map((e) => { const r = e.getBoundingClientRect(); return { of: e, left: r.left + 4, right: r.right - 4, top: r.bottom - (r.height * Number(e.dataset.size)) / 100 - 4, bottom: r.bottom }; });
  const done = [];
  const labels = [...document.querySelectorAll(".days .lab")].map((e) => ((e.style.setProperty("--lift", "0px")), e)).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).reverse();
  for (const e of labels) {
    let lift = 0;
    for (let i = 0; i < 20; i++) {
      const r = e.getBoundingClientRect();
      const hit = [...done, ...bars.filter((b) => b.of !== e.parentElement)].find((o) => r.left < o.right + 4 && o.left < r.right + 4 && r.top < o.bottom + 2 && o.top < r.bottom + 2);
      if (!hit) break;
      lift += r.bottom - hit.top + 4;
      e.style.setProperty("--lift", lift + "px");
    }
    e.classList.toggle("lifted", lift > 0);
    done.push(e.getBoundingClientRect());
  }
}
let t = 0;
addEventListener("resize", () => { cancelAnimationFrame(t); t = requestAnimationFrame(detect); });
document.fonts?.ready.then(detect);
detect();

// Planning of the automatic bank check inside GitLab's free allowance. Pure functions.
// GitLab.com Free: 400 compute minutes a month, and one schedule may start at most 24 pipelines a day.
export const FREE_MINUTES = 400;
export const RESERVE = 100; // kept for the daily full sync, manual syncs and cancellation e-mails
export const GUESS_SECS = 150; // used only until the first real automatic check was measured

/** Compute minutes a month for n checks a day, each taking `secs`. */
export const monthlyMinutes = (n, secs) => Math.round((n * 31 * secs) / 60);
/** The most checks a day that stay inside the free allowance. */
export const maxPerDay = (secs) => Math.max(1, Math.min(24, Math.floor(((FREE_MINUTES - RESERVE) * 60) / (31 * secs))));

/** Checks spread over the hours in which money usually moves (08:00–22:00); from 16 a day on, around the clock. */
export function cronFor(n) {
  if (n >= 24) return "37 * * * *";
  const hours = n <= 1 ? [20] : [...new Set(Array.from({ length: Math.min(n, 15) }, (_, i) => Math.round(8 + (i * 14) / (Math.min(n, 15) - 1))))];
  return `37 ${hours.join(",")} * * *`;
}
export function options(secs) {
  const best = maxPerDay(secs);
  return [...new Set([Math.min(2, best), best, 15, 24])].sort((a, b) => a - b).map((n) => ({
    n, best: n === best, minutes: monthlyMinutes(n, secs), fits: n <= best,
    label: n === 24 ? "כל שעה, כל היממה" : n === 15 ? "כל שעה, 8:00–22:00" : n === 1 ? "פעם ביום" : n === 2 ? "פעמיים ביום" : `${n} פעמים ביום`,
  }));
}

// Meropenem dispensing arithmetic (pure functions, no DOM).
// Vials per dose = whole vials needed to cover one dose. A dose above the vial size takes more than one vial:
// 560 mg is 2 x 500 mg vials, or 1 x 1000 mg vial.
export const VIALS = [1000, 500];
export const vialsPerDose = (doseMg, vialMg) => (doseMg > 0 && vialMg > 0) ? Math.max(1, Math.ceil(doseMg / vialMg)) : 0;

const pad = (n) => String(n).padStart(2, '0');
export const parseDate = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
export const fmtISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const addDaysISO = (s, n) => { const d = parseDate(s); if (!d) return ''; d.setDate(d.getDate() + n); return fmtISO(d); };
export const isThursday = (s) => { const d = parseDate(s); return !!d && d.getDay() === 4; };
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const weekdayName = (s) => { const d = parseDate(s); return d ? WEEKDAYS[d.getDay()] : ''; };

// Dates of the stay: start date and the following days (days = length of stay).
export function stayDates(start, days) { const out = []; if (!parseDate(start) || !(days >= 1)) return out; for (let i = 0; i < days; i++) out.push(addDaysISO(start, i)); return out; }

// Days that count twice: every Thursday in the stay (when thursdayDouble) and any holiday the user marked. A day counts once even if it is both.
export function doubleDays(start, days, holidays = [], thursdayDouble = true) {
  const hol = new Set(holidays || []);
  return stayDates(start, days).filter(d => (thursdayDouble && isThursday(d)) || hol.has(d));
}

// Full calculation for one entry.
// Dispensing is daily, one day at a time. On the last day of the stay the next day's dose is handed out too when
// that last day is a Thursday (Friday is covered) or when the following day is a holiday (and so on across consecutive holidays).
export function extraDays(start, days, holidays = [], thursdayDouble = true) {
  const st = stayDates(start, days); if (!st.length) return [];
  const hol = new Set(holidays || []); const out = [];
  let cur = st[st.length - 1];
  if (thursdayDouble && isThursday(cur)) { cur = addDaysISO(cur, 1); out.push(cur); }
  for (let nx = addDaysISO(cur, 1); hol.has(nx); nx = addDaysISO(nx, 1)) { out.push(nx); cur = nx; }
  return out;
}
export function calcSupply({ dose, freq, days, start, vial, holidays = [], thursdayDouble = true }) {
  const d = Number(dose), f = Number(freq), n = Number(days);
  if (!(d > 0) || !(f >= 1) || !(n >= 1)) return null;
  const per = vialsPerDose(d, vial);
  const dbl = extraDays(start, n, holidays, thursdayDouble);
  const countedDays = n + dbl.length; const doses = f * countedDays; const vials = per * doses;
  return { perDose: per, doubleDays: dbl, countedDays, doses, vials, vial,
    qty1g: vial === 1000 ? vials : null, qty500: vial === 500 ? vials : null };
}

// Age is kept in years (as in the paper form); months and days are converted, never below 0.1 for a baby.
export function ageToYears(value, unit) {
  const v = Number(value); if (!(v >= 0)) return null;
  const y = unit === 'months' ? v / 12 : unit === 'days' ? v / 365 : v;
  return unit === 'years' ? Math.round(y * 10) / 10 : Math.max(0.1, Math.round(y * 10) / 10);
}

// Typed dates, day first: "4 12 26", "4/12/2026", "041226", "04122026", "4.12" (this year), "4" (this month). Returns an ISO date or ''.
export function parseDateInput(text, today = new Date()) {
  const t = String(text || '').trim(); if (!t) return '';
  const parts = t.split(/[^0-9]+/).filter(Boolean); let d, m, y;
  const ok = (x) => x !== undefined && x !== '';
  if (parts.length >= 3) [d, m, y] = parts;
  else if (parts.length === 2) [d, m] = parts;
  else if (parts.length === 1) {
    const g = parts[0];
    if (g.length <= 2) d = g;
    else if (g.length === 3) { if (+g.slice(1) <= 12) { d = g[0]; m = g.slice(1); } else { d = g.slice(0, 2); m = g[2]; } }
    else if (g.length === 4) { d = g.slice(0, 2); m = g.slice(2); }
    else if (g.length === 5) { if (+g.slice(1, 3) <= 12) { d = g[0]; m = g.slice(1, 3); y = g.slice(3); } else { d = g.slice(0, 2); m = g[2]; y = g.slice(3); } }
    else if (g.length === 6) { d = g.slice(0, 2); m = g.slice(2, 4); y = g.slice(4); }
    else if (g.length === 8) { d = g.slice(0, 2); m = g.slice(2, 4); y = g.slice(4); }
    else return '';
  } else return '';
  const dd = +d, mm = ok(m) ? +m : today.getMonth() + 1; let yy = ok(y) ? +y : today.getFullYear();
  if (ok(y) && String(y).length <= 2) yy = 2000 + yy; else if (ok(y) && String(y).length !== 4) return '';
  if (!(dd >= 1 && mm >= 1 && mm <= 12 && yy >= 2000 && yy <= 2100)) return '';
  const dt = new Date(yy, mm - 1, dd); if (dt.getFullYear() !== yy || dt.getMonth() !== mm - 1 || dt.getDate() !== dd) return '';
  return fmtISO(dt);
}

// Periods of one patient/regimen, sorted by date. A day already dispensed by an earlier period (a Thursday or holiday
// covering the next day) is not counted again. Adds effCounted and effVials to every period.
export function dedupePeriods(ps) {
  const covered = new Set();
  ps.forEach(e => {
    const own = [...stayDates(e.startDate, e.days), ...extraDays(e.startDate, e.days, e.holidays, e.thursdayDouble !== false)];
    const fresh = [...new Set(own)].filter(d => !covered.has(d)); own.forEach(d => covered.add(d));
    const adv = new Set(extraDays(e.startDate, e.days, e.holidays, e.thursdayDouble !== false));
    e.effCounted = fresh.length; e.effVials = (e.perDose || 1) * e.freq * fresh.length; e.freshDays = fresh; e.advanceDays = fresh.filter(d => adv.has(d)).length;
  });
  return ps;
}

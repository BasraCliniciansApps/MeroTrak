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
export function calcSupply({ dose, freq, days, start, vial, holidays = [], thursdayDouble = true }) {
  const d = Number(dose), f = Number(freq), n = Number(days);
  if (!(d > 0) || !(f >= 1) || !(n >= 1)) return null;
  const per = vialsPerDose(d, vial); const dbl = doubleDays(start, n, holidays, thursdayDouble);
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

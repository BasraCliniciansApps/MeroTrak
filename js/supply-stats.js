// Statistics of the Dispensing tab (one month, plus a 12-month consumption trend). Pure functions: the caller supplies the
// grouped entries (periods already de-duplicated by dedupePeriods) and the register orders, so everything is computed from the data.
import { normName, wardLabel, statusKey, CULTURE_RESULTS } from './config.js';
import { stayDates } from './supply-calc.js';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEK_ORDER = [6, 0, 1, 2, 3, 4, 5]; // Saturday first
const dayNum = (iso) => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
const quant = (a, q) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const i = (s.length - 1) * q; const lo = Math.floor(i); return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo); };
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const addMonths = (ym, n) => { const d = new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const sum = (a) => a.reduce((x, y) => x + y, 0);
export const ageDaysOf = (e) => { const v = Number(e.ageValue); if (e.ageUnit === 'days' && v > 0) return v; if (e.ageUnit === 'months' && v > 0) return v * 30.4; if (v > 0) return v * 365.25; return Number(e.ageYears) > 0 ? Number(e.ageYears) * 365.25 : null; };
export const ageGroupOf = (days) => days == null ? 'Not recorded' : days < 28 ? 'Neonate (<28 days)' : days < 365.25 ? 'Infant (<1 year)' : days < 12 * 365.25 ? 'Child (1-11 years)' : days < 18 * 365.25 ? 'Adolescent (12-17 years)' : days < 65 * 365.25 ? 'Adult (18-64 years)' : 'Older adult (65+ years)';
const AGE_ORDER = ['Neonate (<28 days)', 'Infant (<1 year)', 'Child (1-11 years)', 'Adolescent (12-17 years)', 'Adult (18-64 years)', 'Older adult (65+ years)', 'Not recorded'];
const COURSE = [['1 to 3 days', 1, 3], ['4 to 7 days', 4, 7], ['8 to 14 days', 8, 14], ['More than 14 days', 15, Infinity]];

// groups: this month's groups. groupsFor(ym): the groups of any month. orders: register orders (may be empty). ordersFrom: first date the orders cover.
export function buildSupplyStats({ ym, groups, groupsFor, orders = [], ordersFrom = '' }) {
  const pat = new Map();
  groups.forEach(g => {
    const k = normName(g.last.patientName); let r = pat.get(k);
    if (!r) { r = { name: g.last.patientName, sex: '', ageDays: null, days: 0, vials: 0, noSens: false, renal: false, noForm: false, ward: '', first: g.periods[0].startDate, linked: false, stay: new Set() }; pat.set(k, r); }
    r.sex = g.last.sex || r.sex; const ad = ageDaysOf(g.last); if (ad != null) r.ageDays = ad; if (g.last.ward) r.ward = g.last.ward;
    r.days += sum(g.periods.map(p => p.effCounted)); r.vials += g.vials; g.periods.forEach(p => stayDates(p.startDate, p.days).forEach(d => r.stay.add(d)));
    if (g.periods.some(p => p.sens === 'No')) r.noSens = true; if (g.periods.some(p => p.renalAdj)) r.renal = true; if (g.periods.some(p => p.noForm)) r.noForm = true; if (g.periods.some(p => p.orderId)) r.linked = true;
    if (g.periods[0].startDate < r.first) r.first = g.periods[0].startDate;
  });
  const ps = [...pat.values()]; const n = ps.length; const adj = new Map(); [addMonths(ym, -1), addMonths(ym, 1)].forEach(m => (groupsFor(m) || []).forEach(g => { const k = normName(g.last.patientName); if (!pat.has(k)) return; if (!adj.has(k)) adj.set(k, new Set()); g.periods.forEach(p => stayDates(p.startDate, p.days).forEach(d => adj.get(k).add(d))); }));
  // course length = the unbroken run of days (gaps of up to 2 days, for a weekend) that touches this month, counted across the neighbouring months
  ps.forEach(r => { r.monthN = r.stay.size; const k = normName(r.name); const all = [...new Set([...r.stay, ...(adj.get(k) || [])])].sort(); const runs = []; all.forEach(d => { const last = runs[runs.length - 1]; if (last && dayNum(d) - dayNum(last[last.length - 1]) <= 2) last.push(d); else runs.push([d]); }); r.stayN = runs.filter(run => run.some(d => r.stay.has(d))).reduce((a, run) => a + run.length, 0) || r.monthN; });
  const pills = { patients: n, rows: groups.length, g1: 0, g5: 0, days: 0 };
  const dx = new Map(); const reg = new Map(); const wardV = new Map(); const wardP = new Map(); const regW = new Map(); const wardR = new Map(); const regV = new Map();
  let prescribed = 0, dispensed = 0, advance = 0, perDoseVials = 0;
  groups.forEach(g => {
    if (g.last.vial === 1000) pills.g1 += g.vials; else pills.g5 += g.vials; 
    const k = normName(g.last.patientName); const d = (g.last.diagnosis || '').trim();
    if (d) { const dk = d.toLowerCase(); if (!dx.has(dk)) dx.set(dk, { label: d, set: new Set() }); dx.get(dk).set.add(k); }
    const rk = `${g.last.dose} mg \u00d7 ${g.last.freq}`; if (!reg.has(rk)) reg.set(rk, new Set()); reg.get(rk).add(k);
    const pw = pat.get(k).ward; const wl = pw ? wardLabel(pw) : 'Not recorded'; if (!regW.has(rk)) regW.set(rk, new Map()); if (!regW.get(rk).has(wl)) regW.get(rk).set(wl, new Set()); regW.get(rk).get(wl).add(k);
    if (!wardR.has(wl)) wardR.set(wl, new Map()); wardR.get(wl).set(rk, (wardR.get(wl).get(rk) || 0) + g.vials); regV.set(rk, (regV.get(rk) || 0) + g.vials);
    const wk = pw || ''; wardV.set(wk, (wardV.get(wk) || 0) + g.vials);
    g.periods.forEach(p => {
      prescribed += (Number(p.dose) || 0) * (Number(p.freq) || 0) * p.effCounted; dispensed += p.effVials * (Number(p.vial) || 0);
      advance += (p.perDose || 1) * p.freq * (p.advanceDays || 0);
    });
    perDoseVials += 0;
  });
  ps.forEach(r => { wardP.set(r.ward, (wardP.get(r.ward) || 0) + 1); });
  const wardG = new Map(); groups.forEach(g => { const w = pat.get(normName(g.last.patientName)).ward || ''; const x = wardG.get(w) || { g1: 0, g5: 0 }; if (g.last.vial === 1000) x.g1 += g.vials; else x.g5 += g.vials; wardG.set(w, x); });
  const wardVials = [...wardG.entries()].map(([w, x]) => ({ ward: w ? wardLabel(w) : 'Not recorded', g1: x.g1, g5: x.g5, patients: wardP.get(w) || 0 })).sort((a, b) => (b.g1 + b.g5) - (a.g1 + a.g5));
  const totalVials = pills.g1 + pills.g5; pills.days = sum(ps.map(r => r.monthN));
  // 12-month consumption ending in the chosen month
  const trend = []; for (let i = 11; i >= 0; i--) { const m = addMonths(ym, -i); const gs = groupsFor(m); trend.push({ ym: m, g1: sum(gs.filter(g => g.last.vial === 1000).map(g => g.vials)), g5: sum(gs.filter(g => g.last.vial === 500).map(g => g.vials)) }); }
  const course = COURSE.map(([label, lo, hi]) => [label, ps.filter(r => r.stayN >= lo && r.stayN <= hi).length]);
  const stayW = new Map(); ps.forEach(r => { const k = r.ward || ''; if (!stayW.has(k)) stayW.set(k, []); stayW.get(k).push(r.stayN); });
  const stayByWard = [...stayW.entries()].map(([w, a]) => ({ ward: w ? wardLabel(w) : 'Not recorded', n: a.length, mean: sum(a) / a.length, median: median(a), min: Math.min(...a), max: Math.max(...a) })).sort((a, b) => b.n - a.n || b.mean - a.mean);
  const ages = new Map(); ps.forEach(r => { const gname = ageGroupOf(r.ageDays); ages.set(gname, (ages.get(gname) || 0) + 1); });
  const ageList = AGE_ORDER.filter(a => ages.has(a)).map(a => [a, ages.get(a)]);
  const knownAges = ps.map(r => r.ageDays).filter(a => a != null);
  // register / laboratory link
  const monthStart = ym + '-01'; const covered = !!ordersFrom && monthStart >= ordersFrom;
  let link = null;
  if (covered) {
    const by = new Map(); orders.forEach(o => { const k = normName(o.patientName); if (!by.has(k)) by.set(k, []); by.get(k).push(o); });
    let withReq = 0, received = 0, result = 0; const lags = []; const without = [];
    pat.forEach((r, k) => {
      const os = (by.get(k) || []).filter(o => o.orderDate && Math.abs(dayNum(o.orderDate) - dayNum(r.first)) <= 30);
      if (!os.length && !r.linked) { without.push(r.name); return; }
      withReq++; if (os.some(o => statusKey(o) === 'confirmed')) received++; if (os.some(o => CULTURE_RESULTS[o.cultureResult])) result++;
      const earliest = os.map(o => o.orderDate).sort()[0]; if (earliest) lags.push(dayNum(r.first) - dayNum(earliest));
    });
    link = { withReq, received, result, without, lagMedian: median(lags) };
  }
  return {
    pills: { ...pills, total: totalVials, avgStay: n ? sum(ps.map(r => r.stayN)) / n : 0, avgMonthDays: n ? sum(ps.map(r => r.monthN)) / n : 0, medianStay: median(ps.map(r => r.stayN)), male: ps.filter(r => r.sex === 'M').length, female: ps.filter(r => r.sex === 'F').length, avgAgeYears: knownAges.length ? sum(knownAges) / knownAges.length / 365.25 : null, medianAgeDays: quant(knownAges, 0.5), q1AgeDays: quant(knownAges, 0.25), q3AgeDays: quant(knownAges, 0.75), avgAgeDays: knownAges.length ? sum(knownAges) / knownAges.length : null },
    n, rows: groups.length, trend, course, stayByWard, wardVials, ageList, link, covered,
    compliance: [['Sensitivity test marked as requested', n - ps.filter(r => r.noSens).length], ['Official form', n - ps.filter(r => r.noForm).length], ['Renal dose change', ps.filter(r => r.renal).length]],
    waste: { prescribed, dispensed, waste: Math.max(0, dispensed - prescribed), advance, advancePct: totalVials ? advance / totalVials * 100 : 0 },
    regStack: (() => { const top = [...reg.entries()].map(([k, x]) => [k, x.size]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(r => r[0]); const wards = [...new Set(top.flatMap(r => [...regW.get(r).keys()]))].sort(); return { regs: top, wards, data: wards.map(w => top.map(r => (regW.get(r).get(w) || new Set()).size)) }; })(),
    wardStack: (() => { const top = [...regV.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6).map(r => r[0]); const wards = wardVials.map(w => w.ward); const rows = wards.map(w => { const m = wardR.get(w) || new Map(); const vals = top.map(r => m.get(r) || 0); const other = [...m.entries()].filter(([r]) => !top.includes(r)).reduce((a, [, v]) => a + v, 0); return [...vals, other]; }); const hasOther = rows.some(r => r[r.length - 1] > 0); return { regs: hasOther ? [...top, 'Other'] : top, wards, data: rows.map(r => hasOther ? r : r.slice(0, -1)) }; })(),
    wards: [...wardV.entries()].map(([w, v]) => [w ? wardLabel(w) : 'Not recorded', v, wardP.get(w) || 0]).sort((a, b) => b[1] - a[1]),
    dx: [...dx.values()].map(v => [v.label, v.set.size]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5),
    reg: [...reg.entries()].map(([k, s]) => [k, s.size]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5)
  };
}

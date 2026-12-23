// Statistics of the Dispensing tab (one month, plus a 12-month consumption trend). Pure functions: the caller supplies the
// grouped entries (periods already de-duplicated by dedupePeriods) and the register orders, so everything is computed from the data.
import { normName, wardLabel, esc, statusKey, CULTURE_RESULTS } from './config.js';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEK_ORDER = [6, 0, 1, 2, 3, 4, 5]; // Saturday first
const dayNum = (iso) => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const addMonths = (ym, n) => { const d = new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const sum = (a) => a.reduce((x, y) => x + y, 0);
export const ageDaysOf = (e) => { const v = Number(e.ageValue); if (e.ageUnit === 'days' && v > 0) return v; if (e.ageUnit === 'months' && v > 0) return v * 30.4; if (v > 0) return v * 365.25; return Number(e.ageYears) > 0 ? Number(e.ageYears) * 365.25 : null; };
export const ageGroupOf = (days) => days == null ? 'Not recorded' : days < 28 ? 'Neonate (under 28 days)' : days < 365.25 ? 'Infant (28 days to under 1 year)' : days < 12 * 365.25 ? 'Child (1 to under 12 years)' : days < 18 * 365.25 ? 'Adolescent (12 to under 18 years)' : days < 65 * 365.25 ? 'Adult (18 to under 65 years)' : 'Older adult (65 years and over)';
const AGE_ORDER = ['Neonate (under 28 days)', 'Infant (28 days to under 1 year)', 'Child (1 to under 12 years)', 'Adolescent (12 to under 18 years)', 'Adult (18 to under 65 years)', 'Older adult (65 years and over)', 'Not recorded'];
const COURSE = [['1 to 3 days', 1, 3], ['4 to 7 days', 4, 7], ['8 to 14 days', 8, 14], ['More than 14 days', 15, Infinity]];

// groups: this month's groups. groupsFor(ym): the groups of any month. orders: register orders (may be empty). ordersFrom: first date the orders cover.
export function buildSupplyStats({ ym, groups, groupsFor, orders = [], ordersFrom = '' }) {
  const pat = new Map();
  groups.forEach(g => {
    const k = normName(g.last.patientName); let r = pat.get(k);
    if (!r) { r = { name: g.last.patientName, sex: '', ageDays: null, days: 0, vials: 0, noSens: false, renal: false, noForm: false, ward: '', first: g.periods[0].startDate, linked: false }; pat.set(k, r); }
    r.sex = g.last.sex || r.sex; const ad = ageDaysOf(g.last); if (ad != null) r.ageDays = ad; if (g.last.ward) r.ward = g.last.ward;
    r.days += sum(g.periods.map(p => p.effCounted)); r.vials += g.vials;
    if (g.periods.some(p => p.sens === 'No')) r.noSens = true; if (g.periods.some(p => p.renalAdj)) r.renal = true; if (g.periods.some(p => p.noForm)) r.noForm = true; if (g.periods.some(p => p.orderId)) r.linked = true;
    if (g.periods[0].startDate < r.first) r.first = g.periods[0].startDate;
  });
  const ps = [...pat.values()]; const n = ps.length;
  const pills = { patients: n, rows: groups.length, g1: 0, g5: 0, days: 0 };
  const dx = new Map(); const reg = new Map(); const wardV = new Map(); const wardP = new Map(); const wd = new Array(7).fill(0);
  let prescribed = 0, dispensed = 0, advance = 0, perDoseVials = 0;
  groups.forEach(g => {
    if (g.last.vial === 1000) pills.g1 += g.vials; else pills.g5 += g.vials; pills.days += sum(g.periods.map(p => p.effCounted));
    const k = normName(g.last.patientName); const d = (g.last.diagnosis || '').trim();
    if (d) { const dk = d.toLowerCase(); if (!dx.has(dk)) dx.set(dk, { label: d, set: new Set() }); dx.get(dk).set.add(k); }
    const rk = `${g.last.dose} mg \u00d7 ${g.last.freq}`; if (!reg.has(rk)) reg.set(rk, new Set()); reg.get(rk).add(k);
    const wk = g.last.ward || ''; wardV.set(wk, (wardV.get(wk) || 0) + g.vials);
    g.periods.forEach(p => {
      prescribed += (Number(p.dose) || 0) * (Number(p.freq) || 0) * p.effCounted; dispensed += p.effVials * (Number(p.vial) || 0);
      advance += (p.perDose || 1) * p.freq * (p.advanceDays || 0);
      (p.freshDays || []).forEach(day => { const w = new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)).getDay(); wd[w] += (p.perDose || 1) * p.freq; });
    });
    perDoseVials += 0;
  });
  ps.forEach(r => { wardP.set(r.ward, (wardP.get(r.ward) || 0) + 1); });
  const totalVials = pills.g1 + pills.g5;
  // 12-month consumption ending in the chosen month
  const trend = []; for (let i = 11; i >= 0; i--) { const m = addMonths(ym, -i); const gs = groupsFor(m); trend.push({ ym: m, g1: sum(gs.filter(g => g.last.vial === 1000).map(g => g.vials)), g5: sum(gs.filter(g => g.last.vial === 500).map(g => g.vials)) }); }
  const course = COURSE.map(([label, lo, hi]) => [label, ps.filter(r => r.days >= lo && r.days <= hi).length]);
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
    pills: { ...pills, total: totalVials, avgDays: n ? pills.days / n : 0, medianCourse: median(ps.map(r => r.days)), male: ps.filter(r => r.sex === 'M').length, female: ps.filter(r => r.sex === 'F').length, avgAgeYears: knownAges.length ? sum(knownAges) / knownAges.length / 365.25 : null },
    n, trend, course, ageList, link, covered,
    compliance: [['Sensitivity test requested', n - ps.filter(r => r.noSens).length], ['Official form available', n - ps.filter(r => r.noForm).length], ['Need renal dose modification', ps.filter(r => r.renal).length]],
    waste: { prescribed, dispensed, waste: Math.max(0, dispensed - prescribed), advance, advancePct: totalVials ? advance / totalVials * 100 : 0 },
    weekday: WEEK_ORDER.map(i => [DAY_NAMES[i], wd[i]]),
    wards: [...wardV.entries()].map(([w, v]) => [w ? wardLabel(w) : 'Not recorded', v, wardP.get(w) || 0]).sort((a, b) => b[1] - a[1]),
    dx: [...dx.values()].map(v => [v.label, v.set.size]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5),
    reg: [...reg.entries()].map(([k, s]) => [k, s.size]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5)
  };
}

// ---- rendering ----
const bar = (name, text, frac, extra = '') => `<div class="st-row"><span class="st-name" dir="auto">${esc(name)}</span><span class="st-n">${esc(text)}</span><span class="st-track"><span class="st-fill" style="width:${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%"></span>${extra}</span></div>`;
const title = (t) => `<div class="st-title">${esc(t)}</div>`;
const pct = (a, b) => b ? `${Math.round(a / b * 100)}%` : '-';
const fmt1 = (x) => (Math.round(x * 10) / 10).toString();
const list = (items) => `<ul class="hint-list mb-0">${items.map(i => `<li>${i}</li>`).join('')}</ul>`;

export function renderSupplyStats(s, monthLabel) {
  if (!s.n) return '<div class="text-muted small">No entries in this month.</div>';
  const p = s.pills;
  const pills = [['Patients', s.n], ['Total vials', p.total], ['Dispensed days', p.days], ['Avg days per patient', fmt1(p.avgDays)], ['Median course (days)', p.medianCourse == null ? '-' : fmt1(p.medianCourse)], ['Male', p.male], ['Female', p.female], ['Avg age (years)', p.avgAgeYears == null ? '-' : fmt1(p.avgAgeYears)]];
  const mx = Math.max(1, ...s.trend.map(t => t.g1 + t.g5));
  const trend = s.trend.map(t => { const tot = t.g1 + t.g5; return `<div class="st-row"><span class="st-name">${esc(monthLabel(t.ym))}</span><span class="st-n">${tot ? `${t.g1} \u00d7 1 g \u00b7 ${t.g5} \u00d7 500 mg` : '-'}</span><span class="st-track"><span class="st-fill" style="width:${tot ? t.g1 / mx * 100 : 0}%"></span><span class="st-fill alt" style="width:${tot ? t.g5 / mx * 100 : 0}%"></span></span></div>`; }).join('');
  const wmx = Math.max(1, ...s.wards.map(w => w[1])); const dmx = Math.max(1, ...s.weekday.map(w => w[1])); const cmx = Math.max(1, ...s.course.map(c => c[1])); const amx = Math.max(1, ...s.ageList.map(a => a[1]));
  const wasteList = [`Prescribed: ${Math.round(s.waste.prescribed).toLocaleString('en')} mg`, `Dispensed in vials: ${Math.round(s.waste.dispensed).toLocaleString('en')} mg`, `Unused in vials: ${Math.round(s.waste.waste).toLocaleString('en')} mg (${pct(s.waste.waste, s.waste.dispensed)})`, `Advance doses: ${s.waste.advance} vials (${fmt1(s.waste.advancePct)}%)`];
  let link;
  if (!s.covered) link = '<div class="text-muted small">The register data for this month is not loaded.</div>';
  else {
    const l = s.link; const rows = [bar('With a register request', `${l.withReq} of ${s.n}`, l.withReq / s.n), bar('Sample received by the laboratory', `${l.received} of ${s.n}`, l.received / s.n), bar('Culture result recorded', `${l.result} of ${s.n}`, l.result / s.n)].join('');
    const lag = l.lagMedian == null ? '' : list([`Median time from the request to the first dispensing: ${fmt1(l.lagMedian)} day${Math.abs(l.lagMedian) === 1 ? '' : 's'}`]);
    const wo = l.without.length ? `<details class="mt-2"><summary class="small">Dispensed without a register request (${l.without.length})</summary><div class="small mt-1" dir="auto">${l.without.slice(0, 15).map(esc).join(' \u00b7 ')}${l.without.length > 15 ? ' \u2026' : ''}</div></details>` : '';
    link = rows + lag + wo;
  }
  return `<div class="sp-sum">${pills.map(([l, v]) => `<div class="pill"><b>${v}</b>${l}</div>`).join('')}</div>
    ${title('Monthly consumption (vials, last 12 months)')}<div class="st-legend"><span><i class="st-key"></i>1 g vials</span><span><i class="st-key alt"></i>500 mg vials</span></div>${trend}
    ${title('By ward (vials and patients)')}${s.wards.slice(0, 8).map(w => bar(w[0], `${w[1]} vials \u00b7 ${w[2]} pt`, w[1] / wmx)).join('')}
    ${title('Course length (days dispensed this month, per patient)')}${s.course.map(c => bar(c[0], c[1], c[1] / cmx)).join('')}
    ${title('Age groups (patients)')}${s.ageList.map(a => bar(a[0], a[1], a[1] / amx)).join('')}
    ${title('Compliance (patients)')}${s.compliance.map(c => bar(c[0], `${c[1]} of ${s.n} (${pct(c[1], s.n)})`, c[1] / s.n)).join('')}
    ${title('Prescribed versus dispensed')}${list(wasteList)}<div class="small text-muted mt-1">Advance doses are the Friday and holiday doses handed out the day before.</div>
    ${title('Vials by weekday (day the dose is due)')}${s.weekday.map(w => bar(w[0], w[1], w[1] / dmx)).join('')}
    ${title('Link with the register and laboratory')}${link}
    ${title('Top diagnoses (patients)')}${s.dx.length ? s.dx.map(d => bar(d[0], d[1], d[1] / Math.max(1, s.dx[0][1]))).join('') : '<div class="text-muted small">No data.</div>'}
    ${title('Regimens (patients)')}${s.reg.map(d => bar(d[0], d[1], d[1] / Math.max(1, s.reg[0][1]))).join('')}`;
}

// Pure analytics (no DOM, no Firebase) so it can be unit-tested in Node.
// Everything is computed from the supplied records; nothing is hardcoded from real data.
import { statusKey, REASONS, normName, CULTURE_RESULTS } from './config.js';
import { parseServiceDetails, SERVICE_TIMINGS } from './legacy.js';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

export function toMs(ts) {
  if (!ts) return null;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.toDate === 'function') return ts.toDate().getTime();
  if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  const t = new Date(ts).getTime();
  return isNaN(t) ? null : t;
}

// ---- date helpers (string based, timezone safe) ----
const pad = (n) => String(n).padStart(2, '0');
const utc = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const iso = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
export const addDays = (s, n) => iso(utc(s) + n * DAY);
export const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / DAY) + 1;
export const monthRange = (ym) => { const [y, m] = ym.split('-').map(Number); return { start: `${y}-${pad(m)}-01`, end: iso(Date.UTC(y, m, 0)) }; };
export const yearRange = (y) => ({ start: `${y}-01-01`, end: `${y}-12-31` });

export function previousRange(kind, start, end) {
  if (kind === 'month') { const [y, m] = start.split('-').map(Number); const pm = m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`; return monthRange(pm); }
  if (kind === 'year') return yearRange(Number(start.slice(0, 4)) - 1);
  const n = daysBetween(start, end);
  return { start: addDays(start, -n), end: addDays(start, -1) };
}

// ---- normalisation ----
let doctorAliases = {};
export const setDoctorAliases = (m) => { doctorAliases = m && typeof m === 'object' ? m : {}; };
export function normalize(o) {
  const status = statusKey(o);
  const sent = status !== 'not_sent';
  const timing = sent ? (['before', 'after', 'unknown'].includes(o.sampleTiming) ? o.sampleTiming : 'unknown') : null;
  let reason = null;
  if (!sent) reason = (o.status === 'doctor_refused' || !o.notSentReason) ? 'doctor_refused' : (REASONS[o.notSentReason] ? o.notSentReason : 'other');
  const createdMs = toMs(o.createdAt);
  const labMs = toMs(o.labAt) || toMs(o.updatedAt);
  const answered = sent && status !== 'pending';
  const responseHours = (answered && createdMs && labMs && labMs >= createdMs) ? (labMs - createdMs) / HOUR : null;
  return {
    id: o.id, raw: o, status, sent, timing, reason,
    ward: String(o.ward || '').trim(), doctor: (() => { const d = String(o.doctorName || '').trim(); return Object.prototype.hasOwnProperty.call(doctorAliases, d) ? doctorAliases[d] : d; })(), patient: String(o.patientName || '').trim(), date: String(o.orderDate || ''),
    details: o.notSentDetails || '', createdMs, responseHours, answered, labReason: o.labReason || null,
    result: o.status === 'confirmed' && CULTURE_RESULTS[o.cultureResult] ? o.cultureResult : null,
    organisms: o.status === 'confirmed' && Array.isArray(o.organisms) ? o.organisms.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()) : []
  };
}

// Wilson score interval for a proportion k/n (95% by default). Returns null when n is 0.
export function wilson(k, n, z = 1.96) {
  if (!n) return null;
  const p = k / n, z2 = z * z, den = 1 + z2 / n;
  const c = (p + z2 / (2 * n)) / den, h = z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n)) / den;
  return { low: Math.max(0, c - h), high: Math.min(1, c + h) };
}

export function applyFilters(list, f = {}) {
  return list.filter(r => (!f.wards || !f.wards.size || f.wards.has(r.ward))
    && (!f.doctors || !f.doctors.size || f.doctors.has(r.doctor))
    && (!f.statuses || !f.statuses.size || f.statuses.has(r.status)));
}

export const median = (arr) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export const ratio = (n, d) => d ? n / d : null;

export const RESPONSE_BUCKETS = [['< 1 h', 1], ['1–4 h', 4], ['4–12 h', 12], ['12–24 h', 24], ['> 24 h', Infinity]];
export const AGING_BUCKETS = [['< 24 h', 24], ['1–3 days', 72], ['3–7 days', 168], ['> 7 days', Infinity]];

function bucketize(values, defs) {
  const counts = defs.map(() => 0);
  values.forEach(v => { const i = defs.findIndex(([, lim]) => v < lim); counts[i === -1 ? defs.length - 1 : i]++; });
  return defs.map(([label], i) => ({ label, count: counts[i] }));
}

export function computeMetrics(records, opts = {}) {
  const nowMs = opts.nowMs || Date.now();
  const overdueHours = opts.overdueHours || 48;
  const total = records.length;
  const sentRecs = records.filter(r => r.sent);
  const byStatus = { pending: 0, confirmed: 0, rejected: 0, failed_draw: 0, failed_culture: 0, not_sent: 0 };
  const timing = { before: 0, after: 0, unknown: 0, not_sent: 0 };
  const reasons = { doctor_refused: 0, no_tools: 0, no_service: 0, other: 0 };
  const serviceTiming = Object.fromEntries(SERVICE_TIMINGS.map(t => [t.key, 0]));
  const serviceHours = Array(24).fill(0);
  const sampleTypes = new Map();
  const wards = new Map(); const doctors = new Map();
  const responses = []; const pendingAges = []; const labReasons = {};

  const bump = (map, key, r) => {
    if (!map.has(key)) map.set(key, { name: key, total: 0, sent: 0, before: 0, after: 0, unknown: 0, notSent: 0, received: 0, rejected: 0, failed: 0, pending: 0 });
    const e = map.get(key); e.total++;
    if (r.sent) e.sent++; else e.notSent++;
    if (r.timing === 'before') e.before++; else if (r.timing === 'after') e.after++; else if (r.timing === 'unknown') e.unknown++;
    if (r.status === 'confirmed') e.received++;
    if (r.status === 'rejected') e.rejected++;
    if (r.status === 'failed_draw' || r.status === 'failed_culture') e.failed++;
    if (r.status === 'pending') e.pending++;
  };

  records.forEach(r => {
    byStatus[r.status] = (byStatus[r.status] || 0) + 1;
    timing[r.sent ? r.timing : 'not_sent']++;
    if (r.reason) {
      reasons[r.reason]++;
      if (r.reason === 'no_service') {
        const p = parseServiceDetails(r.details);
        if (p.timing) serviceTiming[p.timing.key]++;
        if (p.hour != null) serviceHours[p.hour]++;
      }
      if (r.reason === 'no_tools' && r.details) {
        const k = r.details.trim(); const kk = k.toLowerCase();
        const e = sampleTypes.get(kk) || { name: k, count: 0 }; e.count++; sampleTypes.set(kk, e);
      }
    }
    bump(wards, r.ward || 'Unspecified', r);
    bump(doctors, r.doctor || 'Unspecified', r);
    if (r.responseHours != null) responses.push(r.responseHours);
    if (r.status === 'rejected' || r.status === 'failed_draw' || r.status === 'failed_culture') { const k = r.labReason || 'unspecified'; labReasons[k] = (labReasons[k] || 0) + 1; }
    if (r.status === 'pending') {
      const created = r.createdMs || (r.date ? utc(r.date) : null);
      if (created) pendingAges.push(Math.max(0, (nowMs - created) / HOUR));
    }
  });

  const sent = sentRecs.length;
  const answered = byStatus.confirmed + byStatus.rejected + byStatus.failed_draw + byStatus.failed_culture;
  const overdue = pendingAges.filter(a => a > overdueHours).length;
  // Culture-before-antibiotic compliance: requests with a known outcome (sent before, sent after, or not sent).
  // Samples sent with unknown timing are reported separately and bracket the true value (best/worst case).
  const known = timing.before + timing.after + timing.not_sent;

  // Culture results (received samples only). Positivity = growth / (growth + no growth); contaminated cultures are reported separately.
  const blank = () => ({ growth: 0, no_growth: 0, contaminated: 0 });
  const cByTiming = { before: blank(), after: blank(), unknown: blank() }; const orgs = new Map();
  records.forEach(r => {
    if (!r.result) return; if (cByTiming[r.timing]) cByTiming[r.timing][r.result]++;
    if (r.result === 'growth') r.organisms.forEach(n => { const k = n.toLowerCase(); const e = orgs.get(k) || { name: n, count: 0, before: 0, after: 0, unknown: 0, wards: {} }; e.count++; if (e[r.timing] != null) e[r.timing]++; const w = r.ward || 'Unspecified'; e.wards[w] = (e.wards[w] || 0) + 1; orgs.set(k, e); });
  });
  const withResult = Object.values(cByTiming).reduce((a, t) => a + t.growth + t.no_growth + t.contaminated, 0);
  const posOf = (t) => { const n = t.growth + t.no_growth; return { n, k: t.growth, rate: n ? t.growth / n : null, ci: wilson(t.growth, n), contaminated: t.contaminated }; };
  const culture = { received: byStatus.confirmed, withResult, awaiting: Math.max(0, byStatus.confirmed - withResult), byTiming: cByTiming,
    positivity: { before: posOf(cByTiming.before), after: posOf(cByTiming.after), unknown: posOf(cByTiming.unknown) },
    organisms: [...orgs.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)) };

  return {
    culture,
    total, sent, notSent: total - sent, byStatus, timing, reasons, serviceTiming, serviceHours, labReasons, known, answeredN: answered,
    sampleTypes: [...sampleTypes.values()].sort((a, b) => b.count - a.count),
    wards: [...wards.values()].sort((a, b) => b.total - a.total),
    doctors: [...doctors.values()].sort((a, b) => b.total - a.total),
    rates: {
      sentRate: ratio(sent, total),
      beforeRate: ratio(timing.before, total),
      beforeOfSent: ratio(timing.before, sent),
      cultureBefore: ratio(timing.before, known),
      cultureBeforeWorst: ratio(timing.before, total),
      cultureBeforeBest: ratio(timing.before + timing.unknown, total),
      unknownRate: ratio(timing.unknown, total),
      receiptRate: ratio(byStatus.confirmed, answered),   // of samples with a laboratory result (pending excluded)
      receiptOfSent: ratio(byStatus.confirmed, sent),
      answered: ratio(answered, sent)
    },
    response: { n: responses.length, median: median(responses), mean: responses.length ? responses.reduce((a, b) => a + b, 0) / responses.length : null, buckets: bucketize(responses, RESPONSE_BUCKETS) },
    pending: { n: pendingAges.length, overdue, overdueHours, buckets: bucketize(pendingAges, AGING_BUCKETS) }
  };
}

// Data-quality indicators for a set of normalised records (everything computed from the data).
export function computeQuality(records) {
  const total = records.length; const sent = records.filter(r => r.sent);
  const notSent = total - sent.length;
  const answered = records.filter(r => r.answered);
  const seen = new Map(); let duplicates = 0;
  records.forEach(r => { if (!r.patient || !r.date) return; const k = normName(r.patient) + '|' + r.date; if (seen.has(k)) duplicates++; else seen.set(k, 1); });
  return {
    total,
    unknownTiming: sent.filter(r => r.timing === 'unknown').length, sentN: sent.length,
    untimedAnswers: answered.filter(r => r.responseHours == null).length, answeredN: answered.length,
    otherReason: records.filter(r => r.reason === 'other').length, notSentN: notSent,
    unspecifiedWard: records.filter(r => !r.ward).length, unspecifiedDoctor: records.filter(r => !r.doctor).length,
    duplicates
  };
}

// Trend: daily when the span is up to 62 days, otherwise monthly.
export function buildTrend(records, start, end) {
  const span = daysBetween(start, end);
  const monthly = span > 62;
  const keys = [];
  if (monthly) {
    let [y, m] = start.slice(0, 7).split('-').map(Number); const [ey, em] = end.slice(0, 7).split('-').map(Number);
    while (y < ey || (y === ey && m <= em)) { keys.push(`${y}-${pad(m)}`); m++; if (m > 12) { m = 1; y++; } }
  } else for (let i = 0; i < span; i++) keys.push(addDays(start, i));
  const idx = new Map(keys.map((k, i) => [k, i]));
  const mk = () => keys.map(() => ({ before: 0, after: 0, unknown: 0, not_sent: 0, total: 0 }));
  const series = mk();
  records.forEach(r => {
    const k = monthly ? r.date.slice(0, 7) : r.date; const i = idx.get(k); if (i === undefined) return;
    series[i][r.sent ? r.timing : 'not_sent']++; series[i].total++;
  });
  return { monthly, keys, series };
}

// ---- CSV ----
export function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise spreadsheet formulas
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (headers, rows) => '﻿' + [headers, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

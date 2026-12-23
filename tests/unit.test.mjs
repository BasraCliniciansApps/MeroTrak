import assert from 'node:assert/strict';
import { isValidName, NAME_RE, NAME_STRIP_RE, normName, similarName, drName } from '../js/config.js';
import { normalize, computeMetrics, computeQuality, setDoctorAliases, wilson, buildTrend, previousRange, monthRange, toCsv, applyFilters, daysBetween } from '../js/analytics.js';
import { buildServiceDetails, parseServiceDetails } from '../js/legacy.js';

// Arabic-only names
for (const ok of ['محمد علي', 'سَعد الحمادي', 'پ چ ژ گ']) assert.ok(isValidName(ok), ok);
for (const bad of ['Ali', 'محمد Ali', 'محمد 5', '٥٥٥', 'محمد-علي', 'a', '', ' ', 'محمد@', '١']) assert.ok(!isValidName(bad), bad);
assert.equal('محمدAli12 علي!'.replace(NAME_STRIP_RE, ''), 'محمد علي');

// service details round trip
const d = buildServiceDetails('بعد الدوام الرسمي', '14:30');
const p = parseServiceDetails(d); assert.equal(p.timing.key, 'after'); assert.equal(p.hour, 14);
assert.equal(parseServiceDetails('عطلة').timing.key, 'holiday');

// metrics
const t = (ms) => ({ toMillis: () => ms });
const base = Date.UTC(2026, 0, 10, 8);
const orders = [
  { id: 1, status: 'confirmed', sampleTiming: 'before', ward: 'W1', doctorName: 'أ', orderDate: '2026-01-10', createdAt: t(base), labAt: t(base + 2 * 3600e3) },
  { id: 2, status: 'rejected', sampleTiming: 'after', ward: 'W1', doctorName: 'ب', orderDate: '2026-01-11', createdAt: t(base), labAt: t(base + 30 * 3600e3) },
  { id: 3, status: 'doctor_refused', ward: 'W2', doctorName: 'أ', orderDate: '2026-01-12' },
  { id: 4, status: 'not_sent', notSentReason: 'no_service', notSentDetails: d, ward: 'W2', doctorName: 'أ', orderDate: '2026-01-12' },
  { id: 5, status: 'pending', sampleTiming: 'unknown', ward: 'W2', doctorName: 'ب', orderDate: '2026-01-12', createdAt: t(base) },
  { id: 6, status: 'not_sent', notSentReason: 'no_tools', notSentDetails: 'Blood', ward: 'W1', doctorName: 'ب', orderDate: '2026-01-13' },
  { id: 7, status: 'confirmed', ward: 'W1', doctorName: 'ب', orderDate: '2026-01-13' }
].map(normalize);
const m = computeMetrics(orders, { nowMs: base + 100 * 3600e3, overdueHours: 48 });
assert.equal(m.total, 7); assert.equal(m.sent, 4); assert.equal(m.notSent, 3);
assert.equal(m.timing.before, 1); assert.equal(m.timing.after, 1); assert.equal(m.timing.unknown, 2); assert.equal(m.timing.not_sent, 3);
assert.equal(m.reasons.doctor_refused, 1); assert.equal(m.reasons.no_service, 1); assert.equal(m.reasons.no_tools, 1);
assert.equal(m.serviceTiming.after, 1); assert.equal(m.serviceHours[14], 1);
assert.equal(m.rates.sentRate, 4 / 7);
assert.equal(m.rates.receiptRate, 2 / 3);            // received / samples with a laboratory result (pending excluded)
assert.equal(m.rates.receiptOfSent, 2 / 4);
assert.equal(m.rates.cultureBefore, 1 / 5);          // before / (before + after + not sent); unknown timing excluded
assert.equal(m.rates.cultureBeforeWorst, 1 / 7); assert.equal(m.rates.cultureBeforeBest, 3 / 7); assert.equal(m.rates.unknownRate, 2 / 7);
assert.equal(m.known, 5);
assert.equal(m.response.n, 2); assert.equal(m.response.median, 16);
assert.equal(m.pending.n, 1); assert.equal(m.pending.overdue, 1);
assert.equal(m.wards[0].name, 'W1'); assert.equal(m.wards[0].total, 4);
assert.equal(applyFilters(orders, { wards: new Set(['W2']) }).length, 3);
const tr = buildTrend(orders, '2026-01-01', '2026-01-31'); assert.equal(tr.keys.length, 31); assert.equal(tr.series[11].total, 3);
const trY = buildTrend(orders, '2026-01-01', '2026-12-31'); assert.equal(trY.keys.length, 12); assert.equal(trY.series[0].total, 7);

// Wilson interval, name normalisation, data quality
const w = wilson(5, 10); assert.ok(w.low > 0.23 && w.low < 0.24 && w.high > 0.76 && w.high < 0.77); assert.equal(wilson(0, 0), null);
assert.equal(normName('أحمد  عَلِيّ'), normName('احمد علي')); assert.equal(normName('فاطمة'), normName('فاطمه')); assert.equal(normName('إبراهيم'), normName('ابراهيم'));
const q = computeQuality(orders); assert.equal(q.total, 7); assert.equal(q.unknownTiming, 2); assert.equal(q.sentN, 4); assert.equal(q.unspecifiedWard, 0);
const dupQ = computeQuality([{ patient: 'احمد علي', date: '2026-01-01', sent: true }, { patient: 'أحمد علي', date: '2026-01-01', sent: true }, { patient: 'احمد علي', date: '2026-01-02', sent: true }].map(r => ({ ward: 'w', doctor: 'd', ...r })));
assert.equal(dupQ.duplicates, 1);
const lr = computeMetrics([{ id: 1, status: 'rejected', labReason: 'unlabelled', ward: 'W' }, { id: 2, status: 'failed_draw', ward: 'W' }, { id: 3, status: 'confirmed', ward: 'W' }].map(normalize));
assert.equal(lr.labReasons.unlabelled, 1); assert.equal(lr.labReasons.unspecified, 1);

// ranges
assert.deepEqual(monthRange('2026-02'), { start: '2026-02-01', end: '2026-02-28' });
assert.deepEqual(previousRange('month', '2026-01-01', '2026-01-31'), { start: '2025-12-01', end: '2025-12-31' });
assert.deepEqual(previousRange('year', '2026-01-01', '2026-12-31'), { start: '2025-01-01', end: '2025-12-31' });
assert.deepEqual(previousRange('custom', '2026-03-10', '2026-03-19'), { start: '2026-02-28', end: '2026-03-09' });
assert.equal(daysBetween('2026-03-01', '2026-03-01'), 1);

// csv
assert.equal(toCsv(['a', 'b'], [['x,y', 'he said "hi"'], ['l1\nl2', '=cmd']]), '﻿a,b\r\n"x,y","he said ""hi"""\r\n"l1\nl2",\'=cmd\r\n');
console.log('unit tests passed');

// similar names: missing third name, hamza/yaa variants, titles, one-letter typo; different people stay apart
assert.ok(similarName('أحمد علي', 'احمد علي حسن'));
assert.ok(similarName('د احمد علي', 'أحمد علي'));
assert.ok(similarName('محمد علي حسين', 'محمد علي'));
assert.ok(similarName('عبدالله كاظم', 'عبدالله كاضم'));
assert.ok(!similarName('أحمد علي', 'أحمد كاظم'));
assert.ok(!similarName('محمد', 'محمد علي'));
// merged physician names are counted under the correct spelling
setDoctorAliases({ 'احمد علي حسن': 'أحمد علي' });
assert.equal(normalize({ doctorName: 'احمد علي حسن', status: 'pending' }).doctor, 'أحمد علي');
assert.equal(normalize({ doctorName: 'سعد', status: 'pending' }).doctor, 'سعد');
setDoctorAliases({});
console.log('similar-name and alias tests passed');

// culture results: positivity by sample timing (received samples only), organisms counted per organism
{
  const mk = (timing, status, result, organisms = []) => normalize({ status, sampleTiming: timing, cultureResult: result, organisms, ward: 'W', doctorName: 'د', orderDate: '2026-03-01' });
  const recs = [mk('before', 'confirmed', 'growth', ['Escherichia coli']), mk('before', 'confirmed', 'no_growth'), mk('before', 'confirmed', 'growth', ['Escherichia coli', 'Klebsiella pneumoniae']),
    mk('after', 'confirmed', 'no_growth'), mk('after', 'confirmed', 'contaminated'), mk('after', 'confirmed', null), mk('before', 'rejected', 'growth', ['x'])];
  const c = computeMetrics(recs).culture;
  assert.equal(c.withResult, 5); assert.equal(c.awaiting, 1);
  assert.equal(c.positivity.before.n, 3); assert.equal(c.positivity.before.k, 2); assert.ok(Math.abs(c.positivity.before.rate - 2 / 3) < 1e-9);
  assert.equal(c.positivity.after.n, 1); assert.equal(c.positivity.after.rate, 0); assert.equal(c.positivity.after.contaminated, 1);
  assert.equal(c.organisms[0].name, 'Escherichia coli'); assert.equal(c.organisms[0].count, 2); assert.equal(c.organisms.length, 2);
  assert.equal(normalize({ status: 'rejected', cultureResult: 'growth', organisms: ['x'] }).result, null);
}
console.log('culture result tests passed');

assert.equal(drName('أحمد علي'), 'د. أحمد علي'); assert.equal(drName('د أحمد'), 'د أحمد'); assert.equal(drName('دلال علي'), 'د. دلال علي'); assert.equal(drName(''), '');
console.log('drName tests passed');

// ---------- dispensing arithmetic ----------
{
  const { vialsPerDose, calcSupply, isThursday, ageToYears, doubleDays } = await import('../js/supply-calc.js');
  assert.equal(vialsPerDose(250, 1000), 1); assert.equal(vialsPerDose(250, 500), 1); assert.equal(vialsPerDose(500, 500), 1); assert.equal(vialsPerDose(560, 500), 2); assert.equal(vialsPerDose(560, 1000), 1); assert.equal(vialsPerDose(1000, 500), 2); assert.equal(vialsPerDose(1500, 1000), 2);
  // 2026-01-05 is a Monday; 2026-01-08 is a Thursday
  assert.ok(isThursday('2026-01-08') && !isThursday('2026-01-05'));
  let c = calcSupply({ dose: 250, freq: 3, days: 3, start: '2026-01-05', vial: 1000 }); // Mon-Wed, no Thursday
  assert.equal(c.vials, 9); assert.equal(c.qty1g, 9); assert.equal(c.qty500, null);
  c = calcSupply({ dose: 250, freq: 3, days: 3, start: '2026-01-05', vial: 500 }); assert.equal(c.vials, 9); assert.equal(c.qty500, 9); assert.equal(c.qty1g, null);
  c = calcSupply({ dose: 560, freq: 2, days: 3, start: '2026-01-05', vial: 500 }); assert.equal(c.vials, 12);
  c = calcSupply({ dose: 560, freq: 2, days: 3, start: '2026-01-05', vial: 1000 }); assert.equal(c.vials, 6);
  // the workbook: 1000 mg x 2 for 9 days = 18 vials when no day doubles
  c = calcSupply({ dose: 1000, freq: 2, days: 9, start: '2026-01-10', vial: 1000, thursdayDouble: false }); assert.equal(c.vials, 18);
  // Thursday inside the stay adds one day; a holiday adds another; a holiday that is also a Thursday counts once
  c = calcSupply({ dose: 1000, freq: 2, days: 4, start: '2026-01-05', vial: 1000 }); assert.equal(c.countedDays, 5); assert.equal(c.vials, 10);
  c = calcSupply({ dose: 1000, freq: 2, days: 4, start: '2026-01-05', vial: 1000, holidays: ['2026-01-06', '2026-01-08'] }); assert.equal(c.countedDays, 5); assert.equal(c.vials, 10); // Tue holiday: Wed already in the stay, no extra; Thu covers Fri once
  c = calcSupply({ dose: 1000, freq: 3, days: 3, start: '2026-12-03', vial: 1000 }); assert.equal(c.countedDays, 3); assert.equal(c.vials, 9); // Thu, Fri, Sat: Thursday dispensing already covers Friday
  c = calcSupply({ dose: 1000, freq: 3, days: 1, start: '2026-12-03', vial: 1000 }); assert.equal(c.vials, 6); c = calcSupply({ dose: 1000, freq: 3, days: 1, start: '2026-12-03', vial: 500 }); assert.equal(c.vials, 12);
  { // statistics of the Dispensing tab
    const { dedupePeriods } = await import('../js/supply-calc.js'); const { buildSupplyStats, ageGroupOf } = await import('../js/supply-stats.js');
    const mk = (name, date, days, extra = {}) => ({ patientName: name, startDate: date, days, dose: 1000, freq: 3, perDose: 1, vial: 1000, holidays: [], thursdayDouble: true, sens: 'Yes', ageValue: 25, ageUnit: 'days', ageYears: 0.1, sex: 'M', ward: 'W', diagnosis: 'Sepsis', ...extra });
    const grp = (ps) => { dedupePeriods(ps); return { periods: ps, last: ps[ps.length - 1], days: ps.reduce((a, e) => a + e.days, 0), vials: ps.reduce((a, e) => a + e.effVials, 0) }; };
    const g1 = grp([mk('أ', '2026-12-03', 1), mk('أ', '2026-12-04', 1)]); const g2 = grp([mk('ب', '2026-12-07', 3, { ageValue: 70, ageUnit: 'years', ageYears: 70, sens: 'No', renalAdj: true, noForm: true, vial: 500, perDose: 2 })]);
    const st = buildSupplyStats({ ym: '2026-12', groups: [g1, g2], groupsFor: (m) => m === '2026-12' ? [g1, g2] : [], orders: [{ patientName: 'أ', orderDate: '2026-12-02', status: 'confirmed', cultureResult: 'growth' }], ordersFrom: '2026-10-01' });
    assert.equal(st.n, 2); assert.equal(st.pills.g1, 6); assert.equal(st.pills.g5, 18); assert.equal(st.trend.length, 12); assert.equal(st.trend[11].g1, 6);
    assert.equal(ageGroupOf(25), 'Neonate (<28 days)'); assert.deepEqual(st.ageList.map(a => a[0]), ['Neonate (<28 days)', 'Older adult (65+ years)']);
    assert.equal(st.compliance[0][1], 1); assert.equal(st.compliance[1][1], 1); assert.equal(st.compliance[2][1], 1);
    assert.equal(st.pills.days, 5); assert.equal(st.pills.medianAgeDays, (25 + 70 * 365.25) / 2);
    { // a course that crosses into the previous month counts as one course; a separate earlier episode does not
      const gp = grp([mk('أ', '2026-11-29', 3)]); const gq = grp([mk('أ', '2026-10-01', 2)]);
      const s2 = buildSupplyStats({ ym: '2026-12', groups: [g1], groupsFor: (m) => m === '2026-12' ? [g1] : m === '2026-11' ? [gp, gq] : [], orders: [], ordersFrom: '' });
      assert.equal(s2.pills.avgStay, 5); assert.equal(s2.pills.days, 2); }
    assert.equal(st.link.withReq, 1); assert.equal(st.link.received, 1); assert.equal(st.link.result, 1); assert.deepEqual(st.link.without, ['ب']); assert.equal(st.link.lagMedian, 1);
    assert.equal(st.pills.avgStay, 2.5); assert.equal(st.pills.medianStay, 2.5); assert.equal(st.stayByWard.length, 1); assert.equal(st.stayByWard[0].n, 2); assert.equal(st.stayByWard[0].mean, 2.5); assert.equal(st.stayByWard[0].max, 3);
    assert.equal(st.waste.advance, 3); assert.equal(Math.round(st.waste.dispensed), 6000 + 9000); assert.equal(st.wardStack.data.flat().reduce((a, b) => a + b, 0), st.pills.g1 + st.pills.g5); assert.ok(st.regStack.regs.length > 0);
  }
  { const { dedupePeriods } = await import('../js/supply-calc.js'); const mk = (d) => ({ startDate: d, days: 1, freq: 3, perDose: 1, holidays: [], thursdayDouble: true });
    const ps = dedupePeriods(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].map(mk)); // Thu 03/12 also dispenses Fri 04/12
    assert.deepEqual(ps.map(p => p.effVials), [3, 3, 6, 0]); assert.equal(ps.reduce((a, p) => a + p.effVials, 0), 12); }
  c = calcSupply({ dose: 1000, freq: 1, days: 2, start: '2026-01-05', vial: 1000, holidays: ['2026-01-07'] }); assert.equal(c.countedDays, 3);
  c = calcSupply({ dose: 1000, freq: 1, days: 2, start: '2026-01-05', vial: 1000, holidays: ['2026-01-07', '2026-01-08'] }); assert.equal(c.countedDays, 4);
  c = calcSupply({ dose: 1000, freq: 1, days: 2, start: '2026-01-07', vial: 1000, holidays: ['2026-01-09'] }); assert.equal(c.countedDays, 3); // Wed, Thu: Thursday adds Fri once
  c = calcSupply({ dose: 1000, freq: 1, days: 1, start: '2026-01-08', vial: 1000 }); assert.equal(c.countedDays, 2);
  assert.deepEqual(doubleDays('2026-01-05', 2, ['2026-02-01']), []);
  assert.equal(calcSupply({ dose: 0, freq: 3, days: 3, start: '2026-01-05', vial: 1000 }), null);
  assert.equal(ageToYears(5, 'years'), 5); assert.equal(ageToYears(1, 'months'), 0.1); assert.equal(ageToYears(10, 'days'), 0.1); assert.equal(ageToYears(18, 'months'), 1.5);
}
{
  const { parseDateInput } = await import('../js/supply-calc.js'); const t = new Date(2026, 11, 14);
  for (const [i, o] of [['4 12 26', '2026-12-04'], ['04/12/2026', '2026-12-04'], ['4.12.26', '2026-12-04'], ['041226', '2026-12-04'], ['04122026', '2026-12-04'], ['4-12', '2026-12-04'], ['412', '2026-12-04'], ['0412', '2026-12-04'], ['41226', '2026-12-04'], ['9', '2026-12-09'], ['31 2 26', ''], ['32 1 26', ''], ['', ''], ['abc', ''], ['5 1 2026', '2026-01-05'], ['29 2 28', '2028-02-29']]) assert.equal(parseDateInput(i, t), o, i);
}
console.log('dispensing tests passed');

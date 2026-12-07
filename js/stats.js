// Statistics tab: period + filters, KPIs, charts, summary tables, print.
import { STATUSES, STATUS_META, TIMING_META, REASONS, wardLabel, fmtInt, fmtPct, fmtHours, fmtDate, fmtDateTime, localDateStr, esc } from './config.js';
import { SERVICE_TIMINGS } from './legacy.js';
import { normalize, applyFilters, computeMetrics, buildTrend, monthRange, yearRange, previousRange, daysBetween } from './analytics.js';
import * as data from './data.js';
import { hasPerm } from './auth.js';
import { $, createMultiSelect, skeletons, withProgress, toast, setBusy } from './ui.js';

const PRIMARY = '#0f766e'; const GRID = '#e2e8f0'; const INK = '#475569';
let kind = 'month'; let msWard, msStatus, msDoctor; let charts = {}; let seq = 0; let current = null;

Chart.defaults.font.family = "'Inter', system-ui, sans-serif"; Chart.defaults.font.size = 12; Chart.defaults.color = INK;
Chart.defaults.plugins.tooltip.padding = 10; Chart.defaults.plugins.tooltip.cornerRadius = 8; Chart.defaults.plugins.tooltip.backgroundColor = '#0f172a';
Chart.defaults.plugins.legend.labels.usePointStyle = true; Chart.defaults.plugins.legend.labels.boxWidth = 8; Chart.defaults.plugins.legend.labels.padding = 14;

// ---------- period ----------
function currentRange() {
  if (kind === 'month') { const v = $('s_month').value; return v ? { kind, ...monthRange(v), label: monthLabel(v) } : null; }
  if (kind === 'year') { const y = $('s_year').value; return y ? { kind, ...yearRange(y), label: y } : null; }
  const s = $('s_from').value, e = $('s_to').value; if (!s || !e) return null;
  return { kind, start: s, end: e, label: `${fmtDate(s)} to ${fmtDate(e)}` };
}
const monthLabel = (ym) => new Date(ym + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const rangeLabel = (r) => r.kind === 'month' ? monthLabel(r.start.slice(0, 7)) : r.kind === 'year' ? r.start.slice(0, 4) : `${fmtDate(r.start)} to ${fmtDate(r.end)}`;

// ---------- helpers ----------
const delta = (cur, prev, mode, goodUp = true) => {
  if (cur == null || prev == null) return '';
  let diff, txt;
  if (mode === 'rate') { diff = (cur - prev) * 100; txt = `${diff >= 0 ? '+' : ''}${diff.toFixed(1)} pp`; }
  else if (mode === 'hours') { diff = cur - prev; txt = `${diff >= 0 ? '+' : '-'}${fmtHours(Math.abs(diff))}`; }
  else { if (!prev) return ''; diff = (cur - prev) / prev * 100; txt = `${diff >= 0 ? '+' : ''}${diff.toFixed(0)}%`; }
  const flat = Math.abs(diff) < 1e-9; const good = goodUp ? diff > 0 : diff < 0;
  return `<div class="delta ${flat ? 'flat' : good ? 'up' : 'down'}"><i class="bi ${flat ? 'bi-dash' : diff > 0 ? 'bi-arrow-up-right' : 'bi-arrow-down-right'}"></i>${txt} vs previous</div>`;
};
const kpi = (label, value, sub, d = '', accent = false) => `<div class="kpi ${accent ? 'accent' : ''}"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${value}</div><div class="kpi-sub">${sub}</div>${d}</div>`;
const trunc = (s, n = 26) => { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

function drawChart(id, cfg, table, hasData) {
  if (charts[id]) { charts[id].destroy(); delete charts[id]; }
  const box = $(id).parentElement; box.querySelector('.no-data')?.remove();
  if (hasData) charts[id] = new Chart($(id).getContext('2d'), cfg);
  else { const d = document.createElement('div'); d.className = 'no-data'; d.textContent = 'No data for this selection'; box.appendChild(d); }
  const host = $(id).closest('.chart-card').querySelector('.chart-table > div');
  host.innerHTML = table ? `<table><thead><tr>${table[0].map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${table.slice(1).map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '';
}
const barOpts = (horizontal, extra = {}) => ({
  indexAxis: horizontal ? 'y' : 'x', responsive: true, maintainAspectRatio: false,
  plugins: { legend: { display: false }, ...(extra.plugins || {}) },
  scales: { [horizontal ? 'x' : 'y']: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: GRID }, border: { display: false } }, [horizontal ? 'y' : 'x']: { grid: { display: false }, ticks: { autoSkip: false, callback(v) { return trunc(this.getLabelForValue(v), horizontal ? 30 : 20); } } } }
});
const topN = (arr, n) => arr.length <= n ? arr : [...arr.slice(0, n), arr.slice(n).reduce((a, b) => ({ name: `Others (${arr.length - n})`, total: a.total + b.total, sent: a.sent + b.sent, before: a.before + b.before, received: a.received + b.received }), { name: '', total: 0, sent: 0, before: 0, received: 0 })];
const pctOf = (n, d) => d ? `${(n / d * 100).toFixed(0)}%` : '—';

// ---------- render ----------
function renderAll(r, m, pm, trend, filters) {
  const compare = $('s_compare').checked && pm;
  const R = m.rates, P = pm ? pm.rates : {};
  $('kpiGrid').innerHTML = [
    kpi('Requests', fmtInt(m.total), `${fmtInt(m.sent)} with a sample sent`, compare ? delta(m.total, pm.total, 'count') : '', true),
    kpi('Sample-sent rate', fmtPct(R.sentRate), `${fmtInt(m.sent)} of ${fmtInt(m.total)} requests`, compare ? delta(R.sentRate, P.sentRate, 'rate') : ''),
    kpi('Before-antibiotic rate', fmtPct(R.beforeRate), `${fmtInt(m.timing.before)} sent before antibiotics`, compare ? delta(R.beforeRate, P.beforeRate, 'rate') : ''),
    kpi('Laboratory receipt rate', fmtPct(R.receiptRate), `${fmtInt(m.byStatus.confirmed)} of ${fmtInt(m.sent)} samples received`, compare ? delta(R.receiptRate, P.receiptRate, 'rate') : ''),
    kpi('Median lab response', fmtHours(m.response.median), m.response.n ? `${fmtInt(m.response.n)} timed requests` : 'No timed requests', compare ? delta(m.response.median, pm.response.median, 'hours', false) : ''),
    kpi('Pending samples', fmtInt(m.pending.n), `${fmtInt(m.pending.overdue)} overdue (over ${m.pending.overdueHours >= 48 ? m.pending.overdueHours / 24 + ' days' : m.pending.overdueHours + ' h'})`)
  ].join('');

  // Trend
  const lbl = trend.keys.map(k => trend.monthly ? new Date(k + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }) : k.slice(8) + '/' + k.slice(5, 7));
  const keys = ['before', 'after', 'unknown', 'not_sent'];
  drawChart('ch_trend', { type: 'bar', data: { labels: lbl, datasets: keys.map(k => ({ label: TIMING_META[k].label, data: trend.series.map(s => s[k]), backgroundColor: TIMING_META[k].color, borderColor: '#fff', borderWidth: 1, borderRadius: 2 })) },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, plugins: { legend: { position: 'bottom' }, tooltip: { callbacks: { title: (i) => trend.keys[i[0].dataIndex], footer: (i) => `Total: ${trend.series[i[0].dataIndex].total}` } } }, scales: { x: { stacked: true, grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 12 } }, y: { stacked: true, beginAtZero: true, ticks: { precision: 0 }, grid: { color: GRID }, border: { display: false } } } } },
    [['Period', ...keys.map(k => TIMING_META[k].label), 'Total'], ...trend.keys.map((k, i) => [k, ...keys.map(x => trend.series[i][x]), trend.series[i].total])], m.total > 0);

  // Compliance
  drawChart('ch_compliance', { type: 'doughnut', data: { labels: keys.map(k => TIMING_META[k].label), datasets: [{ data: keys.map(k => m.timing[k]), backgroundColor: keys.map(k => TIMING_META[k].color), borderColor: '#fff', borderWidth: 2 }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { position: 'bottom' }, tooltip: { callbacks: { label: (c) => ` ${c.label}: ${c.raw} (${pctOf(c.raw, m.total)})` } } } } },
    [['Category', 'Requests', 'Share'], ...keys.map(k => [TIMING_META[k].label, m.timing[k], pctOf(m.timing[k], m.total)])], m.total > 0);

  // Outcomes among sent
  const oc = ['confirmed', 'rejected', 'failed_draw', 'failed_culture', 'pending'];
  drawChart('ch_outcomes', { type: 'bar', data: { labels: oc.map(s => STATUS_META[s].label), datasets: [{ data: oc.map(s => m.byStatus[s]), backgroundColor: oc.map(s => STATUS_META[s].color), borderRadius: 4 }] },
    options: { ...barOpts(true), plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.raw} samples (${pctOf(c.raw, m.sent)} of sent)` } } } } },
    [['Outcome', 'Samples', 'Share of sent'], ...oc.map(s => [STATUS_META[s].label, m.byStatus[s], pctOf(m.byStatus[s], m.sent)])], m.sent > 0);

  // Reasons
  const rk = Object.keys(REASONS);
  drawChart('ch_reasons', { type: 'bar', data: { labels: rk.map(k => REASONS[k]), datasets: [{ data: rk.map(k => m.reasons[k]), backgroundColor: PRIMARY, borderRadius: 4 }] },
    options: { ...barOpts(true), plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.raw} requests (${pctOf(c.raw, m.notSent)} of not sent)` } } } } },
    [['Reason', 'Requests', 'Share of not sent'], ...rk.map(k => [REASONS[k], m.reasons[k], pctOf(m.reasons[k], m.notSent)])], m.notSent > 0);

  // Wards / physicians
  const entityChart = (id, boxId, list, label) => {
    const rows = topN(list, 10); $(boxId).style.height = Math.max(240, rows.length * 34 + 40) + 'px';
    drawChart(id, { type: 'bar', data: { labels: rows.map(w => label(w.name)), datasets: [{ data: rows.map(w => w.total), backgroundColor: PRIMARY, borderRadius: 4 }] },
      options: { ...barOpts(true), plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.raw} requests`, afterLabel: (c) => { const w = rows[c.dataIndex]; return `Sample sent: ${pctOf(w.sent, w.total)}\nBefore antibiotics: ${pctOf(w.before, w.total)}`; } } } } } },
      [['Name', 'Requests', 'Sample sent', 'Before antibiotics'], ...rows.map(w => [label(w.name), w.total, pctOf(w.sent, w.total), pctOf(w.before, w.total)])], list.length > 0);
  };
  entityChart('ch_wards', 'box_wards', m.wards, wardLabel);
  if (hasPerm('adminStats')) entityChart('ch_doctors', 'box_doctors', m.doctors, (n) => n);

  // Service gap
  drawChart('ch_svcTiming', { type: 'bar', data: { labels: ['Official hours', 'After hours', 'Holiday'], datasets: [{ data: SERVICE_TIMINGS.map(t => m.serviceTiming[t.key]), backgroundColor: PRIMARY, borderRadius: 4 }] }, options: barOpts(false) },
    [['Period', 'Requests'], ...SERVICE_TIMINGS.map(t => [t.label, m.serviceTiming[t.key]])], m.reasons.no_service > 0);
  drawChart('ch_svcHours', { type: 'bar', data: { labels: m.serviceHours.map((_, h) => String(h).padStart(2, '0')), datasets: [{ data: m.serviceHours, backgroundColor: PRIMARY, borderRadius: 3 }] },
    options: { ...barOpts(false), scales: { y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: GRID }, border: { display: false } }, x: { grid: { display: false }, ticks: { autoSkip: true, maxTicksLimit: 12 }, title: { display: true, text: 'Hour of day' } } } } },
    [['Hour', 'Requests'], ...m.serviceHours.map((c, h) => [String(h).padStart(2, '0') + ':00', c]).filter(r => r[1])], m.serviceHours.some(Boolean));
  const tools = m.sampleTypes.slice(0, 8);
  drawChart('ch_tools', { type: 'bar', data: { labels: tools.map(t => t.name), datasets: [{ data: tools.map(t => t.count), backgroundColor: PRIMARY, borderRadius: 4 }] }, options: barOpts(true) }, [['Sample type', 'Requests'], ...tools.map(t => [t.name, t.count])], tools.length > 0);

  // Response & aging
  drawChart('ch_response', { type: 'bar', data: { labels: m.response.buckets.map(b => b.label), datasets: [{ data: m.response.buckets.map(b => b.count), backgroundColor: PRIMARY, borderRadius: 4 }] }, options: { ...barOpts(false), plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.raw} requests` } } } } },
    [['Response time', 'Requests'], ...m.response.buckets.map(b => [b.label, b.count])], m.response.n > 0);
  drawChart('ch_aging', { type: 'bar', data: { labels: m.pending.buckets.map(b => b.label), datasets: [{ data: m.pending.buckets.map(b => b.count), backgroundColor: STATUS_META.pending.color, borderRadius: 4 }] }, options: barOpts(false) },
    [['Waiting time', 'Requests'], ...m.pending.buckets.map(b => [b.label, b.count])], m.pending.n > 0);

  // Tables
  const tbl = (rows, nameFn, rtl) => `<thead><tr><th>${rtl ? 'Physician' : 'Ward'}</th><th>Requests</th><th>Sent</th><th>Before</th><th class="hide-sm">Received</th><th class="hide-sm">Gap rate</th></tr></thead><tbody>` +
    (rows.length ? rows.slice(0, 60).map(w => `<tr><td class="${rtl ? 'rtl' : ''}">${esc(nameFn(w.name))}</td><td>${w.total}</td><td>${pctOf(w.sent, w.total)}</td><td>${pctOf(w.before, w.total)}</td><td class="hide-sm">${pctOf(w.received, w.sent)}</td><td class="hide-sm">${pctOf(w.notSent + w.rejected + w.failed, w.total)}</td></tr>`).join('') : '<tr><td colspan="6" class="text-center text-muted">No data</td></tr>') + '</tbody>';
  $('tblWards').innerHTML = tbl(m.wards, wardLabel, false);
  if (hasPerm('adminStats')) $('tblDoctors').innerHTML = tbl(m.doctors, (n) => n, true);

  $('defList').innerHTML = [
    'Request: one meropenem order whose request date falls inside the selected period.',
    'Deleted requests are excluded. Archived requests are included.',
    'Sample-sent rate: requests with a culture sample sent divided by all requests.',
    'Before-antibiotic rate: samples sent before antibiotics were started divided by all requests.',
    'Laboratory receipt rate: samples marked received divided by samples sent.',
    'Laboratory response time: time from request submission to the laboratory status update.',
    'Only requests with both times recorded are timed. Older records may lack the laboratory time.',
    'Pending: samples sent that still await a laboratory status. Overdue: waiting longer than the chosen threshold.',
    'Gap rate: requests not sent, not received, or failed (draw or culture) divided by all requests.',
    'Service gap: requests where no sample was sent because the culture service was unavailable.',
    'Comparison: previous calendar month or year, or the equal-length period just before a custom range.'
  ].map(t => `<li>${esc(t)}</li>`).join('');

  const f = [];
  if (filters.wards.size) f.push(`Wards: ${[...filters.wards].map(wardLabel).join(', ')}`); if (filters.statuses.size) f.push(`Statuses: ${[...filters.statuses].map(s => STATUS_META[s].label).join(', ')}`); if (filters.doctors.size) f.push(`Physicians: ${filters.doctors.size} selected`);
  $('printHeader').innerHTML = `<h1>MeroTrak Statistics Report</h1><p>Period: ${esc(rangeLabel(r))}${f.length ? ' · ' + esc(f.join(' · ')) : ''}</p><p>Generated ${esc(fmtDateTime(new Date()))}</p>`;
}

// ---------- refresh ----------
export async function refreshStats({ force = false } = {}) {
  const locked = !hasPerm('stats'); $('statsLocked').classList.toggle('d-none', !locked); if (locked) { $('statsBody').classList.add('d-none'); return; }
  const r = currentRange(); if (!r) return;
  if (r.start > r.end) return toast('The start date must be before the end date.', false);
  if (daysBetween(r.start, r.end) > 1830) return toast('Choose a period of 5 years or less.', false);
  const my = ++seq; $('statsBody').classList.add('d-none'); $('statsLoading').classList.remove('d-none'); $('statsLoading').innerHTML = `<div class="kpi-grid">${skeletons(6, 'skeleton-kpi')}</div>${skeletons(2)}`;
  try {
    const compare = $('s_compare').checked; const prevR = compare ? previousRange(r.kind, r.start, r.end) : null;
    const [docs, prevDocs] = await withProgress(() => Promise.all([data.fetchRange(r.start, r.end, { force }), prevR ? data.fetchRange(prevR.start, prevR.end, { force }) : Promise.resolve(null)]));
    if (my !== seq) return;
    const records = docs.filter(data.isCounted).map(normalize);
    // keep filter options in sync with what exists in this period
    const wardSet = new Set([...data.settings.wards, ...records.map(x => x.ward).filter(Boolean)]);
    msWard.setItems([...wardSet].map(w => ({ value: w, label: wardLabel(w) })).sort((a, b) => a.label.localeCompare(b.label)));
    if (hasPerm('adminStats')) msDoctor.setItems([...new Set(records.map(x => x.doctor).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar')).map(d => ({ value: d, label: d })));
    const filters = { wards: msWard.getSelected(), statuses: msStatus.getSelected(), doctors: hasPerm('adminStats') ? msDoctor.getSelected() : new Set() };
    const opts = { overdueHours: +$('s_overdue').value, nowMs: Date.now() };
    const m = computeMetrics(applyFilters(records, filters), opts);
    const pm = prevDocs ? computeMetrics(applyFilters(prevDocs.filter(data.isCounted).map(normalize), filters), opts) : null;
    const trend = buildTrend(applyFilters(records, filters), r.start, r.end);
    $('statsLoading').classList.add('d-none'); $('statsBody').classList.remove('d-none');
    current = { r, m }; renderAll(r, m, pm, trend, filters);
    Object.values(charts).forEach(c => c.resize());
  } catch (e) {
    console.error(e); $('statsLoading').innerHTML = `<div class="empty-state"><i class="bi bi-wifi-off"></i><p>${navigator.onLine ? 'Statistics could not be loaded.' : 'You are offline. Statistics need a connection.'}</p><button class="btn btn-outline-secondary mt-3" id="retryStats">Try again</button></div>`;
    $('retryStats').onclick = () => refreshStats({ force: true });
  }
}
export const statsRange = () => currentRange();

export function initStats() {
  const now = new Date(); $('s_month').value = localDateStr(now).slice(0, 7); $('s_month').max = $('s_month').value;
  for (let y = now.getFullYear(); y >= now.getFullYear() - 5; y--) $('s_year').insertAdjacentHTML('beforeend', `<option value="${y}">${y}</option>`);
  $('s_from').value = $('s_to').value = localDateStr(now);
  const saved = localStorage.getItem('merotrak_overdue'); if (saved) $('s_overdue').value = saved;
  const redraw = () => refreshStats();
  msWard = createMultiSelect($('msStatWard'), { noun: 'wards', onChange: redraw });
  msStatus = createMultiSelect($('msStatStatus'), { noun: 'statuses', searchable: false, onChange: redraw });
  msStatus.setItems(STATUSES.map(s => ({ value: s, label: STATUS_META[s].label })));
  msDoctor = createMultiSelect($('msStatDoctor'), { noun: 'physicians', onChange: redraw });
  $('periodSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return; kind = b.dataset.kind;
    $('periodSeg').querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b));
    $('pf_month').classList.toggle('d-none', kind !== 'month'); $('pf_year').classList.toggle('d-none', kind !== 'year'); $('pf_from').classList.toggle('d-none', kind !== 'custom'); $('pf_to').classList.toggle('d-none', kind !== 'custom'); refreshStats();
  });
  ['s_month', 's_year', 's_from', 's_to', 's_compare'].forEach(id => $(id).addEventListener('change', redraw));
  $('s_overdue').addEventListener('change', () => { localStorage.setItem('merotrak_overdue', $('s_overdue').value); redraw(); });
  $('btnRefreshStats').onclick = () => refreshStats({ force: true });
  $('btnPrint').onclick = () => { document.querySelectorAll('details.chart-table').forEach(d => d.open = false); window.print(); };
  $('defToggle').onclick = () => { const b = $('defBody'); const open = b.classList.toggle('d-none') === false; $('defToggle').setAttribute('aria-expanded', String(open)); };
  window.addEventListener('beforeprint', () => Object.values(charts).forEach(c => c.resize()));
}

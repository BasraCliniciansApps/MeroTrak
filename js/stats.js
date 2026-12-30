// Statistics tab: period + filters, KPIs, charts, summary tables, print.
import { drName, CULTURE_RESULTS, STATUSES, STATUS_META, TIMING_META, REASONS, MIN_N, labReasonLabel, wardLabel, fmtInt, fmtPct, fmtHours, fmtDate, fmtDateTime, localDateStr, esc } from './config.js';
import { SERVICE_TIMINGS } from './legacy.js';
import { normalize, applyFilters, computeMetrics, computeQuality, wilson, buildTrend, monthRange, yearRange, previousRange, daysBetween } from './analytics.js';
import * as data from './data.js';
import { hasPerm, isAdmin } from './auth.js';
import { computeSupplyStats } from './supply.js';
import { $, createMultiSelect, skeletons, withProgress, toast, setBusy, shareText } from './ui.js';

const PRIMARY = '#0f766e'; const GRID = '#e2e8f0'; const INK = '#475569';
const HIDDEN_RED = '#dc2626';
const catAxisId = (ch) => ch.options.indexAxis === 'y' ? 'y' : 'x';
const isPie = (ch) => ['doughnut', 'pie'].includes(ch.config.type);
let kind = 'month'; let msWard, msStatus, msDoctor; let charts = {}; let seq = 0; let current = null;

// Chart.js (205 KB) loads only when the Statistics tab is first opened, so the register opens faster.
let chartLoad = null;
function configureChart() {
  Chart.defaults.font.family = "'Inter', system-ui, sans-serif"; Chart.defaults.font.size = 12; Chart.defaults.color = INK;
  Chart.defaults.plugins.tooltip.padding = 10; Chart.defaults.plugins.tooltip.cornerRadius = 8; Chart.defaults.plugins.tooltip.backgroundColor = '#0f172a';
  { const gl = Chart.defaults.plugins.legend.labels.generateLabels; // a hidden item is struck through in red
    Chart.defaults.plugins.legend.labels.generateLabels = (ch) => gl(ch).map(it => it.hidden ? { ...it, fontColor: HIDDEN_RED } : it); }
  { const base = Chart.defaults.scale.ticks.color; Chart.defaults.scale.ticks.color = (ctx, o) => { const ch = ctx.chart; return ch.$off && ch.$off.has(ctx.index) && ctx.scale.id === catAxisId(ch) ? HIDDEN_RED : (typeof base === 'function' ? base(ctx, o) : (base || INK)); }; }
  Chart.register({ id: 'hiddenCats', afterDraw(ch) {
    { const lg = ch.legend; if (lg && lg.legendItems && lg.legendHitBoxes) { const c = ch.ctx; c.save(); c.strokeStyle = HIDDEN_RED; c.lineWidth = 3; lg.legendItems.forEach((it, k) => { const b = lg.legendHitBoxes[k]; if (!it.hidden || !b) return; c.beginPath(); c.moveTo(b.left, b.top + b.height / 2); c.lineTo(b.left + b.width, b.top + b.height / 2); c.stroke(); }); c.restore(); } }
    if (!ch.$off || !ch.$off.size) return; const id = catAxisId(ch); const sc = ch.scales[id]; if (!sc) return; const a = ch.chartArea; const c = ch.ctx;
    c.save(); c.strokeStyle = HIDDEN_RED; c.lineWidth = 2; c.setLineDash([6, 4]);
    ch.$off.forEach(i => { const t = sc.getPixelForValue(i); c.beginPath(); if (id === 'x') { c.moveTo(t, a.top); c.lineTo(t, a.bottom); } else { c.moveTo(a.left, t); c.lineTo(a.right, t); } c.stroke(); });
    c.restore(); } });
  Chart.defaults.plugins.legend.labels.usePointStyle = true; Chart.defaults.plugins.legend.labels.boxWidth = 8; Chart.defaults.plugins.legend.labels.padding = 14;
}
function loadChart() {
  if (window.Chart) { if (!chartLoad) { configureChart(); chartLoad = Promise.resolve(); } return chartLoad; }
  return chartLoad || (chartLoad = new Promise((resolve, reject) => {
    const sc = document.createElement('script'); sc.src = 'vendor/chart.umd.js'; sc.onload = () => { configureChart(); resolve(); }; sc.onerror = () => { chartLoad = null; reject(new Error('Chart library failed to load')); }; document.head.appendChild(sc);
  }));
}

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

// Wide charts keep a readable bar width and scroll sideways; the newest period is shown first.
function fitScroll(id, count, px, focus = count - 1) {
  const box = $(id).parentElement, wrap = box.closest('.chart-scroll'); if (!wrap) return; wrap.dataset.focus = focus; wrap.dataset.px = px;
  const w = count * px; box.style.width = w > wrap.clientWidth ? w + 'px' : '100%';
}
const showAll = {};
function drawChart(id, cfg, table, hasData) {
  if (charts[id]) { charts[id].destroy(); delete charts[id]; }
  const card = $(id).closest('.chart-card'); card.querySelector('.no-data')?.remove(); card.classList.toggle('is-empty', !hasData);
  if (hasData) charts[id] = new Chart($(id).getContext('2d'), cfg);
  else { const d = document.createElement('div'); d.className = 'no-data'; d.textContent = 'No data for this selection'; card.querySelector('.chart-head').after(d); }
  { const head = card.querySelector('.chart-head'); let dd = head.querySelector('.img-dd');
    if (!dd) { dd = document.createElement('div'); dd.className = 'dropdown img-dd'; dd.innerHTML = '<button type="button" class="img-btn" data-bs-toggle="dropdown" aria-expanded="false" title="Save as 4K image" aria-label="Save the chart as a 4K image"><i class="bi bi-image"></i></button><ul class="dropdown-menu dropdown-menu-end"><li><button type="button" class="dropdown-item" data-img="chart">Chart only</button></li><li><button type="button" class="dropdown-item" data-img="table">Chart with table</button></li></ul>'; head.appendChild(dd); }
    dd.dataset.chart = id; dd.classList.toggle('d-none', !hasData); dd.querySelector('[data-img="table"]').classList.toggle('d-none', !table); }
  const wrap = $(id).closest('.chart-scroll'); if (wrap) requestAnimationFrame(() => { wrap.scrollLeft = Math.max(0, (Number(wrap.dataset.focus) + 1) * Number(wrap.dataset.px) + 40 - wrap.clientWidth); });
  const host = $(id).closest('.chart-card').querySelector('.chart-table > div');
  host.innerHTML = table ? `<table><thead><tr>${table[0].map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${table.slice(1).map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '';
}
const barOpts = (horizontal, extra = {}) => ({
  indexAxis: horizontal ? 'y' : 'x', responsive: true, maintainAspectRatio: false,
  plugins: { legend: { display: false }, ...(extra.plugins || {}) },
  scales: { [horizontal ? 'x' : 'y']: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: GRID }, border: { display: false } }, [horizontal ? 'y' : 'x']: { grid: { display: false }, ticks: { autoSkip: false, callback(v) { return trunc(this.getLabelForValue(v), horizontal ? 30 : 20); } } } }
});
const topN = (arr, n) => arr.length <= n ? arr : [...arr.slice(0, n), arr.slice(n).reduce((a, b) => ({ name: `Others (${arr.length - n})`, total: a.total + b.total, sent: a.sent + b.sent, before: a.before + b.before, after: a.after + b.after, unknown: a.unknown + b.unknown, notSent: a.notSent + b.notSent, received: a.received + b.received }), { name: '', total: 0, sent: 0, before: 0, after: 0, unknown: 0, notSent: 0, received: 0 })];
const pctOf = (n, d) => d ? `${(n / d * 100).toFixed(0)}%` : '—';
// every percentage in a table, report or summary carries its 95% Wilson confidence interval
const ciOf = (k, n) => { const w = wilson(k, n); return w ? `${Math.round(w.low * 100)}\u2013${Math.round(w.high * 100)}%` : ''; };
const pctCI = (k, n) => n ? `${pctOf(k, n)} (95% CI ${ciOf(k, n)})` : '\u2014';
const ciSub = (k, n) => n ? `<span class="d-block">95% CI ${ciOf(k, n)}</span>` : '';
const pcs = (k, n) => `${pctOf(k, n)}${n ? `<span class="ci" title="95% CI, n=${n}">${ciOf(k, n)}</span>` : ''}`;

// ---------- render ----------
function renderAll(r, m, pm, trend, filters, q, excluded) {
  const compare = $('s_compare').checked && pm;
  const R = m.rates, P = pm ? pm.rates : {}; const C = m.culture;
  $('kpiGrid').innerHTML = [
    kpi('Requests', fmtInt(m.total), `${fmtInt(m.sent)} with a sample sent`, compare ? delta(m.total, pm.total, 'count') : '', true),
    kpi('Sample-sent rate', fmtPct(R.sentRate), `${fmtInt(m.sent)} of ${fmtInt(m.total)} requests${ciSub(m.sent, m.total)}`, compare ? delta(R.sentRate, P.sentRate, 'rate') : ''),
    kpi('Culture before antibiotics', fmtPct(R.cultureBefore), `${fmtInt(m.timing.before)} of ${fmtInt(m.known)} with known timing${ciSub(m.timing.before, m.known)}${m.timing.unknown ? ` · ${fmtInt(m.timing.unknown)} unknown` : ''}`, compare ? delta(R.cultureBefore, P.cultureBefore, 'rate') : ''),
    kpi('Culture positivity: before antibiotics', fmtPct(C.positivity.before.rate), C.positivity.before.n ? `${fmtInt(C.positivity.before.k)} growth of ${fmtInt(C.positivity.before.n)} results${ciSub(C.positivity.before.k, C.positivity.before.n)}` : 'No results recorded'),
    kpi('Culture positivity: after antibiotics', fmtPct(C.positivity.after.rate), C.positivity.after.n ? `${fmtInt(C.positivity.after.k)} growth of ${fmtInt(C.positivity.after.n)} results${ciSub(C.positivity.after.k, C.positivity.after.n)}` : 'No results recorded'),
    kpi('Laboratory receipt rate', fmtPct(R.receiptRate), `${fmtInt(m.byStatus.confirmed)} of ${fmtInt(m.answeredN)} results${ciSub(m.byStatus.confirmed, m.answeredN)}${m.byStatus.pending ? ` · ${fmtInt(m.byStatus.pending)} pending` : ''}`, compare ? delta(R.receiptRate, P.receiptRate, 'rate') : ''),
    kpi('Median lab response', fmtHours(m.response.median), m.response.n ? `${fmtInt(m.response.n)} timed requests` : 'No timed requests', compare ? delta(m.response.median, pm.response.median, 'hours', false) : ''),
    kpi('Pending samples', fmtInt(m.pending.n), `${fmtInt(m.pending.overdue)} overdue (over ${m.pending.overdueHours >= 48 ? m.pending.overdueHours / 24 + ' days' : m.pending.overdueHours + ' h'})`)
  ].join('');

  // Culture results: timing x result, and organisms
  const resKeys = ['growth', 'no_growth', 'contaminated']; const tKeys = ['before', 'after', 'unknown'];
  $('resLegend').innerHTML = resKeys.map(k => `<span class="lg" role="button" tabindex="0" title="Click to hide or show"><i style="background:${CULTURE_RESULTS[k].color}"></i>${esc(CULTURE_RESULTS[k].label)}</span>`).join('');
  const ciText = (p) => p.n ? `${(p.rate * 100).toFixed(0)}% (95% CI ${(p.ci.low * 100).toFixed(0)}–${(p.ci.high * 100).toFixed(0)}%, n=${p.n})${p.n < MIN_N ? ' · small number' : ''}` : 'no results';
  const tot = (t) => resKeys.reduce((a, k) => a + C.byTiming[t][k], 0);
  const segLabels = { id: 'segLabels', afterDatasetsDraw(ch) {
    const ctx = ch.ctx; ctx.save(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = '600 11px Inter, sans-serif';
    ch.data.datasets.forEach((ds, di) => ch.getDatasetMeta(di).data.forEach((bar, i) => {
      const v = ds.data[i]; if (!v) return; const h = Math.abs(bar.base - bar.y); if (h < 16) return;
      const p = pctOf(v, tot(tKeys[i])); ctx.fillStyle = ds.label === 'Contaminated' ? '#0f172a' : '#fff';
      if (h >= 32) { ctx.fillText(String(v), bar.x, bar.y + h / 2 - 7); ctx.fillText(p, bar.x, bar.y + h / 2 + 7); } else ctx.fillText(p, bar.x, bar.y + h / 2);
    })); ctx.restore(); } };
  drawChart('ch_resultTiming', { type: 'bar', plugins: [segLabels], data: { labels: tKeys.map(k => TIMING_META[k].label), datasets: resKeys.map(k => ({ label: CULTURE_RESULTS[k].label, data: tKeys.map(t => C.byTiming[t][k]), backgroundColor: CULTURE_RESULTS[k].color, borderColor: '#fff', borderWidth: 1, borderRadius: 3, maxBarThickness: 56 })) },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${c.raw} (${pctOf(c.raw, tot(tKeys[c.dataIndex]))})`, footer: (it) => 'Positivity: ' + ciText(C.positivity[tKeys[it[0].dataIndex]]) } } }, scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, beginAtZero: true, ticks: { precision: 0 }, grid: { color: GRID }, border: { display: false } } } } },
    [['Sample timing', 'Growth', 'No growth', 'Contaminated', 'Positivity'], ...tKeys.map(t => [TIMING_META[t].label, ...resKeys.map(k => `${C.byTiming[t][k]} (${pctCI(C.byTiming[t][k], tot(t))})`), ciText(C.positivity[t])])], C.withResult > 0);
  { const all = !!showAll.ch_organisms; const list = C.organisms; const rows = all ? list : list.slice(0, 10);
    const card = $('ch_organisms').closest('.chart-card'); let sb = card.querySelector('.show-all');
    if (!sb) { sb = document.createElement('button'); sb.type = 'button'; sb.className = 'btn btn-sm btn-outline-secondary show-all mt-2'; card.querySelector('.chart-table').before(sb); }
    sb.classList.toggle('d-none', list.length <= 10); sb.textContent = all ? 'Show top 10' : `Show all (${list.length})`; sb.onclick = () => { showAll.ch_organisms = !showAll.ch_organisms; const c = current; renderAll(c.r, c.m, c.pm, c.trend, c.filters, c.q, c.excluded); Object.values(charts).forEach(x => x.resize()); };
    $('box_orgs').style.height = Math.max(240, rows.length * 34 + 40) + 'px';
    $('orgLegend').innerHTML = tKeys.map(k => `<span class="lg" role="button" tabindex="0" title="Click to hide or show"><i style="background:${TIMING_META[k].color}"></i>${esc(TIMING_META[k].label)}</span>`).join('');
    const bo = barOpts(true); const orgTotal = list.reduce((a, o) => a + o.count, 0);
    drawChart('ch_organisms', { type: 'bar', data: { labels: rows.map(o => o.name), datasets: tKeys.map(k => ({ label: TIMING_META[k].label, data: rows.map(o => o[k]), backgroundColor: TIMING_META[k].color, borderColor: '#fff', borderWidth: 1, borderRadius: 2 })) },
      options: { ...bo, interaction: { mode: 'index', intersect: false }, scales: { x: { ...bo.scales.x, stacked: true }, y: { ...bo.scales.y, stacked: true } }, plugins: { legend: { display: false }, tooltip: { callbacks: { footer: (it) => `Total: ${rows[it[0].dataIndex].count} (${pctOf(rows[it[0].dataIndex].count, orgTotal)} of isolates)` } } } } },
      [['Organism', 'Total', 'Share', 'Before', 'After', 'Unknown'], ...list.map(o => [o.name, o.count, pctCI(o.count, orgTotal), o.before, o.after, o.unknown])], list.length > 0); }

  // Trend
  const lbl = trend.keys.map(k => trend.monthly ? new Date(k + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }) : k.slice(8) + '/' + k.slice(5, 7));
  const keys = ['before', 'after', 'unknown', 'not_sent'];
  const lastData = trend.series.reduce((a, s, i) => s.total > 0 ? i : a, trend.keys.length - 1);
  fitScroll('ch_trend', trend.keys.length, 40, lastData);
  $('trendLegend').innerHTML = keys.map(k => `<span class="lg" role="button" tabindex="0" title="Click to hide or show"><i style="background:${TIMING_META[k].color}"></i>${esc(TIMING_META[k].label)}</span>`).join('');
  drawChart('ch_trend', { type: 'bar', data: { labels: lbl, datasets: keys.map(k => ({ label: TIMING_META[k].label, data: trend.series.map(s => s[k]), backgroundColor: TIMING_META[k].color, borderColor: '#fff', borderWidth: 1, borderRadius: 3, maxBarThickness: 40 })) },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, plugins: { legend: { display: false }, tooltip: { callbacks: { title: (i) => trend.keys[i[0].dataIndex], footer: (i) => `Total: ${trend.series[i[0].dataIndex].total}` } } }, scales: { x: { stacked: true, grid: { display: false }, ticks: { maxRotation: 0, autoSkip: false, font: { size: 11 } } }, y: { stacked: true, beginAtZero: true, ticks: { precision: 0 }, grid: { color: GRID }, border: { display: false } } } } },
    [['Period', ...keys.map(k => TIMING_META[k].label), 'Total'], ...trend.keys.map((k, i) => [k, ...keys.map(x => trend.series[i][x]), trend.series[i].total])], m.total > 0);

  // Compliance
  drawChart('ch_compliance', { type: 'doughnut', data: { labels: keys.map(k => TIMING_META[k].label), datasets: [{ data: keys.map(k => m.timing[k]), backgroundColor: keys.map(k => TIMING_META[k].color), borderColor: '#fff', borderWidth: 2 }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { position: 'bottom' }, tooltip: { callbacks: { label: (c) => ` ${c.label}: ${c.raw} (${pctOf(c.raw, m.total)})` } } } } },
    [['Category', 'Requests', 'Share'], ...keys.map(k => [TIMING_META[k].label, m.timing[k], pctCI(m.timing[k], m.total)])], m.total > 0);

  // Outcomes among sent
  const oc = ['confirmed', 'rejected', 'failed_draw', 'failed_culture', 'pending'];
  drawChart('ch_outcomes', { type: 'bar', data: { labels: oc.map(s => STATUS_META[s].label), datasets: [{ data: oc.map(s => m.byStatus[s]), backgroundColor: oc.map(s => STATUS_META[s].color), borderRadius: 4 }] },
    options: { ...barOpts(true), plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.raw} samples (${pctOf(c.raw, m.sent)} of sent)` } } } } },
    [['Outcome', 'Samples', 'Share of sent'], ...oc.map(s => [STATUS_META[s].label, m.byStatus[s], pctCI(m.byStatus[s], m.sent)])], m.sent > 0);

  // Reasons
  const rk = Object.keys(REASONS);
  drawChart('ch_reasons', { type: 'bar', data: { labels: rk.map(k => REASONS[k]), datasets: [{ data: rk.map(k => m.reasons[k]), backgroundColor: PRIMARY, borderRadius: 4 }] },
    options: { ...barOpts(true), plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.raw} requests (${pctOf(c.raw, m.notSent)} of not sent)` } } } } },
    [['Reason', 'Requests', 'Share of not sent'], ...rk.map(k => [REASONS[k], m.reasons[k], pctCI(m.reasons[k], m.notSent)])], m.notSent > 0);

  // Laboratory problem reasons
  const lrKeys = Object.keys(m.labReasons).sort((a, b) => m.labReasons[b] - m.labReasons[a]); const lrName = (k) => k === 'unspecified' ? 'Not specified' : labReasonLabel(k); const lrTotal = lrKeys.reduce((a, k) => a + m.labReasons[k], 0);
  drawChart('ch_labReasons', { type: 'bar', data: { labels: lrKeys.map(lrName), datasets: [{ data: lrKeys.map(k => m.labReasons[k]), backgroundColor: PRIMARY, borderRadius: 4 }] }, options: { ...barOpts(true), plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.raw} samples (${pctOf(c.raw, lrTotal)})` } } } } },
    [['Reason', 'Samples', 'Share'], ...lrKeys.map(k => [lrName(k), m.labReasons[k], pctCI(m.labReasons[k], lrTotal)])], lrTotal > 0);

  // Wards / physicians
  const entityChart = (id, boxId, list, label) => {
    const all = !!showAll[id]; const rows = all ? list : topN(list, 10);
    const card = $(id).closest('.chart-card'); let sb = card.querySelector('.show-all');
    if (!sb) { sb = document.createElement('button'); sb.type = 'button'; sb.className = 'btn btn-sm btn-outline-secondary show-all mt-2'; card.querySelector('.chart-table').before(sb); }
    sb.classList.toggle('d-none', list.length <= 10); sb.textContent = all ? 'Show top 10' : `Show all (${list.length})`; sb.onclick = () => { showAll[id] = !showAll[id]; entityChart(id, boxId, list, label); }; $(boxId).style.height = Math.max(240, rows.length * 34 + 40) + 'px';
    const tk = ['before', 'after', 'unknown', 'not_sent']; const tv = (w, k) => k === 'not_sent' ? w.notSent : w[k];
    let lg = card.querySelector('.chart-legend'); if (!lg) { lg = document.createElement('div'); lg.className = 'chart-legend'; $(boxId).before(lg); }
    lg.innerHTML = tk.map(k => `<span class="lg" role="button" tabindex="0" title="Click to hide or show"><i style="background:${TIMING_META[k].color}"></i>${esc(TIMING_META[k].label)}</span>`).join('');
    const bo = barOpts(true);
    drawChart(id, { type: 'bar', data: { labels: rows.map(w => label(w.name)), datasets: tk.map(k => ({ label: TIMING_META[k].label, data: rows.map(w => tv(w, k)), backgroundColor: TIMING_META[k].color, borderColor: '#fff', borderWidth: 1, borderRadius: 2 })) },
      options: { ...bo, interaction: { mode: 'index', intersect: false }, scales: { x: { ...bo.scales.x, stacked: true }, y: { ...bo.scales.y, stacked: true } }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${c.raw}`, footer: (it) => { const w = rows[it[0].dataIndex]; return `Total: ${w.total}\nSample sent: ${pctOf(w.sent, w.total)}\nCulture before antibiotics: ${pctOf(w.before, w.before + w.after + w.notSent)}`; } } } } } },
      [['Name', 'Requests', 'Before', 'After', 'Unknown', 'Not sent', 'Sample sent', 'Culture before antibiotics'], ...list.map(w => [label(w.name), w.total, w.before, w.after, w.unknown, w.notSent, pctCI(w.sent, w.total), pctCI(w.before, w.before + w.after + w.notSent)])], list.length > 0);
  };
  entityChart('ch_wards', 'box_wards', m.wards, wardLabel);
  if (hasPerm('adminStats')) entityChart('ch_doctors', 'box_doctors', m.doctors, drName);

  // Service gap
  drawChart('ch_svcTiming', { type: 'bar', data: { labels: ['Official hours', 'After hours', 'Holiday'], datasets: [{ data: SERVICE_TIMINGS.map(t => m.serviceTiming[t.key]), backgroundColor: PRIMARY, borderRadius: 4 }] }, options: barOpts(false) },
    [['Period', 'Requests'], ...SERVICE_TIMINGS.map(t => [t.label, m.serviceTiming[t.key]])], m.reasons.no_service > 0);
  fitScroll('ch_svcHours', 24, 30);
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
  const tbl = (rows, nameFn, rtl) => `<thead><tr><th>${rtl ? 'Physician' : 'Ward'}</th><th>Requests</th><th>Sent</th><th>Culture before</th><th class="hide-sm">Received</th><th class="hide-sm">Not sent</th></tr></thead><tbody>` +
    (rows.length ? rows.slice(0, 60).map(w => { const known = w.before + w.after + w.notSent; const low = w.total < MIN_N; const resolved = w.received + w.rejected + w.failed;
      return `<tr class="${low ? 'low-n' : ''}" ${low ? `title="Fewer than ${MIN_N} requests: read the rates with caution"` : ''}><td class="${rtl ? 'rtl' : ''}">${esc(nameFn(w.name))}</td><td>${w.total}</td><td>${pcs(w.sent, w.total)}</td><td>${pcs(w.before, known)}</td><td class="hide-sm">${pcs(w.received, resolved)}</td><td class="hide-sm">${pcs(w.notSent, w.total)}</td></tr>`; }).join('') : '<tr><td colspan="6" class="text-center text-muted">No data</td></tr>') + '</tbody>';
  $('tblWards').innerHTML = tbl(m.wards, wardLabel, false);
  if (hasPerm('adminStats')) $('tblDoctors').innerHTML = tbl(m.doctors, drName, true);

  $('defList').innerHTML = [
    'Request: one meropenem order whose request date falls inside the selected period.',
    'Deleted requests are excluded. Archived requests are included.',
    'Sample-sent rate: requests with a culture sample sent divided by all requests.',
    'Culture before antibiotics: samples sent before the first antibiotic dose divided by requests where the timing is known (sent before, sent after, or not sent). Samples with unknown timing are left out and counted separately.',
    'Best and worst case: if every unknown-timing sample were before (best) or not before (worst), the rate would range between the two bounds shown in the report.',
    'Laboratory receipt rate: samples marked received divided by samples with a laboratory result. Samples still pending are not counted.',
    'Laboratory response time: time from request submission to the laboratory status update.',
    'Only requests with both times recorded are timed. Older records may lack the laboratory time.',
    'Pending: samples sent that still await a laboratory status. Overdue: waiting longer than the chosen threshold.',
    'Not sent: requests where no culture sample was sent, whatever the reason.',
    'Service gap: requests where no sample was sent because the culture service was unavailable.',
    '95% CI (Wilson confidence interval) is shown with every percentage in the tables, report and summary. Rows with fewer than ' + MIN_N + ' requests are greyed because small numbers give unstable rates.',
    'Comparison: previous calendar month or year, or the equal-length period just before a custom range.'
  ].map(t => `<li>${esc(t)}</li>`).join('');

  const flag = (n) => n ? ' flag' : '';
  $('qualityList').innerHTML = [
    ['Sent samples with unknown timing', `${fmtInt(q.unknownTiming)} of ${fmtInt(q.sentN)} (${pctCI(q.unknownTiming, q.sentN)})`, q.unknownTiming],
    ['Laboratory results without a recorded time', `${fmtInt(q.untimedAnswers)} of ${fmtInt(q.answeredN)}`, q.untimedAnswers],
    ['"Other" given as the reason for no sample', `${fmtInt(q.otherReason)} of ${fmtInt(q.notSentN)}`, q.otherReason],
    ['Requests without a ward', fmtInt(q.unspecifiedWard), q.unspecifiedWard],
    ['Requests without a physician', fmtInt(q.unspecifiedDoctor), q.unspecifiedDoctor],
    ['Repeated requests (same patient, same date)', fmtInt(q.duplicates), q.duplicates],
    ['Deleted or form-only records left out', fmtInt(excluded), 0]
  ].map(([t, v, n]) => `<li class="${flag(n).trim()}"><span>${esc(t)}</span><b>${esc(v)}</b></li>`).join('');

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
    const [docs, prevDocs] = await withProgress(() => Promise.all([data.fetchRange(r.start, r.end, { force }), prevR ? data.fetchRange(prevR.start, prevR.end, { force }) : Promise.resolve(null), loadChart()]));
    if (my !== seq) return;
    const records = docs.filter(data.isCounted).map(normalize);
    // keep filter options in sync with what exists in this period
    const wardSet = new Set([...data.settings.wards, ...records.map(x => x.ward).filter(Boolean)]);
    msWard.setItems([...wardSet].map(w => ({ value: w, label: wardLabel(w) })).sort((a, b) => a.label.localeCompare(b.label)));
    if (hasPerm('adminStats')) msDoctor.setItems([...new Set(records.map(x => x.doctor).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar')).map(d => ({ value: d, label: drName(d) })));
    const filters = { wards: msWard.getSelected(), statuses: msStatus.getSelected(), doctors: hasPerm('adminStats') ? msDoctor.getSelected() : new Set() };
    const opts = { overdueHours: +$('s_overdue').value, nowMs: Date.now() };
    const m = computeMetrics(applyFilters(records, filters), opts);
    const pm = prevDocs ? computeMetrics(applyFilters(prevDocs.filter(data.isCounted).map(normalize), filters), opts) : null;
    const trend = buildTrend(applyFilters(records, filters), r.start, r.end);
    $('statsLoading').classList.add('d-none'); $('statsBody').classList.remove('d-none');
    const filtered = applyFilters(records, filters); const q = computeQuality(filtered);
    current = { r, m, pm, trend, filters, q, excluded: docs.length - records.length }; renderAll(r, m, pm, trend, filters, q, docs.length - records.length);
    Object.values(charts).forEach(c => c.resize()); renderDispensing();
  } catch (e) {
    console.error(e); $('statsLoading').innerHTML = `<div class="empty-state"><i class="bi bi-wifi-off"></i><p>${navigator.onLine ? 'Statistics could not be loaded.' : 'You are offline. Statistics need a connection.'}</p><button class="btn btn-outline-secondary mt-3" id="retryStats">Try again</button></div>`;
    $('retryStats').onclick = () => refreshStats({ force: true });
  }
}
export const statsRange = () => currentRange();

// ---------- report and summary (everything computed from the loaded data) ----------
function observations(c) {
  const { m, pm, q } = c; const out = []; const R = m.rates;
  if (R.cultureBefore != null) out.push(`Culture before antibiotics: ${pctCI(m.timing.before, m.known)} (${fmtInt(m.timing.before)} of ${fmtInt(m.known)} requests with known timing).`);
  if (m.timing.unknown && R.cultureBeforeWorst != null) out.push(`${fmtInt(m.timing.unknown)} sent samples have unknown timing; counting them all as late or all as early, the rate would lie between ${fmtPct(R.cultureBeforeWorst)} and ${fmtPct(R.cultureBeforeBest)} of all requests.`);
  if (pm && R.cultureBefore != null && pm.rates.cultureBefore != null) { const d = (R.cultureBefore - pm.rates.cultureBefore) * 100; out.push(`Culture before antibiotics ${Math.abs(d) < 0.05 ? 'did not change' : (d > 0 ? 'rose by ' : 'fell by ') + Math.abs(d).toFixed(1) + ' percentage points'} compared with the previous period.`); }
  const eligible = m.wards.filter(w => w.total >= MIN_N && (w.before + w.after + w.notSent) > 0).map(w => ({ ...w, rate: w.before / (w.before + w.after + w.notSent) })).sort((a, b) => a.rate - b.rate);
  if (eligible.length && R.cultureBefore != null && eligible[0].rate < R.cultureBefore) out.push(`Lowest culture-before rate among wards with ${MIN_N}+ requests: ${wardLabel(eligible[0].name)} at ${pctCI(eligible[0].before, eligible[0].before + eligible[0].after + eligible[0].notSent)} (${fmtInt(eligible[0].total)} requests).`);
  const topReason = Object.entries(m.reasons).sort((a, b) => b[1] - a[1])[0]; if (topReason && topReason[1] > 0) out.push(`Most common reason for no sample: ${REASONS[topReason[0]]} (${fmtInt(topReason[1])} of ${fmtInt(m.notSent)} not sent).`);
  if (m.pending.overdue) out.push(`${fmtInt(m.pending.overdue)} pending sample(s) have waited longer than the overdue limit.`);
  const lr = Object.entries(m.labReasons).sort((a, b) => b[1] - a[1])[0]; if (lr && lr[0] !== 'unspecified') out.push(`Most common laboratory problem: ${labReasonLabel(lr[0])} (${fmtInt(lr[1])}).`);
  if (q.unknownTiming + q.untimedAnswers + q.unspecifiedWard + q.unspecifiedDoctor + q.duplicates === 0) out.push('No data-quality issues were detected in this selection.');
  return out;
}
function filterText(f) {
  const a = []; if (f.wards.size) a.push(`Wards: ${[...f.wards].map(wardLabel).join(', ')}`); if (f.statuses.size) a.push(`Statuses: ${[...f.statuses].map(s => STATUS_META[s].label).join(', ')}`); if (f.doctors.size) a.push(`Physicians: ${f.doctors.size} selected`);
  return a.length ? a.join(' · ') : 'No filters';
}
function reportHtml(c) {
  const { r, m, pm, q } = c; const R = m.rates; const P = pm ? pm.rates : {}; const cmp = (cur, prev, mode) => pm && cur != null && prev != null ? ` <span>${mode === 'rate' ? `${(cur - prev) * 100 >= 0 ? '+' : ''}${((cur - prev) * 100).toFixed(1)} pp` : `${cur - prev >= 0 ? '+' : ''}${fmtInt(cur - prev)}`} vs previous</span>` : '';
  const kp = (label, value, sub, extra = '') => `<div class="rp-kpi"><span>${esc(label)}</span><b>${value}</b><span>${sub}</span>${extra}</div>`;
  const img = charts.ch_trend ? `<img alt="Requests over time" src="${charts.ch_trend.toBase64Image('image/png', 1)}"><p class="small">${['before', 'after', 'unknown', 'not_sent'].map(k => esc(TIMING_META[k].label)).join(' · ')}</p>` : '';
  const rows = m.wards.slice(0, 15).map(w => { const known = w.before + w.after + w.notSent; return `<tr><td>${esc(wardLabel(w.name))}</td><td>${w.total}</td><td>${pctCI(w.sent, w.total)}</td><td>${pctCI(w.before, known)}</td><td>${pctCI(w.received, w.received + w.rejected + w.failed)}</td><td>${w.total < MIN_N ? 'small n' : ''}</td></tr>`; }).join('');
  return `<h1>MeroTrak monthly report</h1><div class="rp-meta">Period: ${esc(rangeLabel(r))} · ${esc(filterText(c.filters))} · Generated ${esc(fmtDateTime(new Date()))}</div>
  <h2>Key figures</h2><div class="rp-kpis">
    ${kp('Requests', fmtInt(m.total), `${fmtInt(m.sent)} with a sample sent`, cmp(m.total, pm && pm.total, 'count'))}
    ${kp('Sample-sent rate', fmtPct(R.sentRate), `${fmtInt(m.sent)} of ${fmtInt(m.total)}${ciSub(m.sent, m.total)}`, cmp(R.sentRate, P.sentRate, 'rate'))}
    ${kp('Culture before antibiotics', fmtPct(R.cultureBefore), `${fmtInt(m.timing.before)} of ${fmtInt(m.known)} known${ciSub(m.timing.before, m.known)}`, cmp(R.cultureBefore, P.cultureBefore, 'rate'))}
    ${kp('Laboratory receipt rate', fmtPct(R.receiptRate), `${fmtInt(m.byStatus.confirmed)} of ${fmtInt(m.answeredN)} results${ciSub(m.byStatus.confirmed, m.answeredN)}`, cmp(R.receiptRate, P.receiptRate, 'rate'))}
    ${kp('Median laboratory response', fmtHours(m.response.median), m.response.n ? `${fmtInt(m.response.n)} timed requests` : 'No timed requests')}
    ${kp('Pending samples', fmtInt(m.pending.n), `${fmtInt(m.pending.overdue)} overdue`)}
  </div>
  <h2>Requests over time</h2>${img}
  <h2>Wards</h2><table><thead><tr><th>Ward</th><th>Requests</th><th>Sent</th><th>Culture before</th><th>Received</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="6">No data</td></tr>'}</tbody></table>
  <h2>Key observations</h2><ul>${observations(c).map(t => `<li>${esc(t)}</li>`).join('')}</ul>
  <h2>Data quality</h2><ul>${[...$('qualityList').children].map(li => `<li>${esc(li.children[0].textContent + ': ' + li.children[1].textContent)}</li>`).join('')}</ul>
  <div class="rp-foot">Definitions: culture before antibiotics = samples sent before the first dose ÷ requests with known timing (sent before, sent after, not sent). Receipt rate = received ÷ samples with a laboratory result. Rates from fewer than ${MIN_N} requests are marked "small n". Every percentage is followed by its 95% Wilson confidence interval. Figures come from the records loaded at the time of generation; deleted requests are excluded and archived requests are included. This report contains no patient names.</div>`;
}
function summaryText(c) {
  const { r, m } = c; const R = m.rates;
  return [`MeroTrak - ${rangeLabel(r)}`, `Requests: ${fmtInt(m.total)} (${fmtInt(m.sent)} with a sample sent, ${pctCI(m.sent, m.total)})`, `Culture before antibiotics: ${pctCI(m.timing.before, m.known)}`, `Laboratory receipt rate: ${pctCI(m.byStatus.confirmed, m.answeredN)}`, `Median laboratory response: ${fmtHours(m.response.median)}`, `Pending: ${fmtInt(m.pending.n)} (${fmtInt(m.pending.overdue)} overdue)`, '', ...observations(c).map(t => '- ' + t)].join('\n');
}

// Click a legend item to hide it from the chart (and from the saved image); click again to show it.
function toggleLegend(span) {
  const card = span.closest('.chart-card'); const cv = card && card.querySelector('canvas'); const ch = cv && charts[cv.id]; if (!ch) return;
  const i = [...span.parentElement.children].indexOf(span); if (i < 0 || i >= ch.data.datasets.length) return;
  ch.setDatasetVisibility(i, !ch.isDatasetVisible(i)); ch.update(); span.classList.toggle('off', !ch.isDatasetVisible(i)); span.setAttribute('aria-pressed', String(!ch.isDatasetVisible(i)));
}
// Click a bar (or its label) to hide that category from the chart and the saved image; click its label again to show it.
function toggleCategory(ch, i) {
  ch.$off = ch.$off || new Set(); if (ch.$off.has(i)) ch.$off.delete(i); else ch.$off.add(i);
  ch.data.datasets.forEach(d => { if (!d.$orig) d.$orig = [...d.data]; d.data = d.$orig.map((v, j) => ch.$off.has(j) ? null : v); }); ch.update();
}
function chartClick(e) {
  const cv = e.target.closest && e.target.closest('.chart-card canvas'); const ch = cv && charts[cv.id]; if (!ch || isPie(ch)) return;
  const pos = Chart.helpers.getRelativePosition(e, ch); const lg = ch.legend; if (lg && lg.options.display && pos.x >= lg.left && pos.x <= lg.right && pos.y >= lg.top && pos.y <= lg.bottom) return;
  const sc = ch.scales[catAxisId(ch)]; if (!sc) return; const n = (ch.data.labels || []).length; let i = -1;
  if (pos.x >= sc.left && pos.x <= sc.right && pos.y >= sc.top && pos.y <= sc.bottom) i = Math.round(sc.getValueForPixel(catAxisId(ch) === 'x' ? pos.x : pos.y));
  else { const el = ch.getElementsAtEventForMode(e, 'nearest', { intersect: true }, false)[0]; if (el) i = el.index; }
  if (i >= 0 && i < n && ch.data.datasets.length) toggleCategory(ch, i);
}
export function initStats() {
  $('view-stats').addEventListener('click', chartClick);
  $('view-stats').addEventListener('click', (e) => { const sp = e.target.closest('.chart-legend .lg'); if (sp) toggleLegend(sp); });
  $('view-stats').addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.chart-legend .lg')) { e.preventDefault(); toggleLegend(e.target); } });
  $('view-stats').addEventListener('click', (e) => { const b = e.target.closest('[data-img]'); if (b) withProgress(() => saveChartImage(b.closest('.img-dd').dataset.chart, b.dataset.img === 'table')).then(() => toast('Image saved (4K).')).catch(() => toast('The image could not be created.', false)); });
  const now = new Date(); $('s_month').value = localDateStr(now).slice(0, 7); $('s_month').max = $('s_month').value; $('sps_month').value = $('s_month').value; $('sps_month').max = $('s_month').value;
  $('sps_month').addEventListener('change', renderDispensing); $('spsRefresh').addEventListener('click', renderDispensing);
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
  $('btnReport').onclick = () => { if (!current || $('statsBody').classList.contains('d-none')) return toast('Open the statistics first.', false); $('reportSheet').innerHTML = reportHtml(current); document.body.classList.add('print-report'); setTimeout(() => window.print(), 50); };
  window.addEventListener('afterprint', () => { document.body.classList.remove('print-report'); $('reportSheet').innerHTML = ''; });
  $('btnCopy').onclick = () => { if (!current || $('statsBody').classList.contains('d-none')) return toast('Open the statistics first.', false); shareText(summaryText(current)); };
  $('defToggle').onclick = () => { const b = $('defBody'); const open = b.classList.toggle('d-none') === false; $('defToggle').setAttribute('aria-expanded', String(open)); };
  window.addEventListener('beforeprint', () => Object.values(charts).forEach(c => c.resize()));
}

// ---- save a chart as a 4K (3840 px wide) PNG with a white background, title and legend ----
const legendOf = (ch) => {
  const ds = ch.data.datasets || []; const col = (c) => Array.isArray(c) ? c[0] : (typeof c === 'string' ? c : '#64748b');
  const pie = ['doughnut', 'pie'].includes(ch.config.type) || (ds.length === 1 && Array.isArray(ds[0].backgroundColor));
  if (pie && ds[0]) return (ch.data.labels || []).map((l, i) => ({ label: String(l), color: Array.isArray(ds[0].backgroundColor) ? ds[0].backgroundColor[i % ds[0].backgroundColor.length] : col(ds[0].backgroundColor), hidden: !ch.getDataVisibility(i) })).filter(l => !l.hidden);
  return ds.length > 1 ? ds.map((d, i) => ({ d, i })).filter(({ d, i }) => d.label && !/^_/.test(d.label) && ch.isDatasetVisible(i)).map(({ d }) => ({ label: d.label, color: col(d.backgroundColor || d.borderColor) })) : [];
};
export async function saveChartImage(id, withTable = false) {
  const ch = charts[id]; if (!ch) return;
  const W = 3840, PAD = 90; const card = $(id).closest('.chart-card'); const title = (card.querySelector('.chart-head h3') || {}).textContent || 'Chart';
  const cw = ch.canvas.clientWidth || ch.width; const k = (W - 2 * PAD) / cw; const prev = ch.options.devicePixelRatio; const prevAnim = ch.options.animation;
  const offIdx = ch.$off && ch.$off.size && !isPie(ch) ? [...ch.$off].sort((a, b) => a - b) : []; const saved = offIdx.length ? { labels: ch.data.labels, sets: ch.data.datasets.map(d => d.data), off: ch.$off, bg: ch.data.datasets.map(d => d.backgroundColor) } : null; const offLabels = offIdx.map(i => String((saved ? saved.labels : [])[i]).toLowerCase());
  if (saved) { const keep = (a) => a.filter((_, j) => !saved.off.has(j)); ch.$off = new Set(); ch.data.labels = keep(saved.labels); ch.data.datasets.forEach((d, k) => { d.data = keep(d.$orig || saved.sets[k]); if (Array.isArray(d.backgroundColor)) d.backgroundColor = keep(d.backgroundColor); }); }
  const periodOf = () => { if (id.startsWith('ch_sp_')) { const ym = $('sps_month').value; if (!ym) return ''; return id === 'ch_sp_trend' ? `12 months up to ${monthLabel(ym)}` : monthLabel(ym); } return current ? rangeLabel(current.r) : ''; };
  const period = periodOf(); const subH = period ? 70 : 0;
  const lgl = ch.options.plugins && ch.options.plugins.legend && ch.options.plugins.legend.display ? ch.options.plugins.legend.labels : null; const prevFilter = lgl ? lgl.filter : undefined;
  if (lgl) lgl.filter = (item) => !item.hidden; // hidden items leave the saved image, legend included
  let img; ch.stop(); ch.options.animation = false; ch.options.devicePixelRatio = k; ch.resize(); ch.update('none');
  try {
    const src = ch.canvas; const own = !!(ch.options.plugins && ch.options.plugins.legend && ch.options.plugins.legend.display); const legend = own ? [] : legendOf(ch); const FS = 72, LS = 52;
    const probe = document.createElement('canvas').getContext('2d'); probe.font = `500 ${LS}px Inter, sans-serif`;
    let rows = legend.length ? 1 : 0; { let x = 0; legend.forEach(l => { const w = LS + 14 + probe.measureText(l.label).width + 60; if (x + w > W - 2 * PAD) { rows++; x = 0; } x += w; }); }
    const head = PAD + FS + 40 + subH + (rows ? rows * (LS + 30) + 20 : 0);
    let trs = withTable ? [...card.querySelectorAll('.chart-table table tr')].map(tr => [...tr.children].map(c => c.textContent.trim())) : [];
    if (offLabels.length) trs = trs.filter((r, ri) => ri === 0 || !offLabels.includes(String(r[0]).toLowerCase()));
    if (trs.length) { // leave hidden items out of the table too
      const pie = ['doughnut', 'pie'].includes(ch.config.type); const low = (t) => String(t).toLowerCase();
      const off = pie ? (ch.data.labels || []).filter((_, i) => !ch.getDataVisibility(i)).map(low) : ch.data.datasets.filter((_, i) => !ch.isDatasetVisible(i)).map(d => low(d.label || '')).filter(Boolean);
      if (off.length) { if (pie) trs = trs.filter((r, ri) => ri === 0 || !off.includes(low(r[0]))); else { const drop = new Set(trs[0].map((h, ci) => ci > 0 && off.some(o => o === low(h) || o.startsWith(low(h) + ' ')) ? ci : -1).filter(ci => ci > 0)); trs = trs.map(r => r.filter((_, ci) => !drop.has(ci))); } }
    } const RH = 76, TF = 40; const tableH = trs.length ? trs.length * RH + 80 : 0;
    const H = head + src.height + tableH + PAD;
    img = document.createElement('canvas'); img.width = W; img.height = H; const c = img.getContext('2d');
    c.fillStyle = '#ffffff'; c.fillRect(0, 0, W, H); c.textBaseline = 'top';
    c.fillStyle = '#0f172a'; c.font = `700 ${FS}px Inter, sans-serif`; c.fillText(title, PAD, PAD);
    if (period) { c.fillStyle = '#475569'; c.font = `500 52px Inter, sans-serif`; c.fillText('Data: ' + period, PAD, PAD + FS + 22); }
    let x = PAD, y = PAD + FS + 40 + subH; c.fillStyle = '#334155'; c.font = `500 ${LS}px Inter, sans-serif`;
    legend.forEach(l => { const w = LS + 14 + c.measureText(l.label).width + 60; if (x + w > W - PAD && x > PAD) { x = PAD; y += LS + 30; } c.fillStyle = l.color; c.fillRect(x, y + 3, LS - 6, LS - 6); c.fillStyle = '#334155'; c.fillText(l.label, x + LS + 8, y); x += w; });
    c.drawImage(src, PAD, head, src.width, src.height);
    if (trs.length) {
      const cols = trs[0].length; const first = cols > 1 ? Math.round((W - 2 * PAD) * 0.36) : W - 2 * PAD; const rest = cols > 1 ? Math.floor((W - 2 * PAD - first) / (cols - 1)) : 0; let ty = head + src.height + 60;
      const fit = (t, w) => { let o = t; while (o.length > 1 && c.measureText(o).width > w - 40) o = o.slice(0, -1); return o === t ? t : o.trimEnd() + '\u2026'; };
      trs.forEach((r, ri) => {
        if (ri === 0) { c.fillStyle = '#f1f5f9'; c.fillRect(PAD, ty, W - 2 * PAD, RH); }
        c.fillStyle = '#e2e8f0'; c.fillRect(PAD, ty + RH - 2, W - 2 * PAD, 2);
        c.font = `${ri === 0 ? 700 : 500} ${TF}px Inter, sans-serif`; c.fillStyle = ri === 0 ? '#0f172a' : '#334155'; c.textBaseline = 'middle';
        r.forEach((t, ci) => { const x0 = PAD + (ci === 0 ? 0 : first + (ci - 1) * rest); const w = ci === 0 ? first : rest; c.textAlign = ci === 0 ? 'left' : 'right'; c.fillText(fit(t, w), ci === 0 ? x0 + 20 : x0 + w - 20, ty + RH / 2); });
        ty += RH;
      });
      c.textAlign = 'left'; c.textBaseline = 'top';
    }
  } finally { if (lgl) { if (prevFilter === undefined) delete lgl.filter; else lgl.filter = prevFilter; }
    if (saved) { ch.$off = saved.off; ch.data.labels = saved.labels; ch.data.datasets.forEach((d, k) => { d.data = d.$orig ? d.$orig.map((v, j) => ch.$off.has(j) ? null : v) : saved.sets[k]; d.backgroundColor = saved.bg[k]; }); }
    if (prev === undefined) delete ch.options.devicePixelRatio; else ch.options.devicePixelRatio = prev; ch.options.animation = prevAnim; ch.resize(); ch.update('none'); }
  const blob = await new Promise(res => img.toBlob(res, 'image/png'));
  const name = 'MeroTrak ' + (title + (period ? ' ' + period : '')).replace(/\//g, '-').replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').trim() + ' 4K.png';
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ---------- Dispensing statistics (administrator only; one month plus a 12-month trend) ----------
let spSeq = 0;
const AMBER = '#d97706'; const RED = '#be123c';
const monthShort = (ym) => new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 1).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' });
// Prints the value at the end of every bar (first dataset only, so stacked charts are left alone).
const endLabels = (fmt) => ({ id: 'endLabels', afterDatasetsDraw(chart) {
  const ds = chart.data.datasets[0]; if (chart.data.datasets.length > 1) return; const meta = chart.getDatasetMeta(0); const ctx = chart.ctx; const horiz = chart.options.indexAxis === 'y';
  ctx.save(); ctx.font = '600 11px Inter, sans-serif'; ctx.fillStyle = '#334155'; ctx.textBaseline = 'middle';
  meta.data.forEach((el, i) => { const v = ds.data[i]; if (v == null) return; const t = fmt(v, i); if (horiz) { ctx.textAlign = 'left'; ctx.fillText(t, el.x + 5, el.y); } else { ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.fillText(t, el.x, el.y - 4); } });
  ctx.restore(); } });
const hOpts = (extra = {}) => { const o = barOpts(true); return { ...o, layout: { padding: { right: 46 } }, ...extra }; };
const vOpts = () => { const o = barOpts(false); return { ...o, layout: { padding: { top: 18 } } }; };
const stackedOpts = (horizontal) => { const o = barOpts(horizontal); const a = horizontal ? 'x' : 'y'; const b = horizontal ? 'y' : 'x';
  return { ...o, interaction: { mode: 'index', intersect: false }, scales: { [a]: { ...o.scales[a], stacked: true }, [b]: { ...o.scales[b], stacked: true } }, plugins: { legend: { display: true, position: 'bottom', labels: { boxWidth: 12, boxHeight: 12, usePointStyle: false } } } }; };
const boxH = (id, rows) => { $(id).parentElement.style.height = Math.max(200, rows * 36 + 50) + 'px'; };
const drawSp = (id, cfg, table, has) => { (cfg.data.datasets || []).forEach(d => { if (d.maxBarThickness == null) d.maxBarThickness = 40; }); drawChart(id, cfg, table, has); };
const ageText = (d) => d == null ? '-' : d < 60 ? `${Math.round(d)} days` : d < 730 ? `${f1(d / 30.4)} months` : `${f1(d / 365.25)} years`;
const f1 = (x) => (Math.round(x * 10) / 10).toString();

export async function renderDispensing() {
  const sec = $('spStatsSection'); if (!sec || !isAdmin()) return;
  const ym = $('sps_month').value; if (!ym) return; const my = ++spSeq;
  let s; try { s = await withProgress(() => computeSupplyStats(ym)); } catch (e) { console.error(e); $('spsBody').classList.add('d-none'); $('spsEmpty').classList.remove('d-none'); $('spsEmpty').querySelector('p').textContent = navigator.onLine ? 'Dispensing statistics could not be loaded.' : 'You are offline and this month is not on this device.'; return; }
  if (my !== spSeq) return;
  const has = s.n > 0; $('spsBody').classList.toggle('d-none', !has); $('spsEmpty').classList.toggle('d-none', has); $('spsEmpty').querySelector('p').textContent = 'No dispensing entries in this month.';
  if (!has) { ['ch_sp_trend', 'ch_sp_stay', 'ch_sp_wards', 'ch_sp_course', 'ch_sp_age', 'ch_sp_comp', 'ch_sp_waste', 'ch_sp_link', 'ch_sp_dx', 'ch_sp_reg'].forEach(id => { if (charts[id]) { charts[id].destroy(); delete charts[id]; } }); return; }
  const p = s.pills;
  $('spsKpi').innerHTML = [
    kpi('Patients', fmtInt(s.n), `${fmtInt(p.male)} male \u00b7 ${fmtInt(p.female)} female`, '', true),
    kpi('Vials dispensed', fmtInt(p.total), `${fmtInt(p.g1)} \u00d7 1 g \u00b7 ${fmtInt(p.g5)} \u00d7 500 mg`),
    kpi('Average stay on meropenem', `${f1(p.avgStay)} days`, `${p.medianStay == null ? '' : `median ${f1(p.medianStay)} days \u00b7 `}whole course, including the neighbouring months`),
    kpi('Days of therapy (DOT)', fmtInt(p.days), 'patient-days in this month, each day counted once'),
    kpi('Median age', ageText(p.medianAgeDays), p.q1AgeDays == null ? 'from the age as entered' : `IQR ${ageText(p.q1AgeDays)} to ${ageText(p.q3AgeDays)}`),
    kpi('Potential unused in vials', s.waste.dispensed ? `${Math.round(s.waste.waste / s.waste.dispensed * 100)}%` : '-', `${fmtInt(Math.round(s.waste.waste))} mg of ${fmtInt(Math.round(s.waste.dispensed))} mg`)
  ].join('');
  // consumption trend
  drawSp('ch_sp_trend', { type: 'bar', data: { labels: s.trend.map(t => monthShort(t.ym)), datasets: [{ label: '1 g vials', data: s.trend.map(t => t.g1), backgroundColor: PRIMARY, borderRadius: 3 }, { label: '500 mg vials', data: s.trend.map(t => t.g5), backgroundColor: AMBER, borderRadius: 3 }] }, options: stackedOpts(false) },
    [['Month', '1 g vials', '500 mg vials', 'Total'], ...s.trend.map(t => [monthShort(t.ym), t.g1, t.g5, t.g1 + t.g5])], true);
  // stay by ward
  const st = [...s.stayByWard].sort((a, b) => b.mean - a.mean); boxH('ch_sp_stay', st.length);
  drawSp('ch_sp_stay', { type: 'bar', data: { labels: st.map(w => w.ward), datasets: [{ data: st.map(w => Math.round(w.mean * 10) / 10), backgroundColor: PRIMARY, borderRadius: 4 }] },
    options: { ...hOpts(), plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.raw} days on average (${st[c.dataIndex].n} patient${st[c.dataIndex].n === 1 ? '' : 's'})` } } } }, plugins: [endLabels(v => v + ' d')] },
    [['Ward', 'Patients', 'Mean days', 'Median days', 'Shortest', 'Longest'], ...st.map(w => [w.ward, w.n, f1(w.mean), f1(w.median), w.min, w.max]), ['All wards', s.n, f1(p.avgStay), p.medianStay == null ? '-' : f1(p.medianStay), '', '']], st.length > 0);
  // vials by ward, split by regimen
  const PAL = [PRIMARY, '#0369a1', AMBER, '#7c3aed', '#be185d', '#0d9488', '#64748b'];
  const stk = (id, st, unit, tblHead) => { boxH(id, st.wards.length + 1);
    drawSp(id, { type: 'bar', data: { labels: st.wards, datasets: st.regs.map((r, j) => ({ label: r, data: st.data.map(row => row[j]), backgroundColor: PAL[j % PAL.length], borderColor: '#fff', borderWidth: 1 })) }, options: stackedOpts(true) },
      [[tblHead, ...st.regs, 'Total'], ...st.wards.map((w, i) => [w, ...st.data[i], st.data[i].reduce((a, b) => a + b, 0)])], st.wards.length > 0); };
  stk('ch_sp_wards', s.wardStack, 'vials', 'Ward');
  // course, age
  drawSp('ch_sp_course', { type: 'bar', data: { labels: s.course.map(c => c[0]), datasets: [{ data: s.course.map(c => c[1]), backgroundColor: PRIMARY, borderRadius: 4 }] }, options: vOpts(), plugins: [endLabels(v => String(v))] }, [['Days on meropenem', 'Patients'], ...s.course.map(c => [c[0], c[1]])], true);
  boxH('ch_sp_age', s.ageList.length);
  drawSp('ch_sp_age', { type: 'bar', data: { labels: s.ageList.map(a => a[0]), datasets: [{ data: s.ageList.map(a => a[1]), backgroundColor: PRIMARY, borderRadius: 4 }] }, options: hOpts(), plugins: [endLabels(v => String(v))] }, [['Age group', 'Patients', 'Share'], ...s.ageList.map(a => [a[0], a[1], pctCI(a[1], s.n)])], s.ageList.length > 0);
  // compliance
  const cin = (k) => { const w = wilson(k, s.n); return w ? `95% CI ${Math.round(w.low * 100)}\u2013${Math.round(w.high * 100)}%` : ''; };
  const small = s.n < MIN_N ? ' \u00b7 small number' : '';
  drawSp('ch_sp_comp', { type: 'bar', data: { labels: s.compliance.map(c => c[0]), datasets: [{ data: s.compliance.map(c => Math.round(c[1] / s.n * 1000) / 10), backgroundColor: [PRIMARY, PRIMARY, AMBER], borderRadius: 4 }] },
    options: { ...hOpts(), scales: { x: { beginAtZero: true, max: 100, ticks: { callback: (v) => v + '%' }, grid: { color: GRID }, border: { display: false } }, y: { grid: { display: false }, ticks: { autoSkip: false } } }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${s.compliance[c.dataIndex][1]} of ${s.n} patients (${c.raw}%, ${cin(s.compliance[c.dataIndex][1])})` } } } }, plugins: [endLabels((v, i) => `${s.compliance[i][1]} of ${s.n}`)] },
    [['Item', 'Patients', 'Share'], ...s.compliance.map(c => [c[0], `${c[1]} of ${s.n}`, pctCI(c[1], s.n) + small])], true);
  // prescribed vs dispensed
  const mgs = [['Prescribed', Math.round(s.waste.prescribed), PRIMARY], ['Dispensed', Math.round(s.waste.dispensed), '#0369a1'], ['Potential unused', Math.round(s.waste.waste), RED]];
  drawSp('ch_sp_waste', { type: 'bar', data: { labels: mgs.map(m => m[0]), datasets: [{ data: mgs.map(m => m[1]), backgroundColor: mgs.map(m => m[2]), borderRadius: 4 }] }, options: { ...vOpts(), scales: { y: { beginAtZero: true, ticks: { callback: (v) => fmtInt(v) + ' mg' }, grid: { color: GRID }, border: { display: false } }, x: { grid: { display: false } } }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${fmtInt(c.raw)} mg` } } } }, plugins: [endLabels(v => fmtInt(v))] },
    [['Item', 'Milligrams'], ...mgs.map(m => [m[0], fmtInt(m[1])]), ['Advance doses (Friday and holidays), vials', s.waste.advance]], true);
  // link with the register and laboratory
  const notes = []; let linkRows;
  if (s.n < MIN_N) notes.push(`Only ${s.n} patient${s.n === 1 ? '' : 's'} in this month: percentages and averages are unreliable.`);
  notes.push('Potential unused vials: assumes an opened vial is not shared between doses, so it is an upper limit.');
  notes.push('Sensitivity test is marked as requested by the user when dispensing; the register link shows what was actually received.');
  if (s.covered) { const l = s.link; linkRows = [['Dispensed patients', s.n], ['With a register request', l.withReq], ['Sample received', l.received], ['Culture result recorded', l.result]];
    if (l.lagMedian != null) notes.push(`Median time from the register request to the first dispensing: ${f1(l.lagMedian)} day${Math.abs(l.lagMedian) === 1 ? '' : 's'}.`);
    if (l.without.length) notes.push(`Dispensed without a register request (${l.without.length}): ${l.without.slice(0, 15).join(' \u00b7 ')}${l.without.length > 15 ? ' ...' : ''}`); }
  else { linkRows = []; notes.push('The register data for this month is not loaded, so the link with the register cannot be shown.'); }
  boxH('ch_sp_link', Math.max(linkRows.length, 3));
  drawSp('ch_sp_link', { type: 'bar', data: { labels: linkRows.map(r => r[0]), datasets: [{ data: linkRows.map(r => r[1]), backgroundColor: [PRIMARY, '#0369a1', '#0d9488', '#7c3aed'], borderRadius: 4 }] }, options: hOpts(), plugins: [endLabels(v => String(v))] }, [['Step', 'Patients', 'Share of dispensed'], ...linkRows.map(r => [r[0], r[1], pctCI(r[1], s.n)])], linkRows.length > 0);
  // diagnoses and regimens
  boxH('ch_sp_dx', s.dx.length);
  drawSp('ch_sp_dx', { type: 'bar', data: { labels: s.dx.map(d => d[0]), datasets: [{ data: s.dx.map(d => d[1]), backgroundColor: PRIMARY, borderRadius: 4 }] }, options: hOpts(), plugins: [endLabels(v => String(v))] }, [['Diagnosis', 'Patients'], ...s.dx.map(d => [d[0], d[1]])], s.dx.length > 0);
  stk('ch_sp_reg', s.regStack, 'patients', 'Ward');
  $('spsNotes').innerHTML = notes.map(n => `<li>${esc(n)}</li>`).join('');
  Object.values(charts).forEach(c => c.resize());
}

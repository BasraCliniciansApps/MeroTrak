// CSV export with a date-range picker.
import { CULTURE_RESULTS, STATUS_META, statusKey, REASONS, labReasonLabel, wardLabel, localDateStr } from './config.js';
import { parseServiceDetails } from './legacy.js';
import { toCsv, addDays, normalize, toMs } from './analytics.js';
import * as data from './data.js';
import { $, modal, hideModal, setBusy, withProgress, download, toast } from './ui.js';

export function openExport(from, to) {
  $('x_from').value = from || addDays(localDateStr(), -29); $('x_to').value = to || localDateStr(); $('exportError').textContent = ''; modal('exportModal').show();
}
const TIMING = { before: 'Before antibiotics', after: 'After antibiotics', unknown: 'Timing unknown' };
const CULTURE = { before: 'Yes', after: 'No', unknown: 'Unknown' };
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const iso = (ms) => ms ? new Date(ms).toISOString() : '';

// Each row is built from the stored record; names are left out unless the person chooses to include them.
export function exportRow(o, withNames) {
  const n = normalize(o); const sk = statusKey(o); let reason = '', det = '', period = '', hour = '', sampleType = '';
  if (sk === 'not_sent') {
    const key = o.status === 'doctor_refused' || !o.notSentReason ? 'doctor_refused' : o.notSentReason; reason = REASONS[key] || REASONS.other; det = o.notSentDetails || '';
    if (key === 'no_service') { const p = parseServiceDetails(det); if (p.timing) period = p.timing.label; if (p.hour != null) hour = String(p.hour).padStart(2, '0'); det = p.timing ? `${p.timing.label}${p.time ? ' at ' + p.time : ''}` : det; }
    if (key === 'no_tools') sampleType = o.notSentDetails || '';
  }
  const created = toMs(o.createdAt); const cd = created ? new Date(created) : null; const lab = toMs(o.labAt);
  const timing = sk === 'not_sent' ? '' : (TIMING[n.timing] || '');
  const culture = sk === 'not_sent' ? 'No' : (CULTURE[n.timing] || '');
  return [
    o.id || '', o.orderDate || '', iso(created), wardLabel(o.ward), o.ward || '', n.doctor || '', ...(withNames ? [o.patientName || ''] : []),
    timing, culture, STATUS_META[sk].label, o.labReason ? labReasonLabel(o.labReason) : '', o.labNote || '', reason, det, period, hour, sampleType,
    n.result ? CULTURE_RESULTS[n.result].label : '', n.organisms.join('; '), o.labBy || '', iso(lab), n.responseHours != null ? n.responseHours.toFixed(2) : '', cd ? DAYS[cd.getDay()] : '', cd ? String(cd.getHours()).padStart(2, '0') : '', o.isArchived ? 'Yes' : 'No'
  ];
}
export const exportHeaders = (withNames) => ['Request ID', 'Request date', 'Created at (UTC)', 'Ward', 'Ward as stored', 'Physician', ...(withNames ? ['Patient name'] : []),
  'Sample timing', 'Culture before antibiotics', 'Laboratory status', 'Laboratory problem reason', 'Laboratory note', 'Reason not sent', 'Reason details', 'Service period', 'Service hour', 'Missing sample type',
  'Culture result', 'Organisms', 'Updated by', 'Updated at (UTC)', 'Response hours', 'Weekday requested', 'Hour requested', 'Archived'];

export function initExport() {
  $('exportGo').onclick = async () => {
    const f = $('x_from').value, t = $('x_to').value; const err = $('exportError');
    if (!f || !t) { err.textContent = 'Choose both dates.'; return; } if (f > t) { err.textContent = 'The start date must be before the end date.'; return; }
    err.textContent = ''; const btn = $('exportGo'); setBusy(btn, true, 'Preparing file');
    try {
      const docs = await withProgress(() => data.fetchRange(f, t, { force: true }));
      const incl = $('x_archived').checked; const withNames = !$('x_deid').checked;
      const rows = docs.filter(o => data.isCounted(o) && (incl || !o.isArchived)).sort((a, b) => String(a.orderDate).localeCompare(String(b.orderDate))).map(o => exportRow(o, withNames));
      if (!rows.length) { err.textContent = 'There are no records in this range.'; return; }
      download(`MeroTrak_${f}_to_${t}.csv`, toCsv(exportHeaders(withNames), rows)); toast(`${rows.length} records exported.`); await hideModal('exportModal');
    } catch (e) { err.textContent = navigator.onLine ? 'Export failed. Try again.' : 'You are offline. Export needs a connection.'; } finally { setBusy(btn, false); }
  };
}

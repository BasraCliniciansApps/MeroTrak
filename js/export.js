// CSV export with a date-range picker.
import { STATUS_META, statusKey, REASONS, wardLabel, fmtDateTime, localDateStr } from './config.js';
import { parseServiceDetails } from './legacy.js';
import { toCsv, addDays } from './analytics.js';
import * as data from './data.js';
import { $, modal, hideModal, setBusy, withProgress, download, toast } from './ui.js';

export function openExport(from, to) {
  $('x_from').value = from || addDays(localDateStr(), -29); $('x_to').value = to || localDateStr(); $('exportError').textContent = ''; modal('exportModal').show();
}
const HEADERS = ['Patient name', 'Physician', 'Ward', 'Request date', 'Laboratory status', 'Sample timing', 'Reason not sent', 'Reason details', 'Updated by', 'Updated at', 'Archived'];
const TIMING = { before: 'Before antibiotics', after: 'After antibiotics', unknown: 'Timing unknown' };

export function initExport() {
  $('exportGo').onclick = async () => {
    const f = $('x_from').value, t = $('x_to').value; const err = $('exportError');
    if (!f || !t) { err.textContent = 'Choose both dates.'; return; } if (f > t) { err.textContent = 'The start date must be before the end date.'; return; }
    err.textContent = ''; const btn = $('exportGo'); setBusy(btn, true, 'Preparing file');
    try {
      const docs = await withProgress(() => data.fetchRange(f, t, { force: true }));
      const incl = $('x_archived').checked;
      const rows = docs.filter(o => data.isCounted(o) && (incl || !o.isArchived)).sort((a, b) => String(a.orderDate).localeCompare(String(b.orderDate))).map(o => {
        const sk = statusKey(o); let reason = '', det = o.notSentDetails || '';
        if (sk === 'not_sent') { const key = o.status === 'doctor_refused' || !o.notSentReason ? 'doctor_refused' : o.notSentReason; reason = REASONS[key] || REASONS.other; if (key === 'no_service') { const p = parseServiceDetails(det); det = p.timing ? `${p.timing.label}${p.time ? ' at ' + p.time : ''}` : det; } } else det = '';
        return [o.patientName || '', o.doctorName || '', wardLabel(o.ward), o.orderDate || '', STATUS_META[sk].label, TIMING[o.sampleTiming] || '', reason, det, o.labBy || '', o.labAt && o.labAt.toDate ? fmtDateTime(o.labAt.toDate()) : '', o.isArchived ? 'Yes' : 'No'];
      });
      if (!rows.length) { err.textContent = 'There are no records in this range.'; return; }
      download(`MeroTrak_${f}_to_${t}.csv`, toCsv(HEADERS, rows)); toast(`${rows.length} records exported.`); await hideModal('exportModal');
    } catch (e) { err.textContent = navigator.onLine ? 'Export failed. Try again.' : 'You are offline. Export needs a connection.'; } finally { setBusy(btn, false); }
  };
}

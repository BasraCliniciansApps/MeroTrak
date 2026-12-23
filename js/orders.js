// Register (new request, list, edit, delete) and the laboratory worklist.
import { STATUSES, STATUS_META, statusKey, SAMPLE_TYPES, REASONS, LAB_REASONS, labReasonLabel, NOTE_MAX, LAB_NOTE_MAX, wardLabel, fmtDate, fmtDateTime, fmtHours, localDateStr, esc, cleanName, normName, similarName, CULTURE_RESULTS, drName, MAX_ORGANISMS, ORGANISM_RE, resultLabel } from './config.js';
import { SERVICE_TIMINGS, SERVICE_TIME_TOKEN, buildServiceDetails, parseServiceDetails } from './legacy.js';
import { toMs, addDays } from './analytics.js';
import { auth, persistent } from './fb.js';
import { F } from './fb.js';
import * as data from './data.js';
import { session, hasPerm, isAdmin } from './auth.js';
import { notifyNew, setTitleCount } from './alerts.js';
import { $, alertBox, confirmBox, over, setBusy, withProgress, withTimeout, shareText, toast, modal, hideModal, showModal, validateName, wireNameField, setFieldError, createCombo, latinKeys, createMultiSelect, emptyState, skeletons } from './ui.js';

const PAGE = 20; let shown = PAGE; let msWard, msStatus, msDoctor, msTiming, msLabWard, activeLabId = null; let labSort = 'age'; let labMode = 'waiting'; let labMonth = '';
const deviceId = (() => { let d = localStorage.getItem('merotrak_device_id'); if (!d) { d = 'dev_' + Math.random().toString(36).slice(2, 11) + '_' + Date.now(); localStorage.setItem('merotrak_device_id', d); } return d; })();

// ---------- shared sample block ----------
const SAMPLE_OPTS = [['sent_before', 'Before antibiotics'], ['sent_after', 'After antibiotics'], ['sent_unknown', 'Timing unknown'], ['not_sent', 'Not sent']];
const REASON_OPTS = [['doctor_refused', 'Physician declined to send a sample'], ['no_tools', 'Supplies for collecting or culturing unavailable'], ['no_service', 'Culture service unavailable'], ['other', 'Other reason']];
function sampleBlockHtml(p) {
  return `<label class="form-label" id="${p}_sampleLbl"><i class="bi bi-droplet-half me-1 text-primary"></i>Culture sample</label>
  <input type="hidden" id="${p}_sample" value="">
  <div class="seg seg-grid" role="radiogroup" aria-labelledby="${p}_sampleLbl" id="${p}_sampleSeg">${SAMPLE_OPTS.map(([v, l]) => `<button type="button" role="radio" aria-checked="false" data-v="${v}">${l}</button>`).join('')}</div>
  <div class="field-hint">Sent: timing of the sample relative to the first antibiotic dose.</div>
  <div class="field-error" data-error-for="${p}_sample"></div>
  <div id="${p}_reasonBox" class="reason-box d-none">
    <label class="form-label" for="${p}_reason">Reason no sample was sent</label>
    <select id="${p}_reason" class="form-select"><option value="" disabled selected>Select a reason</option>${REASON_OPTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
    <div class="field-error" data-error-for="${p}_reason"></div>
    <div id="${p}_toolsBox" class="d-none mt-3"><label class="form-label" for="${p}_toolType">Missing sample type</label>
      <select id="${p}_toolType" class="form-select"><option value="" disabled selected>Select sample type</option>${SAMPLE_TYPES.map(t => `<option value="${t}">${t}</option>`).join('')}</select>
      <input type="text" id="${p}_toolOther" class="form-control mt-2 d-none" maxlength="60" placeholder="Specify the sample type">
      <div class="field-error" data-error-for="${p}_toolType"></div></div>
    <div id="${p}_svcBox" class="d-none mt-3"><div class="form-grid">
      <div class="field"><label class="form-label" for="${p}_svcTiming">Service unavailable during</label><select id="${p}_svcTiming" class="form-select">${SERVICE_TIMINGS.map(t => `<option value="${esc(t.value)}">${t.label}</option>`).join('')}</select></div>
      <div class="field"><label class="form-label" for="${p}_svcTime">Time of request</label><input type="time" id="${p}_svcTime" class="form-control"></div></div>
      <div class="field-error" data-error-for="${p}_svcTime"></div></div>
    <div id="${p}_otherBox" class="d-none mt-3"><label class="form-label" for="${p}_otherReason">Please explain</label><input type="text" id="${p}_otherReason" class="form-control" maxlength="120" placeholder="Reason the sample was not sent"><div class="field-error" data-error-for="${p}_otherReason"></div></div>
  </div>`;
}
function bindSampleBlock(p) {
  const sync = () => {
    const cur = $(`${p}_sample`).value; $(`${p}_sampleSeg`).querySelectorAll('button').forEach(b => { const on = b.dataset.v === cur; b.classList.toggle('active', on); b.setAttribute('aria-checked', String(on)); });
    const nots = cur === 'not_sent'; $(`${p}_reasonBox`).classList.toggle('d-none', !nots);
    const r = nots ? $(`${p}_reason`).value : '';
    $(`${p}_toolsBox`).classList.toggle('d-none', r !== 'no_tools'); $(`${p}_svcBox`).classList.toggle('d-none', r !== 'no_service'); $(`${p}_otherBox`).classList.toggle('d-none', r !== 'other');
    $(`${p}_toolOther`).classList.toggle('d-none', $(`${p}_toolType`).value !== 'Other');
  };
  [`${p}_sample`, `${p}_reason`, `${p}_toolType`].forEach(id => $(id).addEventListener('change', sync));
  $(`${p}_sampleSeg`).addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (!b) return; $(`${p}_sample`).value = b.dataset.v; setFieldError(`${p}_sample`, ''); $(`${p}_sample`).dispatchEvent(new Event('change')); });
  sync(); return sync;
}
function resetSample(p) { $(`${p}_sample`).value = ''; [`${p}_reason`, `${p}_toolType`].forEach(id => { $(id).selectedIndex = 0; }); [`${p}_toolOther`, `${p}_svcTime`, `${p}_otherReason`].forEach(id => { $(id).value = ''; }); $(`${p}_sample`).dispatchEvent(new Event('change')); }
function readSample(p) {
  let ok = true; const err = (id, m) => { setFieldError(`${p}_${id}`, m); ok = false; };
  ['sample', 'reason', 'toolType', 'svcTime', 'otherReason'].forEach(id => setFieldError(`${p}_${id}`, ''));
  const s = $(`${p}_sample`).value; const out = { status: 'pending', sampleTiming: null, notSentReason: null, notSentDetails: null };
  if (!s) { err('sample', 'Select the culture sample status.'); return { ok }; }
  if (s === 'sent_before') out.sampleTiming = 'before'; else if (s === 'sent_after') out.sampleTiming = 'after'; else if (s === 'sent_unknown') out.sampleTiming = 'unknown';
  else {
    out.status = 'not_sent'; out.notSentReason = $(`${p}_reason`).value;
    if (!out.notSentReason) err('reason', 'Select the reason.');
    else if (out.notSentReason === 'no_tools') { const t = $(`${p}_toolType`).value; const v = t === 'Other' ? cleanName($(`${p}_toolOther`).value) : t; if (!v) err('toolType', 'Select or specify the sample type.'); else out.notSentDetails = v; }
    else if (out.notSentReason === 'no_service') { const t = $(`${p}_svcTime`).value; if (!t) err('svcTime', 'Enter the time of the request.'); else out.notSentDetails = buildServiceDetails($(`${p}_svcTiming`).value, t); }
    else if (out.notSentReason === 'other') { const v = cleanName($(`${p}_otherReason`).value); if (!v) err('otherReason', 'Explain the reason.'); else out.notSentDetails = v; }
  }
  return { ok, data: out };
}
function fillSample(p, o) {
  const notSent = statusKey(o) === 'not_sent';
  $(`${p}_sample`).value = notSent ? 'not_sent' : ({ before: 'sent_before', after: 'sent_after', unknown: 'sent_unknown' }[o.sampleTiming] || '');
  $(`${p}_reason`).value = notSent ? (REASONS[o.notSentReason] ? o.notSentReason : 'doctor_refused') : '';
  const det = o.notSentDetails || '';
  if (notSent && o.notSentReason === 'no_tools') { if (SAMPLE_TYPES.includes(det)) $(`${p}_toolType`).value = det; else { $(`${p}_toolType`).value = 'Other'; $(`${p}_toolOther`).value = det; } }
  if (notSent && o.notSentReason === 'no_service') { const pr = parseServiceDetails(det); if (pr.timing) $(`${p}_svcTiming`).value = pr.timing.value; $(`${p}_svcTime`).value = pr.time; }
  if (notSent && o.notSentReason === 'other') $(`${p}_otherReason`).value = det;
  $(`${p}_sample`).dispatchEvent(new Event('change'));
}

// ---------- ward / physician lists ----------
function wardOptions(selected) {
  const list = [...data.settings.wards]; if (selected && !list.includes(selected)) list.push(selected);
  return `<option value="" disabled ${selected ? '' : 'selected'}>Select ward</option>` + list.map(w => `<option value="${esc(w)}" ${w === selected ? 'selected' : ''}>${esc(wardLabel(w))}</option>`).join('');
}
let listSig = '';
export function refreshLists() {
  const sig = JSON.stringify([data.settings.wards, data.settings.physicians.length, Object.keys(data.settings.doctorAliases).length, data.allOrders().length]); if (sig === listSig) return; listSig = sig;
  const keep = { f: $('f_ward').value, e: $('e_ward').value };
  $('f_ward').innerHTML = wardOptions(keep.f); $('e_ward').innerHTML = wardOptions(keep.e);
  const seen = new Set(data.settings.wards); data.allOrders().forEach(o => o.ward && seen.add(o.ward));
  msWard.setItems([...seen].map(w => ({ value: w, label: wardLabel(w) })).sort((a, b) => a.label.localeCompare(b.label)));
  msLabWard.setItems([...seen].map(w => ({ value: w, label: wardLabel(w) })).sort((a, b) => a.label.localeCompare(b.label)));
  const al = data.settings.doctorAliases; const dn = new Set(data.settings.physicians); data.allOrders().forEach(o => { const n = orderDocName(o); if (n) dn.add(n); });
  msDoctor.setItems([...dn].sort((x, y) => x.localeCompare(y, 'ar')).map(n => ({ value: n, label: drName(n) })));
  const hint = $('doctorHint'); const n = data.settings.physicians.length;
  hint.classList.remove('d-none'); hint.textContent = n ? 'Pick from the list, or type a new name to add it.' : 'The physician list is empty. Type the name in Arabic.';
}

// ---------- remembered ward and physician (per user, on this device) ----------
const lastKey = () => 'merotrak_last_' + ((auth.currentUser && auth.currentUser.uid) || '');
const loadLast = () => { try { return JSON.parse(localStorage.getItem(lastKey()) || '{}'); } catch (e) { return {}; } };
const saveLast = () => { try { localStorage.setItem(lastKey(), JSON.stringify({ ward: $('f_ward').value, doctor: cleanName($('f_doctor').value) })); } catch (e) {} };
let prefilled = false;
function prefillLast() {
  if (prefilled || !data.state.settingsReady || !auth.currentUser) return; prefilled = true;
  const l = loadLast();
  if (l.ward && !$('f_ward').value && data.settings.wards.includes(l.ward)) $('f_ward').value = l.ward;
  if (l.doctor && !cleanName($('f_doctor').value) && (!data.settings.physicians.length || data.settings.physicians.includes(l.doctor))) $('f_doctor').value = l.doctor;
}
const setWard = (sel, w) => { sel.innerHTML = wardOptions(w || ''); };

// Patients seen recently on this device's live window (newest first), with ward and date as context.
function recentPatients() {
  const seen = new Set(), out = [];
  for (const o of data.allOrders()) {
    if (!data.isCounted(o)) continue; const n = cleanName(o.patientName); if (!n) continue; const k = normName(n); if (seen.has(k)) continue; seen.add(k);
    out.push({ value: n, sub: `${wardLabel(o.ward)} · ${fmtDate(o.orderDate)}` }); if (out.length >= 200) break;
  }
  return out;
}
function doctorChoices() {
  const list = data.settings.physicians; const recent = [];
  for (const o of data.allOrders()) { const n = cleanName(o.doctorName); if (n && list.includes(n) && !recent.includes(n)) recent.push(n); if (recent.length >= 3) break; }
  return [...recent, ...list.filter(n => !recent.includes(n))];
}

// ---------- new request ----------
const parseDay = (s) => Date.parse(s + 'T00:00:00Z');
function findDuplicates(name, date) {
  const win = data.settings.dupDays; if (!win) return []; const key = normName(name);
  return data.allOrders().filter(o => data.isCounted(o) && normName(o.patientName) === key && o.orderDate && Math.abs(parseDay(o.orderDate) - parseDay(date)) <= win * 86400000);
}
// Same first two names (for example the third name or surname was left out) in the same ward within the window.
function findNear(name, date, ward) {
  const win = data.settings.dupDays; if (!win || !ward) return []; const key = normName(name);
  return data.allOrders().filter(o => data.isCounted(o) && o.ward === ward && o.patientName && normName(o.patientName) !== key && similarName(o.patientName, name) && o.orderDate && Math.abs(parseDay(o.orderDate) - parseDay(date)) <= win * 86400000);
}
function updateDupWarn() {
  const n = cleanName($('f_patient').value); const date = $('f_date').value; const d = n && date ? findDuplicates(n, date) : []; const near = n && date ? findNear(n, date, $('f_ward').value) : []; const w = $('dupWarn');
  w.classList.toggle('d-none', !d.length && !near.length);
  const parts = [];
  if (d.length) parts.push(`This patient already has ${d.length} request(s) within ${data.settings.dupDays} day(s):\n` + d.slice(0, 3).map(o => `${fmtDate(o.orderDate)} · ${wardLabel(o.ward)} · ${STATUS_META[statusKey(o)].label}`).join('\n'));
  if (near.length) parts.push('A similar name was already requested in this ward. Check whether it is the same patient:\n' + near.slice(0, 3).map(o => `${cleanName(o.patientName)} · ${fmtDate(o.orderDate)}`).join('\n'));
  w.textContent = parts.join('\n\n');
}
// A physician typed in full is added to the list; a similar listed name is offered first so spelling variants do not multiply.
async function resolveDoctor(inputId, modalId) {
  const el = $(inputId); let name = cleanName(el.value); if (!name) return name;
  const al = data.settings.doctorAliases; if (Object.prototype.hasOwnProperty.call(al, name)) { name = al[name]; el.value = name; }
  const list = data.settings.physicians; if (list.includes(name)) return name;
  const sim = list.find(n => similarName(n, name));
  if (sim) {
    const ask = () => confirmBox('Similar physician already listed', `Listed: "${sim}"\nTyped: "${name}"\n\nUse the listed name?`, { okText: 'Use listed name', cancelText: 'Add as new' });
    if (modalId ? await over(modalId, ask) : await ask()) { el.value = sim; return sim; }
  }
  try { await withTimeout(data.mutateList('physicians', (l) => l.includes(name) ? l : [...l, name].sort((a, b) => a.localeCompare(b, 'ar'))), 6000); } catch (e) { /* the request is still saved; the name can be reviewed in Settings */ }
  return name;
}
// Used by the dispensing tab to raise a register request from its own form.
export const reg = { sampleHtml: sampleBlockHtml, bindSample: bindSampleBlock, resetSample, readSample, resolveDoctor, doctorChoices, wardOptions, recentPatients };
export function lastRegisterInfo(name) {
  const key = normName(name); const o = data.allOrders().filter(x => data.isCounted(x) && normName(x.patientName) === key).sort((a, b) => (toMs(b.createdAt) || 0) - (toMs(a.createdAt) || 0))[0];
  return o ? { doctor: orderDocName(o), ward: o.ward } : null;
}
export async function confirmDuplicate(patient, date) {
  const dups = findDuplicates(patient, date); if (!dups.length) return true;
  const lines = dups.slice(0, 3).map(o => `${fmtDate(o.orderDate)} · ${wardLabel(o.ward)}`).join('\n');
  return confirmBox('Possible duplicate request', `This patient already has ${dups.length} request(s) within ${data.settings.dupDays} day(s):\n${lines}\n\nSubmit anyway?`, { okText: 'Submit anyway' });
}
export const createRegisterRequest = (id, { patient, doctor, ward, date, sample }) =>
  data.createOrder({ patientName: patient, doctorName: doctor, ward, orderDate: date, ...sample, isDeleted: false, isArchived: false, isSmartForm: false, submitterId: deviceId, submitterUid: auth.currentUser.uid }, id);
function focusFirstError(root) {
  const el = [...root.querySelectorAll('.field-error')].find(x => x.textContent.trim()); if (!el) return;
  const id = el.dataset.errorFor; const inp = id && $(id); const target = inp && inp.type !== 'hidden' ? inp : el;
  target.scrollIntoView({ block: 'center', behavior: 'smooth' }); if (target === inp) inp.focus({ preventScroll: true });
}

let pendingWrite = null; const savedIds = new Set();
const formSig = () => JSON.stringify(['f_patient', 'f_doctor', 'f_ward', 'f_date', 'f_sample', 'f_reason', 'f_toolType', 'f_toolOther', 'f_svcTiming', 'f_svcTime', 'f_otherReason'].map(i => cleanName($(i).value)));
function clearEntry() {
  $('f_patient').value = ''; resetSample('f'); $('dupWarn').classList.add('d-none'); ['f_patient', 'f_doctor', 'f_ward', 'f_date', 'f_sample'].forEach(i => setFieldError(i, ''));
  saveLast(); pendingWrite = null; $('pendingNote').classList.add('d-none');
}
// Used when the user signs out: nothing typed stays on the screen, and the next user starts clean.
export function resetOnSignOut() {
  prefilled = false; pendingWrite = null; listSig = '';
  ['f_patient', 'f_doctor', 'e_patient', 'e_doctor', 'searchInput', 'e_id'].forEach(i => { if ($(i)) $(i).value = ''; });
  if ($('f_ward')) $('f_ward').selectedIndex = 0; resetSample('f'); $('dupWarn').classList.add('d-none'); $('pendingNote').classList.add('d-none'); $('f_date').value = localDateStr();
  ['f_patient', 'f_doctor', 'f_ward', 'f_date', 'f_sample'].forEach(i => setFieldError(i, ''));
}
function afterSaved(id) {
  if (savedIds.has(id)) return; savedIds.add(id); toast('Request submitted.');
  if (pendingWrite && pendingWrite.id === id && pendingWrite.sig === formSig()) { clearEntry(); $('f_patient').focus({ preventScroll: true }); } else $('pendingNote').classList.add('d-none');
}

async function submitOrder(e) {
  e.preventDefault();
  if (!auth.currentUser || !hasPerm('orders')) return alertBox('Not allowed', 'You do not have permission to submit requests.', false);
  let ok = true;
  ok = validateName($('f_patient'), { label: 'Patient name' }) && ok;
  ok = validateName($('f_doctor'), { label: 'Physician' }) && ok;
  if (!$('f_ward').value) { setFieldError('f_ward', 'Select the ward.'); ok = false; } else setFieldError('f_ward', '');
  const date = $('f_date').value;
  if (!date) { setFieldError('f_date', 'Select the request date.'); ok = false; } else if (date > localDateStr()) { setFieldError('f_date', 'The date cannot be in the future.'); ok = false; } else setFieldError('f_date', '');
  const s = readSample('f'); ok = s.ok && ok; if (!ok) return focusFirstError($('orderForm'));

  const patient = cleanName($('f_patient').value);
  const dups = findDuplicates(patient, date);
  if (dups.length) {
    const lines = dups.slice(0, 3).map(o => `${fmtDate(o.orderDate)} · ${wardLabel(o.ward)}`).join('\n');
    const go = await confirmBox('Possible duplicate request', `This patient already has ${dups.length} request(s) within ${data.settings.dupDays} day(s):\n${lines}\n\nSubmit anyway?`, { okText: 'Submit anyway' });
    if (!go) return;
  }
  const btn = $('orderSubmit'); setBusy(btn, true, 'Submitting');
  const doc = await resolveDoctor('f_doctor');
  const sig = formSig(); const id = (pendingWrite && pendingWrite.sig === sig) ? pendingWrite.id : data.autoId();
  try {
    // The same id is reused while the form is unchanged, so tapping Submit again can never create a second record.
    const write = (pendingWrite && pendingWrite.id === id) ? pendingWrite.p : data.createOrder({ patientName: patient, doctorName: doc, ward: $('f_ward').value, orderDate: date, ...s.data, isDeleted: false, isArchived: false, isSmartForm: false, submitterId: deviceId, submitterUid: auth.currentUser.uid }, id);
    pendingWrite = { id, sig, p: write };
    const res = await withProgress(() => withTimeout(write, 10000));
    if (res === 'timeout' && persistent) {
      write.catch(() => { if (pendingWrite && pendingWrite.id === id) pendingWrite = null; toast('The server rejected the request.', false); });
      toast('Saved on this device. It will sync when the connection returns.'); afterSaved(id); return;
    }
    if (res === 'timeout') {
      $('pendingNote').classList.remove('d-none');
      write.then(() => afterSaved(id)).catch(() => { if (pendingWrite && pendingWrite.id === id) pendingWrite = null; $('pendingNote').classList.add('d-none'); toast('The server rejected the request.', false); });
      return;
    }
    afterSaved(id);
  } catch (err) {
    pendingWrite = null;
    await alertBox('Request not saved', navigator.onLine ? 'The server rejected the request. Check the entries or your permissions and try again.' : 'You are offline. Reconnect and try again.', false);
  } finally { setBusy(btn, false); }
}

function repeatOrder(id) {
  const o = data.allOrders().find(x => x.id === id); if (!o || !hasPerm('orders')) return;
  $('f_patient').value = cleanName(o.patientName); $('f_doctor').value = cleanName(o.doctorName); setWard($('f_ward'), o.ward); $('f_date').value = localDateStr();
  resetSample('f'); ['f_patient', 'f_doctor', 'f_ward', 'f_date', 'f_sample'].forEach(i => setFieldError(i, '')); pendingWrite = null; $('pendingNote').classList.add('d-none');
  updateDupWarn(); window.scrollTo({ top: 0, behavior: 'smooth' }); toast('Details copied. Choose the culture sample status.');
}

// ---------- list ----------
const todayLabel = "Today's requests";
const seenNotes = () => { try { return JSON.parse(localStorage.getItem('merotrak_notes_seen') || '{}'); } catch (e) { return {}; } };
const markSeen = (id, ms) => { const m = seenNotes(); m[id] = Math.max(m[id] || 0, ms || Date.now()); const keys = Object.keys(m); if (keys.length > 400) delete m[keys[0]]; try { localStorage.setItem('merotrak_notes_seen', JSON.stringify(m)); } catch (e) {} };
const noteState = (o) => { const t = toMs(o.lastNoteAt); if (!t) return ''; return t > (seenNotes()[o.id] || 0) ? 'new' : 'old'; };

const orderDocName = (o) => { const n = cleanName(o.doctorName); const al = data.settings.doctorAliases; return Object.prototype.hasOwnProperty.call(al, n) ? al[n] : n; };
function filteredList() {
  const q = normName($('searchInput').value); const wards = msWard.getSelected(); const sts = msStatus.getSelected(); const docs = msDoctor.getSelected(); const tms = msTiming.getSelected();
  const from = $('fromDate').value, to = $('toDate').value; const arch = $('showArchived').checked; const floor = addDays(localDateStr(), -SEARCH_DAYS);
  const list = data.allOrders().filter(o => {
    if (!(arch ? data.isCounted(o) : data.isListed(o))) return false;
    if (q && !(normName(o.patientName).includes(q) || normName(orderDocName(o)).includes(q))) return false;
    if (wards.size && !wards.has(o.ward)) return false; if (sts.size && !sts.has(statusKey(o))) return false;
    if (docs.size && !docs.has(orderDocName(o))) return false; if (tms.size && !tms.has(o.sampleTiming || '')) return false;
    const d = String(o.orderDate || '');
    if (from || to) return (!from || d >= from) && (!to || d <= to);
    return !floor || d >= floor;
  }).sort((a, b) => String(b.orderDate || '').localeCompare(String(a.orderDate || '')) || (toMs(b.createdAt) || 0) - (toMs(a.createdAt) || 0));
  return { list, searching: !!(from || to || q || wards.size || sts.size || docs.size || tms.size || arch) };
}

function cardHtml(o) {
  const sk = statusKey(o); const meta = STATUS_META[sk]; const uid = auth.currentUser && auth.currentUser.uid;
  const age = (Date.now() - (toMs(o.createdAt) || Date.now())) / 3600000;
  const mine = !!o.submitterUid && o.submitterUid === uid; const canEdit = mine && (sk === 'pending' || sk === 'not_sent') && age < 24;
  const tag = o.sampleTiming === 'before' ? '<span class="tag before">Before antibiotics</span>' : o.sampleTiming === 'after' ? '<span class="tag after">After antibiotics</span>' : o.sampleTiming === 'unknown' ? '<span class="tag unknown">Timing unknown</span>' : '';
  let reason = '';
  if (sk === 'not_sent') {
    const key = o.status === 'doctor_refused' || !o.notSentReason ? 'doctor_refused' : o.notSentReason;
    let det = o.notSentDetails || ''; if (key === 'no_service') { const p = parseServiceDetails(det); det = p.timing ? `${p.timing.label}${p.time ? ' at ' + p.time : ''}` : det; }
    reason = `<div class="order-note reason"><i class="bi bi-info-circle-fill"></i><span>${esc(REASONS[key] || REASONS.other)}${det ? ` (${esc(det)})` : ''}</span></div>`;
  }
  const hasRes = o.status === 'confirmed' && CULTURE_RESULTS[o.cultureResult];
  const resRow = hasRes ? `<div class="order-note"><i class="bi bi-bug"></i><span>Culture: <strong>${esc(resultLabel(o.cultureResult, o.organisms || []))}</strong></span></div>` : '';
  let audit = '';
  if (o.labBy) { const t = o.labAt && o.labAt.toDate ? fmtDateTime(o.labAt.toDate()) : ''; audit = `<div class="order-note"><i class="bi bi-person-check"></i><span>Updated by <bdi>${esc(o.labBy)}</bdi>${t ? ` · <bdi>${t}</bdi>` : ''}</span></div>`; }
  let lab = '';
  if (o.labReason || o.labNote) lab = `<div class="order-note reason"><i class="bi bi-flag-fill"></i><span>${o.labReason ? esc(labReasonLabel(o.labReason)) : 'Laboratory note'}${o.labNote ? ` · <bdi dir="auto">${esc(o.labNote)}</bdi>` : ''}</span></div>`;
  const ns = noteState(o); const noteTag = ns === 'new' ? '<span class="tag note-new">New note</span>' : ns === 'old' ? '<span class="tag">Notes</span>' : '';
  const labBtn = (sk !== 'not_sent' && hasPerm('lab')) ? `<button class="mini-btn" data-act="lab" data-id="${esc(o.id)}" aria-label="Update laboratory status"><i class="bi bi-pencil-square"></i></button>` : '';
  const repeatBtn = hasPerm('orders') ? `<button class="mini-btn" data-act="repeat" data-id="${esc(o.id)}" aria-label="Start a new request from this one"><i class="bi bi-arrow-repeat"></i></button>` : '';
  const detailBtn = `<button class="mini-btn" data-act="detail" data-id="${esc(o.id)}" aria-label="History and notes"><i class="bi bi-chat-left-text"></i></button>`;
  const adminDel = isAdmin() && !canEdit ? `<button class="mini-btn danger" data-act="del" data-id="${esc(o.id)}" aria-label="Delete request"><i class="bi bi-trash3"></i></button>` : '';
  const actions = !canEdit ? adminDel : `<button class="mini-btn" data-act="edit" data-id="${esc(o.id)}" aria-label="Edit request"><i class="bi bi-pencil"></i></button><button class="mini-btn danger" data-act="del" data-id="${esc(o.id)}" aria-label="Delete request"><i class="bi bi-trash3"></i></button>`;
  return `<article class="order-card" style="border-left-color:${meta.color}">
    <div class="order-top"><h3 class="order-name rtl-txt" dir="auto">${esc(o.patientName || 'No name')}</h3><div class="order-actions">${actions}</div></div>
    <div class="order-meta"><div><i class="bi bi-person-badge"></i><span class="txt rtl-txt" dir="auto">${esc(o.doctorName ? drName(o.doctorName) : 'Unspecified')}</span></div><div><i class="bi bi-hospital"></i><span class="txt">${esc(wardLabel(o.ward))}</span></div><div><i class="bi bi-calendar3"></i><span class="txt">${esc(fmtDate(o.orderDate))}</span></div><div>${tag}</div></div>
    <div class="order-foot"><span class="d-flex align-items-center gap-2 flex-wrap"><span class="status-badge ${meta.tone}"><i class="bi ${meta.icon}"></i>${meta.label}</span>${noteTag}</span><span class="d-flex align-items-center gap-2">${mine ? '<span class="tag">Your request</span>' : ''}${detailBtn}${repeatBtn}${labBtn}</span></div>${resRow}${audit}${lab}${reason}</article>`;
}

export const SEARCH_DAYS = 90;
// Opening the Search tab loads the last SEARCH_DAYS days (older ones are fetched once and cached).
export async function loadSearchRange() {
  if (!hasPerm('orders') || !auth.currentUser) return;
  try { await withProgress(() => data.ensureRange(addDays(localDateStr(), -SEARCH_DAYS), '')); } catch (e) { toast('Could not load older requests.', false); }
}
const dayLabel = (d) => { const t = localDateStr(); if (d === t) return 'Today · ' + fmtDate(d); const y = new Date(Date.parse(t + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10); return d === y ? 'Yesterday · ' + fmtDate(d) : fmtDate(d); };
export function renderList() {
  renderRecent();
  const host = $('ordersList');
  if (!data.state.ordersReady) { host.innerHTML = skeletons(3); return; }
  const { list, searching } = filteredList();
  $('listTitle').textContent = searching ? 'Matching requests' : 'All requests'; $('listCount').textContent = list.length;
  let last = null;
  host.innerHTML = list.length ? list.slice(0, shown).map(o => { const d = String(o.orderDate || ''); const head = d !== last ? `<div class="day-head">${d ? esc(dayLabel(d)) : 'No date'}</div>` : ''; last = d; return head + cardHtml(o); }).join('') : emptyState('bi-inbox', searching ? 'No requests match these filters.' : `No requests in the last ${SEARCH_DAYS} days.`);
  $('loadMore').classList.toggle('d-none', list.length <= shown);
  const nf = [msWard, msStatus, msDoctor, msTiming].filter(m => m.getSelected().size).length + ($('fromDate').value || $('toDate').value ? 1 : 0) + ($('showArchived').checked ? 1 : 0);
  $('filterCount').textContent = nf; $('filterCount').classList.toggle('d-none', !nf);
  const from = $('fromDate').value; $('rangeHint').textContent = from || $('toDate').value ? 'Showing the selected date range.' : `Showing the last ${SEARCH_DAYS} days. Choose a start date to see earlier requests.`;
}
// Register tab: the last few requests this person submitted, so a saved entry can be confirmed at a glance.
function renderRecent() {
  const host = $('recentList'); if (!host) return; if (!data.state.ordersReady) { host.innerHTML = skeletons(2); return; }
  const uid = auth.currentUser && auth.currentUser.uid;
  const mine = data.allOrders().filter(o => data.isListed(o) && o.submitterUid === uid).sort((a, b) => (toMs(b.createdAt) || 0) - (toMs(a.createdAt) || 0)).slice(0, 5);
  host.innerHTML = mine.length ? mine.map(cardHtml).join('') : emptyState('bi-inbox', 'Requests you submit appear here.');
}

// ---------- laboratory ----------
const LAB_BUTTONS = ['confirmed', 'rejected', 'failed_draw', 'failed_culture'];
let alertPrimed = false; const knownPending = new Set();
function detectNew(pending) {
  const uid = auth.currentUser && auth.currentUser.uid; let fresh = 0;
  pending.forEach(o => { if (knownPending.has(o.id)) return; knownPending.add(o.id); const t = toMs(o.createdAt); if (alertPrimed && t && Date.now() - t < 10 * 60000 && o.submitterUid !== uid) fresh++; });
  if (data.state.ordersReady) alertPrimed = true;
  if (fresh) { notifyNew(); toast(fresh === 1 ? 'New request waiting for the laboratory.' : `${fresh} new requests waiting for the laboratory.`); }
}
export function resetLabState() { if ($('labSearch')) $('labSearch').value = ''; labMode = 'waiting'; labMonth = ''; if ($('labMonth')) fillLabMonths(); knownPending.clear(); alertPrimed = false; setTitleCount(0); }
const ageLevel = (hours) => hours >= data.settings.labCritH ? 'crit' : hours >= data.settings.labWarnH ? 'warn' : '';

const RECEIVED_DAYS = 60;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = (m) => `${MONTH_NAMES[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
// Month list for the laboratory filter: the current month and the previous eleven.
function fillLabMonths() {
  const d = new Date(); const opts = [`<option value="">${labMode === 'received' ? 'Last ' + RECEIVED_DAYS + ' days' : 'All waiting'}</option>`];
  for (let i = 0; i < 12; i++) { const x = new Date(d.getFullYear(), d.getMonth() - i, 1); const m = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`; opts.push(`<option value="${m}">${monthLabel(m)}</option>`); }
  $('labMonth').innerHTML = opts.join(''); $('labMonth').value = labMonth;
}
async function loadLabMonth() {
  if (!labMonth || !hasPerm('lab') || !auth.currentUser) return;
  try { await withProgress(() => data.ensureRange(labMonth + '-01', labMonth + '-31')); } catch (e) { toast('Could not load this month.', false); }
}
const timingTag = (o) => o.sampleTiming === 'before' ? '<span class="tag before">Before antibiotics</span>' : o.sampleTiming === 'after' ? '<span class="tag after">After antibiotics</span>' : o.sampleTiming === 'unknown' ? '<span class="tag unknown">Timing unknown</span>' : '';
export async function loadReceivedRange() {
  if (!hasPerm('lab') || !auth.currentUser) return;
  try { await withProgress(() => data.ensureRange(addDays(localDateStr(), -RECEIVED_DAYS), '')); } catch (e) { toast('Could not load older samples.', false); }
}
const adminDelBtn = (o) => isAdmin() ? `<button class="mini-btn danger" data-act="del" data-id="${esc(o.id)}" aria-label="Delete request"><i class="bi bi-trash3"></i></button>` : '';
function receivedCard(o) {
  const has = CULTURE_RESULTS[o.cultureResult]; const ns = noteState(o);
  const by = has && o.resultBy ? `<div class="order-note"><i class="bi bi-person-check"></i><span>Result by <bdi>${esc(o.resultBy)}</bdi>${o.resultAt && o.resultAt.toDate ? ` · <bdi>${fmtDateTime(o.resultAt.toDate())}</bdi>` : ''}</span></div>` : '';
  return `<article class="order-card" style="border-left-color:${has ? CULTURE_RESULTS[o.cultureResult].color : '#ca8a04'}"><div class="order-top"><h3 class="order-name rtl-txt" dir="auto">${esc(o.patientName)}</h3><span class="tag">${esc(wardLabel(o.ward))}</span></div>
    <div class="order-meta"><div><i class="bi bi-calendar3"></i><span class="txt">${esc(fmtDate(o.orderDate))}</span></div><div><i class="bi bi-person-badge"></i><span class="txt rtl-txt" dir="auto">${esc(drName(o.doctorName))}</span></div><div class="age-row">${timingTag(o)} ${has ? `<span class="tag res res-${o.cultureResult}">${esc(resultLabel(o.cultureResult, o.organisms || []))}</span>` : '<span class="tag after">Result not recorded</span>'}</div></div>
    <div class="lab-actions"><button class="btn btn-primary" data-act="result" data-id="${esc(o.id)}"><i class="bi bi-clipboard2-pulse me-2"></i>${has ? 'Edit result' : 'Add result'}</button></div>${by}
    <div class="d-flex justify-content-end gap-2 mt-2">${adminDelBtn(o)}<button class="mini-btn" data-act="detail" data-id="${esc(o.id)}" aria-label="History and notes"><i class="bi bi-chat-left-text"></i>${ns === 'new' ? '<span class="dot-new"></span>' : ''}</button></div></article>`;
}
export function renderLab() {
  const host = $('labList'); if (!hasPerm('lab')) return;
  if (!data.state.ordersReady) { host.innerHTML = skeletons(3); return; }
  const listed = data.allOrders().filter(o => data.isListed(o));
  const all = listed.filter(o => statusKey(o) === 'pending');
  const floor = addDays(localDateStr(), -RECEIVED_DAYS);
  const inMonth = (o) => String(o.orderDate || '').startsWith(labMonth);
  const recv = listed.filter(o => statusKey(o) === 'confirmed' && String(o.orderDate || '') >= floor);
  const recvShown = labMonth ? listed.filter(o => statusKey(o) === 'confirmed' && inMonth(o)) : recv;
  const noRes = recv.filter(o => !CULTURE_RESULTS[o.cultureResult]);
  detectNew(all);
  const wards = msLabWard.getSelected(); const lq = normName($('labSearch').value); const byName = (o) => !lq || normName(o.patientName).includes(lq);
  $('labCount').textContent = all.length; const badge = $('labBadge'); badge.textContent = all.length; badge.classList.toggle('d-none', !all.length); setTitleCount(all.length);
  $('labTabWaiting').textContent = all.length; $('labTabReceived').textContent = noRes.length;
  const rcv = labMode === 'received';
  $('labModeSeg').querySelectorAll('button').forEach(x => x.classList.toggle('active', x.dataset.mode === labMode));
  ['labSortField'].forEach(id => $(id).classList.toggle('d-none', rcv)); $('labShare').classList.toggle('d-none', rcv);
  $('labHintWaiting').classList.toggle('d-none', rcv); $('labHintReceived').classList.toggle('d-none', !rcv);
  if (rcv) {
    const list = recvShown.filter(o => (!wards.size || wards.has(o.ward)) && byName(o)).sort((a, b) => {
      const ha = CULTURE_RESULTS[a.cultureResult] ? 1 : 0, hb = CULTURE_RESULTS[b.cultureResult] ? 1 : 0;
      return ha - hb || (ha ? (toMs(b.createdAt) || 0) - (toMs(a.createdAt) || 0) : (toMs(a.createdAt) || 0) - (toMs(b.createdAt) || 0));
    });
    host.innerHTML = list.length ? list.map(receivedCard).join('') : emptyState('bi-clipboard2-check', labMonth ? 'No received samples in ' + monthLabel(labMonth) + '.' : recvShown.length ? 'No received samples in the selected wards.' : 'No received samples in the last ' + RECEIVED_DAYS + ' days.');
    return;
  }
  const pending = all.filter(o => (!wards.size || wards.has(o.ward)) && byName(o) && (!labMonth || inMonth(o))).sort(labSort === 'ward'
    ? (a, b) => wardLabel(a.ward).localeCompare(wardLabel(b.ward)) || (toMs(a.createdAt) || 0) - (toMs(b.createdAt) || 0)
    : (a, b) => (toMs(a.createdAt) || 0) - (toMs(b.createdAt) || 0));
  host.innerHTML = pending.length ? pending.map(o => {
    const hrs = o.createdAt ? (Date.now() - toMs(o.createdAt)) / 3600000 : null; const lvl = hrs == null ? '' : ageLevel(hrs);
    const border = lvl === 'crit' ? '#b91c1c' : lvl === 'warn' ? '#ea580c' : STATUS_META.pending.color;
    const ns = noteState(o);
    return `<article class="order-card" style="border-left-color:${border}"><div class="order-top"><h3 class="order-name rtl-txt" dir="auto">${esc(o.patientName)}</h3><span class="tag">${esc(wardLabel(o.ward))}</span></div>
      <div class="order-meta"><div><i class="bi bi-calendar3"></i><span class="txt">${esc(fmtDate(o.orderDate))}</span></div><div><i class="bi bi-person-badge"></i><span class="txt rtl-txt" dir="auto">${esc(drName(o.doctorName))}</span></div>${hrs != null ? `<div class="age-row age-${lvl || 'ok'}"><i class="bi bi-hourglass-split"></i><span class="txt">Waiting ${fmtHours(hrs)}</span>${lvl === 'crit' ? ' <span class="tag overdue">Overdue</span>' : lvl === 'warn' ? ' <span class="tag late">Waiting long</span>' : ''}</div>` : ''}</div>
      <div class="lab-actions">${LAB_BUTTONS.map(st => `<button class="btn btn-status" style="background:${STATUS_META[st].color}" data-act="status" data-id="${esc(o.id)}" data-status="${st}"><i class="bi ${STATUS_META[st].icon} me-2"></i>${STATUS_META[st].short}</button>`).join('')}</div>
      <div class="d-flex justify-content-end gap-2 mt-2">${adminDelBtn(o)}<button class="mini-btn" data-act="detail" data-id="${esc(o.id)}" aria-label="History and notes"><i class="bi bi-chat-left-text"></i>${ns === 'new' ? '<span class="dot-new"></span>' : ''}</button></div></article>`;
  }).join('') : emptyState('bi-check2-circle', labMonth ? 'No waiting samples in ' + monthLabel(labMonth) + '.' : wards.size && all.length ? 'No waiting samples in the selected wards.' : 'No samples are waiting for the laboratory.');
}

// Plain-text digest for chat apps: counts per ward only, never patient names.
function labSummary() {
  const all = data.allOrders().filter(o => data.isListed(o) && statusKey(o) === 'pending'); const now = Date.now();
  const byWard = new Map(); let overdue = 0;
  all.forEach(o => { const h = o.createdAt ? (now - toMs(o.createdAt)) / 3600000 : 0; if (h >= data.settings.labCritH) overdue++; const w = wardLabel(o.ward); const e = byWard.get(w) || { n: 0, max: 0 }; e.n++; e.max = Math.max(e.max, h); byWard.set(w, e); });
  const lines = [...byWard.entries()].sort((a, b) => b[1].max - a[1].max).map(([w, e]) => `- ${w}: ${e.n} (oldest ${fmtHours(e.max)})`);
  return `MeroTrak - samples awaiting the laboratory\n${fmtDateTime(new Date())}\nWaiting: ${all.length}${overdue ? ` (${overdue} overdue)` : ''}\n${lines.join('\n') || 'Nothing is waiting.'}`;
}
const shareSummary = () => shareText(labSummary());

function askReason(status, o) {
  return new Promise(async (resolve) => {
    const opts = Object.entries(LAB_REASONS[status]); let chosen = null;
    $('reasonTitle').textContent = STATUS_META[status].label; $('reasonPatient').textContent = (o && o.patientName) || ''; $('reasonNote').value = ''; $('reasonError').textContent = '';
    $('reasonChips').innerHTML = opts.map(([k, l]) => `<button type="button" role="radio" aria-checked="false" data-k="${k}">${esc(l)}</button>`).join('');
    $('reasonChips').onclick = (e) => { const b = e.target.closest('button[data-k]'); if (!b) return; chosen = b.dataset.k; $('reasonError').textContent = ''; $('reasonChips').querySelectorAll('button').forEach(x => { x.classList.toggle('active', x === b); x.setAttribute('aria-checked', String(x === b)); }); };
    const done = async (v) => { $('reasonOk').onclick = $('reasonCancel').onclick = null; await hideModal('reasonModal'); resolve(v); };
    $('reasonOk').onclick = () => { if (!chosen) { $('reasonError').textContent = 'Select a reason.'; return; } done({ reason: chosen, note: $('reasonNote').value.trim().slice(0, LAB_NOTE_MAX) }); };
    $('reasonCancel').onclick = () => done(null);
    await showModal('reasonModal');
  });
}

function askResult(o) {
  return new Promise(async (resolve) => {
    let res = CULTURE_RESULTS[o.cultureResult] ? o.cultureResult : null; const sel = new Set(Array.isArray(o.organisms) ? o.organisms : []);
    const list = [...new Set([...data.settings.organisms, ...sel])];
    $('resPatient').textContent = o.patientName || ''; $('resError').textContent = ''; $('resOther').value = '';
    const paint = () => {
      $('resChips').innerHTML = Object.entries(CULTURE_RESULTS).map(([k, v]) => `<button type="button" role="radio" aria-checked="${k === res}" class="${k === res ? 'active' : ''}" data-k="${k}">${esc(v.label)}</button>`).join('');
      $('resOrgBox').classList.toggle('d-none', res !== 'growth');
      $('orgChips').innerHTML = list.map((n, i) => `<button type="button" aria-pressed="${sel.has(n)}" class="${sel.has(n) ? 'active' : ''}" data-i="${i}">${esc(n)}</button>`).join('');
    };
    $('resChips').onclick = (e) => { const b = e.target.closest('button[data-k]'); if (!b) return; res = b.dataset.k; $('resError').textContent = ''; paint(); };
    $('orgChips').onclick = (e) => { const b = e.target.closest('button[data-i]'); if (!b) return; const n = list[+b.dataset.i]; if (sel.has(n)) sel.delete(n); else if (sel.size >= MAX_ORGANISMS) { $('resError').textContent = `Select up to ${MAX_ORGANISMS} organisms.`; return; } else sel.add(n); $('resError').textContent = ''; paint(); };
    const done = async (v) => { $('resSave').onclick = $('resCancel').onclick = null; await hideModal('resultModal'); resolve(v); };
    $('resSave').onclick = () => {
      if (!res) { $('resError').textContent = 'Select a result.'; return; }
      let orgs = res === 'growth' ? [...sel] : [];
      if (res === 'growth') {
        const other = $('resOther').value.trim();
        if (other) { if (!ORGANISM_RE.test(other)) { $('resError').textContent = 'Use English letters, numbers, spaces and . - / ( ) only.'; return; } if (!orgs.some(x => x.toLowerCase() === other.toLowerCase())) orgs.push(other); }
        if (!orgs.length) { $('resError').textContent = 'Select at least one organism.'; return; }
        if (orgs.length > MAX_ORGANISMS) { $('resError').textContent = `Select up to ${MAX_ORGANISMS} organisms.`; return; }
      }
      done({ result: res, organisms: orgs });
    };
    $('resCancel').onclick = () => done(null);
    paint(); await showModal('resultModal');
  });
}
async function setCultureResult(id) {
  const o = data.allOrders().find(x => x.id === id); if (!o || o.status !== 'confirmed') return false;
  const r = await askResult(o); if (!r) return false;
  const by = session.name || session.email || '';
  const patch = { cultureResult: r.result, organisms: r.organisms.length ? r.organisms : F.deleteField(), resultBy: by, resultAt: F.serverTimestamp(), updatedAt: F.serverTimestamp() };
  const event = { status: 'culture_result', by, byUid: auth.currentUser.uid, reason: r.result, ...(r.organisms.length ? { note: r.organisms.join(', ') } : {}) };
  try {
    const res = await withProgress(() => withTimeout(data.labUpdate(id, patch, event), 10000));
    if (res === 'timeout' && !persistent) { toast('Not confirmed yet. It will apply when the connection returns.', false); return false; }
    data.patchLocal(id, { cultureResult: r.result, organisms: r.organisms, resultBy: by }); toast(res === 'timeout' ? 'Saved on this device. It will sync when the connection returns.' : 'Result saved.');
    if (res !== 'timeout') for (const n of r.organisms) { if (!data.settings.organisms.some(x => x.toLowerCase() === n.toLowerCase())) { try { await data.addOrganism(n); } catch (e) { /* the result is saved; the list entry is optional */ } } }
    return true;
  } catch (e) { await alertBox('Update failed', navigator.onLine ? 'The server rejected the update. You may not have permission.' : 'You are offline. Reconnect and try again.', false); return false; }
}

async function setLabStatus(id, status) {
  const o = data.allOrders().find(x => x.id === id); let reason = null, note = null;
  if (LAB_REASONS[status]) { const r = await askReason(status, o); if (!r) return false; reason = r.reason; note = r.note || null; }
  else if (!(await confirmBox('Confirm status update', `Record "${STATUS_META[status].label}" for ${o ? (o.patientName || 'this patient') : 'this patient'}?`))) return false;
  const by = session.name || session.email || '';
  const patch = { status, updatedAt: F.serverTimestamp(), labBy: by, labAt: F.serverTimestamp(), labReason: reason || F.deleteField(), labNote: note || F.deleteField() };
  const event = { status, by, byUid: auth.currentUser.uid, ...(reason ? { reason } : {}), ...(note ? { note } : {}) };
  try {
    const res = await withProgress(() => withTimeout(data.labUpdate(id, patch, event), 10000));
    if (res === 'timeout' && !persistent) { toast('Not confirmed yet. It will apply when the connection returns.', false); return false; }
    data.patchLocal(id, { status, labBy: by, labReason: reason || null, labNote: note || null }); toast(res === 'timeout' ? 'Saved on this device. It will sync when the connection returns.' : 'Status updated.'); return true;
  } catch (e) { await alertBox('Update failed', navigator.onLine ? 'The server rejected the update. You may not have permission.' : 'You are offline. Reconnect and try again.', false); return false; }
}

// ---------- history and notes ----------
let detailId = null;
async function loadDetail(id) {
  const o = data.allOrders().find(x => x.id === id); if (!o) return;
  try {
    const [events, notes] = await withProgress(() => Promise.all([data.listEvents(id), data.listNotes(id)]));
    if (detailId !== id) return;
    const at = (t) => { const ms = toMs(t); return ms ? fmtDateTime(new Date(ms)) : ''; };
    const rows = [`<li><i class="bi bi-plus-circle"></i><div><strong>Request submitted</strong><small>${esc(at(o.createdAt))}</small></div></li>`];
    events.forEach(e => e.status === 'culture_result' ? rows.push(`<li><i class="bi bi-bug"></i><div><strong>Culture result</strong><small><bdi>${esc(e.by || '')}</bdi> · ${esc(at(e.at))}</small><span>${esc(resultLabel(e.reason, e.note ? e.note.split(', ') : []))}</span></div></li>`) : rows.push(`<li><i class="bi ${(STATUS_META[e.status] || STATUS_META.pending).icon}"></i><div><strong>${esc((STATUS_META[e.status] || { label: e.status }).label)}</strong><small><bdi>${esc(e.by || '')}</bdi> · ${esc(at(e.at))}</small>${e.reason ? `<span>${esc(labReasonLabel(e.reason))}</span>` : ''}${e.note ? `<span dir="auto">${esc(e.note)}</span>` : ''}</div></li>`));
    if (!events.length && o.labBy) rows.push(`<li><i class="bi bi-person-check"></i><div><strong>${esc(STATUS_META[statusKey(o)].label)}</strong><small><bdi>${esc(o.labBy)}</bdi> · ${esc(at(o.labAt))}</small></div></li>`);
    $('detailTimeline').innerHTML = `<ul class="timeline">${rows.join('')}</ul>`;
    $('detailNotes').innerHTML = notes.length ? notes.map(n => `<div class="note-item"><div class="note-head"><strong><bdi>${esc(n.byName || '')}</bdi></strong><small>${esc(at(n.at))}</small></div><p dir="auto">${esc(n.text)}</p></div>`).join('') : '<div class="combo-empty">No notes yet.</div>';
    markSeen(id, Math.max(0, ...notes.map(n => toMs(n.at) || 0), toMs(o.lastNoteAt) || 0)); renderList(); renderLab();
  } catch (e) { $('detailTimeline').innerHTML = `<div class="combo-empty">${navigator.onLine ? 'History could not be loaded.' : 'You are offline.'}</div>`; }
}
function openDetail(id) {
  const o = data.allOrders().find(x => x.id === id); if (!o) return; detailId = id;
  $('detailTitle').textContent = o.patientName || 'Request'; $('detailMeta').textContent = `${wardLabel(o.ward)} · ${fmtDate(o.orderDate)}`;
  $('detailTimeline').innerHTML = skeletons(1); $('detailNotes').innerHTML = ''; $('detailNoteText').value = ''; $('detailNoteErr').textContent = '';
  const can = hasPerm('lab') || (hasPerm('orders') && o.submitterUid === (auth.currentUser && auth.currentUser.uid));
  $('detailNoteForm').classList.toggle('d-none', !can); modal('detailModal').show(); loadDetail(id);
}
async function sendNote() {
  const t = $('detailNoteText').value.trim(); if (!t) { $('detailNoteErr').textContent = 'Write a note first.'; return; } if (t.length > NOTE_MAX) { $('detailNoteErr').textContent = `Notes are limited to ${NOTE_MAX} characters.`; return; }
  $('detailNoteErr').textContent = ''; const btn = $('detailNoteSend'); setBusy(btn, true, 'Sending');
  try {
    const res = await withProgress(() => withTimeout(data.addNote(detailId, t, auth.currentUser.uid, session.name || session.email || ''), 10000));
    if (res === 'timeout' && persistent) { $('detailNoteText').value = ''; toast('Saved on this device. It will sync when the connection returns.'); } else if (res === 'timeout') toast('Not confirmed yet. It will be sent when the connection returns.', false); else { $('detailNoteText').value = ''; await loadDetail(detailId); }
  } catch (e) { toast('The note could not be sent.', false); } finally { setBusy(btn, false); }
}

// ---------- edit / delete ----------
function openEdit(id) {
  const o = data.allOrders().find(x => x.id === id); if (!o) return;
  $('e_id').value = id; $('e_patient').value = o.patientName || ''; $('e_doctor').value = o.doctorName || '';
  $('e_ward').innerHTML = wardOptions(o.ward || ''); $('e_date').value = o.orderDate || localDateStr();
  ['e_patient', 'e_doctor'].forEach(i => setFieldError(i, '')); fillSample('e', o); modal('editModal').show();
}
async function saveEdit(e) {
  e.preventDefault(); const id = $('e_id').value; const o = data.allOrders().find(x => x.id === id); if (!o) return;
  let ok = true;
  // Legacy records keep their stored names unless the user actually changes them.
  const changedP = cleanName($('e_patient').value) !== cleanName(o.patientName), changedD = cleanName($('e_doctor').value) !== cleanName(o.doctorName);
  if (changedP || !cleanName(o.patientName)) ok = validateName($('e_patient'), { label: 'Patient name' }) && ok; else setFieldError('e_patient', '');
  if (changedD || !cleanName(o.doctorName)) ok = validateName($('e_doctor'), { label: 'Physician' }) && ok; else setFieldError('e_doctor', '');
  if (!$('e_ward').value || !$('e_date').value) { ok = false; await alertBox('Check the form', 'Ward and date are required.', false); }
  const s = readSample('e'); ok = s.ok && ok; if (!ok) return;
  const btn = $('editSave'); setBusy(btn, true, 'Saving');
  try {
    const edoc = (changedD || !cleanName(o.doctorName)) ? await resolveDoctor('e_doctor', 'editModal') : cleanName($('e_doctor').value);
    await withProgress(() => data.updateOrder(id, { patientName: cleanName($('e_patient').value), doctorName: edoc, ward: $('e_ward').value, orderDate: $('e_date').value, ...s.data }));
    data.patchLocal(id, {}); await hideModal('editModal'); toast('Request updated.');
  } catch (err) { await alertBox('Not saved', 'The server rejected the change. The 24-hour edit window may have ended.', false); } finally { setBusy(btn, false); }
}
async function deleteOrder(id) {
  const adm = isAdmin(); const o = data.allOrders().find(x => x.id === id);
  const ok = await confirmBox('Delete request', adm ? `This removes the request${o && o.patientName ? ' of ' + o.patientName : ''} from every list and from the statistics. Continue?` : 'This hides the request from the register. Continue?', { danger: true, okText: 'Delete' }); if (!ok) return;
  const patch = adm ? { isDeleted: true, deletedBy: session.name || session.email || '', deletedAt: F.serverTimestamp() } : { isDeleted: true };
  try { await withProgress(() => data.updateOrder(id, patch)); data.patchLocal(id, { isDeleted: true }); toast('Request deleted.'); }
  catch (e) { await alertBox('Not deleted', 'The edit window has ended or you do not have permission.', false); }
}

// ---------- init ----------
export function initOrders() {
  latinKeys($('resOther'));
  $('orderSampleBlock').innerHTML = sampleBlockHtml('f'); $('editSampleBlock').innerHTML = sampleBlockHtml('e'); bindSampleBlock('f'); bindSampleBlock('e');
  ['f_patient', 'f_doctor', 'e_patient', 'e_doctor'].forEach(id => wireNameField($(id)));
  createCombo($('f_patient'), $('patientComboList'), { getItems: recentPatients, minChars: 1, limit: 6, onPick: () => { if (!cleanName($('f_doctor').value)) $('f_doctor').focus(); } });
  createCombo($('f_doctor'), $('doctorComboList'), { getItems: doctorChoices, emptyText: 'New name. It will be added to the list when you submit.' });
  createCombo($('e_doctor'), $('editDoctorComboList'), { getItems: () => data.settings.physicians, emptyText: 'New name. It will be added to the list when you save.' });
  msWard = createMultiSelect($('msOrderWard'), { noun: 'wards', onChange: () => { shown = PAGE; renderList(); } });
  msStatus = createMultiSelect($('msOrderStatus'), { noun: 'statuses', searchable: false, onChange: () => { shown = PAGE; renderList(); } });
  msDoctor = createMultiSelect($('msOrderDoctor'), { noun: 'physicians', onChange: () => { shown = PAGE; renderList(); } });
  msTiming = createMultiSelect($('msOrderTiming'), { noun: 'samples', searchable: false, onChange: () => { shown = PAGE; renderList(); } });
  msTiming.setItems([{ value: 'before', label: 'Before antibiotics' }, { value: 'after', label: 'After antibiotics' }, { value: 'unknown', label: 'Timing unknown' }]);
  $('filterToggle').onclick = () => { const b = $('filterBody'); const open = b.classList.toggle('d-none') === false; $('filterToggle').setAttribute('aria-expanded', String(open)); };
  $('showArchived').addEventListener('change', () => { shown = PAGE; renderList(); });
  msLabWard = createMultiSelect($('msLabWard'), { noun: 'wards', onChange: renderLab });
  msStatus.setItems(STATUSES.map(s => ({ value: s, label: STATUS_META[s].label })));
  $('f_date').value = localDateStr(); $('f_date').max = localDateStr(); $('e_date').max = localDateStr();
  $('orderForm').addEventListener('submit', submitOrder); $('editForm').addEventListener('submit', saveEdit); $('editCancel').onclick = async () => { if (await confirmBox('Discard changes', 'Close without saving your changes?', { okText: 'Discard' })) hideModal('editModal'); };
  // Keyboard flow: Enter moves to the next empty field instead of submitting half-filled forms.
  $('f_patient').addEventListener('keydown', (e) => { if (e.key !== 'Enter') return; e.preventDefault(); if (!cleanName($('f_doctor').value)) $('f_doctor').focus(); else if (!$('f_ward').value) $('f_ward').focus(); else $('orderSubmit').focus(); });
  $('f_doctor').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.defaultPrevented) { e.preventDefault(); if (!$('f_ward').value) $('f_ward').focus(); } });
  // Check on leaving a field, not only on submit.
  $('f_patient').addEventListener('blur', () => { if (cleanName($('f_patient').value)) validateName($('f_patient'), { label: 'Patient name' }); updateDupWarn(); });
  $('f_ward').addEventListener('change', () => { setFieldError('f_ward', ''); updateDupWarn(); });
  $('f_patient').addEventListener('change', updateDupWarn); $('f_date').addEventListener('change', updateDupWarn);
  let t; $('searchInput').addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { shown = PAGE; renderList(); }, 150); });
  const dateChange = async () => { shown = PAGE; const f = $('fromDate').value; if (f && f < data.state.windowStart) { try { await withProgress(() => data.ensureRange(f, $('toDate').value)); } catch (e) { toast('Could not load older records.', false); } } renderList(); };
  $('fromDate').addEventListener('change', dateChange); $('toDate').addEventListener('change', dateChange);
  $('resetFilters').onclick = () => { $('searchInput').value = ''; $('fromDate').value = ''; $('toDate').value = ''; msWard.clear(); msStatus.clear(); msDoctor.clear(); msTiming.clear(); $('showArchived').checked = false; shown = PAGE; renderList(); };
  $('loadMore').onclick = () => { shown += PAGE; renderList(); };
  const onCard = (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return; const id = b.dataset.id;
    if (b.dataset.act === 'edit') openEdit(id); else if (b.dataset.act === 'del') deleteOrder(id); else if (b.dataset.act === 'detail') openDetail(id); else if (b.dataset.act === 'repeat') repeatOrder(id);
    else if (b.dataset.act === 'lab') { activeLabId = id; $('labModalBody').innerHTML = STATUSES.filter(s => s !== 'not_sent').map(s => `<button class="btn btn-status w-100 mb-2" style="background:${STATUS_META[s].color}" data-status="${s}"><i class="bi ${STATUS_META[s].icon} me-2"></i>${STATUS_META[s].label}</button>`).join(''); modal('labModal').show(); }
  };
  $('ordersList').addEventListener('click', onCard); $('recentList').addEventListener('click', onCard);
  $('labModalBody').addEventListener('click', async (e) => { const b = e.target.closest('[data-status]'); if (!b) return; await hideModal('labModal'); await setLabStatus(activeLabId, b.dataset.status); });
  $('labList').addEventListener('click', (e) => { const d = e.target.closest('[data-act="detail"]'); if (d) return openDetail(d.dataset.id); const dl = e.target.closest('[data-act="del"]'); if (dl) return deleteOrder(dl.dataset.id); const rs = e.target.closest('[data-act="result"]'); if (rs) return setCultureResult(rs.dataset.id); const b = e.target.closest('[data-act="status"]'); if (b) setLabStatus(b.dataset.id, b.dataset.status); });
  fillLabMonths();
  $('labMonth').addEventListener('change', () => { labMonth = $('labMonth').value; renderLab(); loadLabMonth(); });
  $('labSortSeg').addEventListener('click', (e) => { const b = e.target.closest('button[data-sort]'); if (!b) return; labSort = b.dataset.sort; $('labSortSeg').querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b)); renderLab(); });
  $('labModeSeg').addEventListener('click', (e) => { const b = e.target.closest('button[data-mode]'); if (!b) return; labMode = b.dataset.mode; fillLabMonths(); renderLab(); if (labMonth) loadLabMonth(); else if (labMode === 'received') loadReceivedRange(); });
  let labT; $('labSearch').addEventListener('input', () => { clearTimeout(labT); labT = setTimeout(renderLab, 150); });
  $('labShare').onclick = shareSummary; $('detailNoteSend').onclick = sendNote;
  data.on('orders', () => { renderList(); renderLab(); refreshLists(); });
  data.on('settings', () => { refreshLists(); prefillLast(); });
  // Ages and the overdue colours move on even when no data arrives.
  setInterval(() => { if (auth.currentUser && hasPerm('lab') && $('view-lab').classList.contains('active') && !document.querySelector('.modal.show')) renderLab(); }, 60000);
}

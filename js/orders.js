// Register (new request, list, edit, delete) and the laboratory worklist.
import { STATUSES, STATUS_META, statusKey, SAMPLE_TYPES, REASONS, wardLabel, fmtDate, fmtDateTime, fmtHours, localDateStr, esc, cleanName } from './config.js';
import { SERVICE_TIMINGS, SERVICE_TIME_TOKEN, buildServiceDetails, parseServiceDetails } from './legacy.js';
import { toMs, addDays } from './analytics.js';
import { auth } from './fb.js';
import { F } from './fb.js';
import * as data from './data.js';
import { session, hasPerm } from './auth.js';
import { $, alertBox, confirmBox, setBusy, withProgress, toast, modal, hideModal, showModal, validateName, wireNameField, setFieldError, createCombo, createMultiSelect, emptyState, skeletons } from './ui.js';

const PAGE = 20; let shown = PAGE; let msWard, msStatus, activeLabId = null;
const deviceId = (() => { let d = localStorage.getItem('merotrak_device_id'); if (!d) { d = 'dev_' + Math.random().toString(36).slice(2, 11) + '_' + Date.now(); localStorage.setItem('merotrak_device_id', d); } return d; })();

// ---------- shared sample block ----------
const SAMPLE_OPTS = [['sent_before', 'Sent: before antibiotics were started'], ['sent_after', 'Sent: after antibiotics were started'], ['sent_unknown', 'Sent: timing relative to antibiotics unknown'], ['not_sent', 'No culture sample sent']];
const REASON_OPTS = [['doctor_refused', 'Physician declined to send a sample'], ['no_tools', 'Supplies for collecting or culturing unavailable'], ['no_service', 'Culture service unavailable'], ['other', 'Other reason']];
function sampleBlockHtml(p) {
  return `<label class="form-label" for="${p}_sample"><i class="bi bi-droplet-half me-1 text-primary"></i>Culture sample</label>
  <select id="${p}_sample" class="form-select"><option value="" disabled selected>Select sample status</option>${SAMPLE_OPTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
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
    const nots = $(`${p}_sample`).value === 'not_sent'; $(`${p}_reasonBox`).classList.toggle('d-none', !nots);
    const r = nots ? $(`${p}_reason`).value : '';
    $(`${p}_toolsBox`).classList.toggle('d-none', r !== 'no_tools'); $(`${p}_svcBox`).classList.toggle('d-none', r !== 'no_service'); $(`${p}_otherBox`).classList.toggle('d-none', r !== 'other');
    $(`${p}_toolOther`).classList.toggle('d-none', $(`${p}_toolType`).value !== 'Other');
  };
  [`${p}_sample`, `${p}_reason`, `${p}_toolType`].forEach(id => $(id).addEventListener('change', sync)); sync(); return sync;
}
function resetSample(p) { [`${p}_sample`, `${p}_reason`, `${p}_toolType`].forEach(id => { $(id).selectedIndex = 0; }); [`${p}_toolOther`, `${p}_svcTime`, `${p}_otherReason`].forEach(id => { $(id).value = ''; }); $(`${p}_sample`).dispatchEvent(new Event('change')); }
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
  const sig = JSON.stringify([data.settings.wards, data.settings.physicians.length, data.allOrders().length]); if (sig === listSig) return; listSig = sig;
  const keep = { f: $('f_ward').value, e: $('e_ward').value };
  $('f_ward').innerHTML = wardOptions(keep.f); $('e_ward').innerHTML = wardOptions(keep.e);
  const seen = new Set(data.settings.wards); data.allOrders().forEach(o => o.ward && seen.add(o.ward));
  msWard.setItems([...seen].map(w => ({ value: w, label: wardLabel(w) })).sort((a, b) => a.label.localeCompare(b.label)));
  const hint = $('doctorHint'); const n = data.settings.physicians.length;
  hint.classList.remove('d-none'); hint.textContent = n ? 'Select a physician from the list.' : 'The physician list is empty. Type the name in Arabic.';
}

// ---------- new request ----------
const parseDay = (s) => Date.parse(s + 'T00:00:00Z');
function findDuplicates(name, date) {
  const win = data.settings.dupDays; if (!win) return [];
  return data.allOrders().filter(o => data.isCounted(o) && cleanName(o.patientName) === name && o.orderDate && Math.abs(parseDay(o.orderDate) - parseDay(date)) <= win * 86400000);
}

async function submitOrder(e) {
  e.preventDefault();
  if (!auth.currentUser || !hasPerm('orders')) return alertBox('Not allowed', 'You do not have permission to submit requests.', false);
  let ok = true;
  ok = validateName($('f_patient'), { label: 'Patient name' }) && ok;
  ok = validateName($('f_doctor'), { label: 'Physician' }) && ok;
  const doc = cleanName($('f_doctor').value);
  if (ok && data.settings.physicians.length && !data.settings.physicians.includes(doc)) { setFieldError('f_doctor', 'Select a physician from the list.'); ok = false; }
  if (!$('f_ward').value) { setFieldError('f_ward', 'Select the ward.'); ok = false; } else setFieldError('f_ward', '');
  const date = $('f_date').value;
  if (!date) { setFieldError('f_date', 'Select the request date.'); ok = false; } else if (date > localDateStr()) { setFieldError('f_date', 'The date cannot be in the future.'); ok = false; } else setFieldError('f_date', '');
  const s = readSample('f'); ok = s.ok && ok; if (!ok) return;

  const patient = cleanName($('f_patient').value);
  const dups = findDuplicates(patient, date);
  if (dups.length) {
    const lines = dups.slice(0, 3).map(o => `${fmtDate(o.orderDate)} · ${wardLabel(o.ward)}`).join('\n');
    const go = await confirmBox('Possible duplicate request', `This patient already has ${dups.length} request(s) within ${data.settings.dupDays} day(s):\n${lines}\n\nSubmit anyway?`, { okText: 'Submit anyway' });
    if (!go) return;
  }
  const btn = $('orderSubmit'); setBusy(btn, true, 'Submitting');
  try {
    await withProgress(() => data.createOrder({ patientName: patient, doctorName: doc, ward: $('f_ward').value, orderDate: date, ...s.data, isDeleted: false, isArchived: false, isSmartForm: false, submitterId: deviceId, submitterUid: auth.currentUser.uid }));
    $('orderForm').reset(); $('f_date').value = localDateStr(); $('f_ward').selectedIndex = 0; resetSample('f'); $('dupWarn').classList.add('d-none'); toast('Request submitted.');
  } catch (err) {
    await alertBox('Request not saved', navigator.onLine ? 'The server rejected the request. Check the entries or your permissions and try again.' : 'You are offline. Reconnect and try again.', false);
  } finally { setBusy(btn, false); }
}

// ---------- list ----------
const todayLabel = "Today's requests";
function filteredList() {
  const q = $('searchInput').value.trim().toLowerCase(); const wards = msWard.getSelected(); const sts = msStatus.getSelected();
  const from = $('fromDate').value, to = $('toDate').value; const today = localDateStr(); const searching = !!(q || wards.size || sts.size || from || to);
  const list = data.allOrders().filter(o => {
    if (!data.isListed(o)) return false;
    if (q && !(String(o.patientName || '').toLowerCase().includes(q) || String(o.doctorName || '').toLowerCase().includes(q))) return false;
    if (wards.size && !wards.has(o.ward)) return false; if (sts.size && !sts.has(statusKey(o))) return false;
    const d = String(o.orderDate || '');
    if (from || to) return (!from || d >= from) && (!to || d <= to);
    return searching ? true : d === today;
  });
  return { list, searching: !!(from || to || q || wards.size || sts.size), ranged: !!(from || to) };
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
  let audit = '';
  if (o.labBy) { const t = o.labAt && o.labAt.toDate ? fmtDateTime(o.labAt.toDate()) : ''; audit = `<div class="order-note"><i class="bi bi-person-check"></i><span>Updated by <bdi>${esc(o.labBy)}</bdi>${t ? ` · <bdi>${t}</bdi>` : ''}</span></div>`; }
  const labBtn = (sk !== 'not_sent' && hasPerm('lab')) ? `<button class="mini-btn" data-act="lab" data-id="${esc(o.id)}" aria-label="Update laboratory status"><i class="bi bi-pencil-square"></i></button>` : '';
  const actions = canEdit ? `<button class="mini-btn" data-act="edit" data-id="${esc(o.id)}" aria-label="Edit request"><i class="bi bi-pencil"></i></button><button class="mini-btn danger" data-act="del" data-id="${esc(o.id)}" aria-label="Delete request"><i class="bi bi-trash3"></i></button>` : '';
  return `<article class="order-card" style="border-left-color:${meta.color}">
    <div class="order-top"><h3 class="order-name rtl-txt" dir="auto">${esc(o.patientName || 'No name')}</h3><div class="order-actions">${actions}</div></div>
    <div class="order-meta"><div><i class="bi bi-person-badge"></i><span class="txt rtl-txt" dir="auto">${esc(o.doctorName || 'Unspecified')}</span></div><div><i class="bi bi-hospital"></i><span class="txt">${esc(wardLabel(o.ward))}</span></div><div><i class="bi bi-calendar3"></i><span class="txt">${esc(fmtDate(o.orderDate))}</span></div><div>${tag}</div></div>
    <div class="order-foot"><span class="status-badge ${meta.tone}"><i class="bi ${meta.icon}"></i>${meta.label}</span><span class="d-flex align-items-center gap-2">${mine ? '<span class="tag">Your request</span>' : ''}${labBtn}</span></div>${audit}${reason}</article>`;
}

export function renderList() {
  const host = $('ordersList');
  if (!data.state.ordersReady) { host.innerHTML = skeletons(3); return; }
  const { list, searching } = filteredList();
  $('listTitle').textContent = searching ? 'Matching requests' : todayLabel; $('listCount').textContent = list.length;
  host.innerHTML = list.length ? list.slice(0, shown).map(cardHtml).join('') : emptyState('bi-inbox', searching ? 'No requests match these filters.' : 'No requests have been submitted today.');
  $('loadMore').classList.toggle('d-none', list.length <= shown);
}

// ---------- laboratory ----------
const LAB_BUTTONS = ['confirmed', 'rejected', 'failed_draw', 'failed_culture'];
export function renderLab() {
  const host = $('labList'); if (!hasPerm('lab')) return;
  if (!data.state.ordersReady) { host.innerHTML = skeletons(3); return; }
  const pending = data.allOrders().filter(o => data.isListed(o) && statusKey(o) === 'pending').sort((a, b) => (toMs(a.createdAt) || 0) - (toMs(b.createdAt) || 0));
  $('labCount').textContent = pending.length; const badge = $('labBadge'); badge.textContent = pending.length; badge.classList.toggle('d-none', !pending.length);
  host.innerHTML = pending.length ? pending.map(o => {
    const wait = o.createdAt ? fmtHours((Date.now() - toMs(o.createdAt)) / 3600000) : '';
    return `<article class="order-card" style="border-left-color:${STATUS_META.pending.color}"><div class="order-top"><h3 class="order-name rtl-txt" dir="auto">${esc(o.patientName)}</h3><span class="tag">${esc(wardLabel(o.ward))}</span></div>
      <div class="order-meta"><div><i class="bi bi-calendar3"></i><span class="txt">${esc(fmtDate(o.orderDate))}</span></div><div><i class="bi bi-person-badge"></i><span class="txt rtl-txt" dir="auto">${esc(o.doctorName)}</span></div>${wait ? `<div><i class="bi bi-hourglass-split"></i><span class="txt">Waiting ${wait}</span></div>` : ''}</div>
      <div class="lab-actions">${LAB_BUTTONS.map(s => `<button class="btn btn-status" style="background:${STATUS_META[s].color}" data-act="status" data-id="${esc(o.id)}" data-status="${s}"><i class="bi ${STATUS_META[s].icon} me-2"></i>${STATUS_META[s].short}</button>`).join('')}</div></article>`;
  }).join('') : emptyState('bi-check2-circle', 'No samples are waiting for the laboratory.');
}

async function setLabStatus(id, status) {
  const o = data.allOrders().find(x => x.id === id);
  const ok = await confirmBox('Confirm status update', `Record "${STATUS_META[status].label}" for ${o ? (o.patientName || 'this patient') : 'this patient'}?`);
  if (!ok) return false;
  try {
    await withProgress(() => data.updateOrder(id, { status, updatedAt: F.serverTimestamp(), labBy: session.name || session.email || '', labAt: F.serverTimestamp() }));
    data.patchLocal(id, { status, labBy: session.name || session.email || '' }); toast('Status updated.'); return true;
  } catch (e) { await alertBox('Update failed', navigator.onLine ? 'The server rejected the update. You may not have permission.' : 'You are offline. Reconnect and try again.', false); return false; }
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
  if (changedD || !cleanName(o.doctorName)) { ok = validateName($('e_doctor'), { label: 'Physician' }) && ok; if (ok && data.settings.physicians.length && !data.settings.physicians.includes(cleanName($('e_doctor').value))) { setFieldError('e_doctor', 'Select a physician from the list.'); ok = false; } } else setFieldError('e_doctor', '');
  if (!$('e_ward').value || !$('e_date').value) { ok = false; await alertBox('Check the form', 'Ward and date are required.', false); }
  const s = readSample('e'); ok = s.ok && ok; if (!ok) return;
  const btn = $('editSave'); setBusy(btn, true, 'Saving');
  try {
    await withProgress(() => data.updateOrder(id, { patientName: cleanName($('e_patient').value), doctorName: cleanName($('e_doctor').value), ward: $('e_ward').value, orderDate: $('e_date').value, ...s.data }));
    data.patchLocal(id, {}); await hideModal('editModal'); toast('Request updated.');
  } catch (err) { await alertBox('Not saved', 'The server rejected the change. The 24-hour edit window may have ended.', false); } finally { setBusy(btn, false); }
}
async function deleteOrder(id) {
  const ok = await confirmBox('Delete request', 'This hides the request from the register. Continue?', { danger: true, okText: 'Delete' }); if (!ok) return;
  try { await withProgress(() => data.updateOrder(id, { isDeleted: true })); data.patchLocal(id, { isDeleted: true }); toast('Request deleted.'); }
  catch (e) { await alertBox('Not deleted', 'The edit window has ended or you do not have permission.', false); }
}

// ---------- init ----------
export function initOrders() {
  $('orderSampleBlock').innerHTML = sampleBlockHtml('f'); $('editSampleBlock').innerHTML = sampleBlockHtml('e'); bindSampleBlock('f'); bindSampleBlock('e');
  ['f_patient', 'f_doctor', 'e_patient', 'e_doctor'].forEach(id => wireNameField($(id)));
  createCombo($('f_doctor'), $('doctorComboList'), { getItems: () => data.settings.physicians });
  createCombo($('e_doctor'), $('editDoctorComboList'), { getItems: () => data.settings.physicians });
  msWard = createMultiSelect($('msOrderWard'), { noun: 'wards', onChange: () => { shown = PAGE; renderList(); } });
  msStatus = createMultiSelect($('msOrderStatus'), { noun: 'statuses', searchable: false, onChange: () => { shown = PAGE; renderList(); } });
  msStatus.setItems(STATUSES.map(s => ({ value: s, label: STATUS_META[s].label })));
  $('f_date').value = localDateStr(); $('f_date').max = localDateStr(); $('e_date').max = localDateStr();
  $('orderForm').addEventListener('submit', submitOrder); $('editForm').addEventListener('submit', saveEdit); $('editCancel').onclick = async () => { if (await confirmBox('Discard changes', 'Close without saving your changes?', { okText: 'Discard' })) hideModal('editModal'); };
  $('f_patient').addEventListener('change', () => { const n = cleanName($('f_patient').value); const d = n && $('f_date').value ? findDuplicates(n, $('f_date').value) : []; const w = $('dupWarn'); w.classList.toggle('d-none', !d.length); if (d.length) w.textContent = `This patient already has ${d.length} request(s) within ${data.settings.dupDays} day(s). Check before submitting.`; });
  $('filterToggle').onclick = () => { const b = $('filterBody'); const open = b.classList.toggle('d-none') === false; $('filterToggle').setAttribute('aria-expanded', String(open)); };
  let t; $('searchInput').addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { shown = PAGE; renderList(); }, 150); });
  const dateChange = async () => { shown = PAGE; const f = $('fromDate').value; if (f && f < data.state.windowStart) { try { await withProgress(() => data.ensureRange(f, $('toDate').value)); } catch (e) { toast('Could not load older records.', false); } } renderList(); };
  $('fromDate').addEventListener('change', dateChange); $('toDate').addEventListener('change', dateChange);
  $('resetFilters').onclick = () => { $('searchInput').value = ''; $('fromDate').value = ''; $('toDate').value = ''; msWard.clear(); msStatus.clear(); shown = PAGE; renderList(); };
  $('loadMore').onclick = () => { shown += PAGE; renderList(); };
  $('ordersList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return; const id = b.dataset.id;
    if (b.dataset.act === 'edit') openEdit(id); else if (b.dataset.act === 'del') deleteOrder(id);
    else if (b.dataset.act === 'lab') { activeLabId = id; $('labModalBody').innerHTML = STATUSES.filter(s => s !== 'not_sent').map(s => `<button class="btn btn-status w-100 mb-2" style="background:${STATUS_META[s].color}" data-status="${s}"><i class="bi ${STATUS_META[s].icon} me-2"></i>${STATUS_META[s].label}</button>`).join(''); modal('labModal').show(); }
  });
  $('labModalBody').addEventListener('click', async (e) => { const b = e.target.closest('[data-status]'); if (!b) return; await hideModal('labModal'); await setLabStatus(activeLabId, b.dataset.status); });
  $('labList').addEventListener('click', (e) => { const b = e.target.closest('[data-act="status"]'); if (b) setLabStatus(b.dataset.id, b.dataset.status); });
  data.on('orders', () => { renderList(); renderLab(); refreshLists(); });
  data.on('settings', refreshLists);
}

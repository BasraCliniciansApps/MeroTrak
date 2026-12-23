// Dispensing tab (administrator only): meropenem supplied per patient, with the quantity worked out from the
// dose, frequency, stay, vial size and the days that count double. One-tap export in the laboratory's own workbook layout.
import { F, db, auth, persistent } from './fb.js';
import { esc, cleanName, fmtDate, localDateStr, wardLabel } from './config.js';
import { session, isAdmin } from './auth.js';
import { $, toast, confirmBox, withProgress, withTimeout, localFirst, hideModal, showModal, latinKeys, setBusy, setFieldError, wireNameField, validateName, createCombo, emptyState } from './ui.js';
import { calcSupply, dedupePeriods, fmtISO, parseDate, addDaysISO, isThursday, weekdayName, ageToYears, parseDateInput } from './supply-calc.js';
import { buildSupplyXlsx } from './xlsx.js';
import * as data from './data.js';
import { reg, lastRegisterInfo, confirmDuplicate, createRegisterRequest } from './orders.js';
import { normName } from './config.js';

const COL = 'meropenem_supply';
const ref = (id) => F.doc(db, COL, id);
const entries = new Map(); const loadedMonths = new Set(); let loadedFloor = null;
let editingId = null; let holidays = []; let sex = ''; let unit = 'years'; let vial = 1000;
let regPending = null; let srDateTouched = false;
const LS = { reg: 'merotrak_sp_reg', vial: 'merotrak_vial', circle: 'merotrak_sp_circle', hosp: 'merotrak_sp_hosp', date: 'merotrak_sp_date' };
const store = { get: (k, d) => { try { return localStorage.getItem(k) || d; } catch (e) { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };
const num = (id) => { const v = $(id).value; return v === '' ? NaN : Number(v); };
// Dates are typed with the keyboard (4 12 26, 4/12/2026, 041226) and read day first.
const isoOf = (id) => parseDateInput($(id).value);
const stickyDate = (fallback = localDateStr()) => { const d = store.get(LS.date, ''); return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : fallback; };
const setDate = (id, iso) => { $(id).value = iso ? fmtDate(iso) : ''; };
function dateHint(id, hintId) {
  const el = $(hintId); if (!el) return; const t = $(id).value.trim();
  if (!t) { el.textContent = ''; el.classList.remove('text-danger'); return; }
  const iso = isoOf(id); el.textContent = iso ? `${fmtDate(iso)} \u00b7 ${weekdayName(iso)}` : 'Not a valid date'; el.classList.toggle('text-danger', !iso);
}
const ymOf = (iso) => String(iso || '').slice(0, 7);
const monthLabel = (ym) => ym ? new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 1).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : '';
const ms = (v) => v && v.toMillis ? v.toMillis() : (typeof v === 'number' ? v : 0);

// ---------- data ----------
async function fetchRange(a, b) {
  const cons = [F.where('startDate', '>=', a)]; if (b) cons.push(F.where('startDate', '<=', b));
  const snap = await F.getDocs(F.query(F.collection(db, COL), ...cons)); snap.forEach(d => entries.set(d.id, { id: d.id, ...d.data() }));
}
// The last six months load once (they also feed the suggestions); an older month is fetched when it is chosen.
async function ensureMonth(ym) {
  if (!loadedFloor) { loadedFloor = addDaysISO(localDateStr(), -180); await withProgress(() => fetchRange(loadedFloor)); }
  if (ym && ym + '-01' < loadedFloor && !loadedMonths.has(ym)) { await withProgress(() => fetchRange(ym + '-01', ym + '-31')); loadedMonths.add(ym); }
}
const all = () => [...entries.values()];
const byDate = (a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : ms(a.createdAt) - ms(b.createdAt));
const monthEntries = () => all().filter(e => ymOf(e.startDate) === $('sp_month').value).sort(byDate);
const rowsOf = (gs, bucket) => { const top = [...bucket.entries()].map(([k, set]) => [k, set.size]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5); const mx = top.length ? top[0][1] : 1;
  return top.length ? top.map(([k, n]) => `<div class="st-row"><span class="st-name" dir="auto">${esc(k)}</span><span class="st-n">${n}</span><span class="st-track"><span class="st-fill" style="width:${Math.round(n / mx * 100)}%"></span></span></div>`).join('') : '<div class="text-muted small">No data.</div>'; };
function statsHtml(gs) {
  if (!gs.length) return '<div class="text-muted small">No entries in this month.</div>';
  const pat = new Map(); const dx = new Map(); const reg = new Map(); let g1 = 0, g5 = 0, days = 0;
  gs.forEach(g => {
    const k = normName(g.last.patientName); const rec = pat.get(k) || { sex: '', age: null, renal: false, noForm: false }; pat.set(k, rec);
    rec.sex = g.last.sex || rec.sex; if (g.last.ageYears != null) rec.age = g.last.ageYears; if (g.periods.some(p => p.renalAdj)) rec.renal = true; if (g.periods.some(p => p.noForm)) rec.noForm = true;
    if (g.last.vial === 1000) g1 += g.vials; else g5 += g.vials; days += g.periods.reduce((a, p) => a + p.effCounted, 0);
    const d = (g.last.diagnosis || '').trim(); if (d) { const dk = d.toLowerCase(); if (!dx.has(dk)) dx.set(dk, { label: d, set: new Set() }); dx.get(dk).set.add(k); }
    const rk = `${g.last.dose} mg \u00d7 ${g.last.freq}`; if (!reg.has(rk)) reg.set(rk, new Set()); reg.get(rk).add(k);
  });
  const ps = [...pat.values()]; const ages = ps.map(r => r.age).filter(a => a != null); const n = ps.length;
  const dxBucket = new Map([...dx.values()].map(v => [v.label, v.set]));
  const pills = [['Patients', n], ['Total vials', g1 + g5], ['Dispensed days', days], ['Avg days per patient', (days / n).toFixed(1)], ['Male', ps.filter(r => r.sex === 'M').length], ['Female', ps.filter(r => r.sex === 'F').length],
    ['Avg age (years)', ages.length ? (ages.reduce((a, b) => a + b, 0) / ages.length).toFixed(1) : '-'], ['Need renal dose modification', ps.filter(r => r.renal).length], ['No official form', ps.filter(r => r.noForm).length]];
  return `<div class="sp-sum">${pills.map(([l, v]) => `<div class="pill"><b>${v}</b>${l}</div>`).join('')}</div>
    <div class="st-title">Top diagnoses (patients)</div>${rowsOf(gs, dxBucket)}
    <div class="st-title">Regimens (patients)</div>${rowsOf(gs, reg)}`;
}
const lastOf = (name) => all().filter(e => e.patientName === name).sort((a, b) => (b.startDate < a.startDate ? -1 : b.startDate > a.startDate ? 1 : ms(b.createdAt) - ms(a.createdAt)))[0];
const endOf = (e) => addDaysISO(e.startDate, (e.days || 1) - 1);

// ---------- register link ----------
function fillWards() { const cur = $('sp_ward').value; $('sp_ward').innerHTML = reg.wardOptions(cur); }
function syncRegBox() {
  const linked = editingId && entries.get(editingId) && entries.get(editingId).orderId;
  $('spRegBox').classList.toggle('d-none', !$('sp_reg').checked || !!linked); $('sp_reg').disabled = !!linked;
  $('sp_reg').nextElementSibling.textContent = linked ? 'Already sent to the register' : 'Also send a request to the register'; if (linked) $('sp_reg').checked = false;
  if ($('sp_reg').checked) fillWards();
}
function syncRegDate() { if (srDateTouched) return; const d = isoOf('sp_date'); setDate('sr_date', d && d > localDateStr() ? localDateStr() : d); dateHint('sr_date', 'srDateHint'); }
function validateReg() {
  let ok = true; if (!validateName($('sr_doctor'), { label: 'Physician' })) ok = false;
  if (!$('sp_ward').value) { setFieldError('sp_ward', 'Select the ward.'); ok = false; } else setFieldError('sp_ward', '');
  const d = isoOf('sr_date'); if (!d) { setFieldError('sr_date', 'Enter the request date, for example 4 12 26.'); ok = false; } else if (d > localDateStr()) { setFieldError('sr_date', 'The date cannot be in the future.'); ok = false; } else setFieldError('sr_date', '');
  const smp = reg.readSample('sr'); if (!smp.ok) ok = false;
  return ok ? { date: d, sample: smp.data } : null;
}

// ---------- form ----------
const fixed = () => ({ circle: cleanName($('sp_circle').value) || 'البصرة', hospital: cleanName($('sp_hosp').value) || 'الموانئ التعليمي' });
function setSeg(id, v) { $(id).querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.v === String(v))); }
function syncChips() { document.querySelectorAll('#view-supply .quick').forEach(q => { const v = $(q.dataset.for).value; q.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.v === v)); }); }
function readForm() {
  return { dose: num('sp_dose'), freq: num('sp_freq'), days: num('sp_days'), start: isoOf('sp_date'), vial, holidays, thursdayDouble: $('sp_thu').checked };
}
function recalc() {
  syncChips(); const sd = isoOf('sp_date'); const wd = weekdayName(sd);
  $('spWeekday').textContent = sd ? `${fmtDate(sd)} \u00b7 ${wd}${isThursday(sd) && $('sp_thu').checked ? ' (Friday dose is dispensed too)' : ''}` : ($('sp_date').value.trim() ? 'Not a valid date' : ''); $('spWeekday').classList.toggle('text-danger', !sd && !!$('sp_date').value.trim());
  const f = readForm(); const c = calcSupply(f); const box = $('spCalc');
  const stay = (f.days >= 1 && parseDate(f.start)) ? new Set(Array.from({ length: f.days }, (_, i) => addDaysISO(f.start, i))) : new Set();
  const cover = new Set(c ? c.doubleDays : []); const live = (d) => stay.has(d) || cover.has(d);
  $('spHolChips').innerHTML = holidays.map(d => `<span class="hol-chip${live(d) ? '' : ' off'}" title="${live(d) ? '' : 'Not next to the stay, not counted'}">${esc(fmtDate(d))}<button type="button" data-d="${d}" tabindex="-1" aria-label="Remove ${esc(fmtDate(d))}">&times;</button></span>`).join('');
  if (!c) { box.className = 'calc-card idle'; box.textContent = 'Enter the dose, frequency, start date and days to see the quantity.'; return; }
  const dbl = c.doubleDays.map(d => `${weekdayName(d).slice(0, 3)} ${fmtDate(d).slice(0, 5)}`).join(', ');
  box.className = 'calc-card';
  box.innerHTML = `<div class="big">${c.vials} &times; ${vial} mg vial${c.vials === 1 ? '' : 's'}</div><ul>
    <li>Each dose: ${c.perDose} &times; ${vial} mg vial${c.perDose === 1 ? '' : 's'}</li>
    <li>Days counted: ${f.days}${c.doubleDays.length ? ` + ${c.doubleDays.length} next-day dose (${esc(dbl)}) = ${c.countedDays}` : ''}</li>
    <li>Doses: ${f.freq} &times; ${c.countedDays} = ${c.doses}</li>
    <li>Goes to the "${vial === 1000 ? '1 g' : '500 mg'}" quantity column</li></ul>`;
}
function resetForm({ keepPatient = false, next = null } = {}) {
  editingId = null; holidays = [];
  if (!keepPatient) { $('sp_ward').value = ''; ['sp_patient', 'sp_age', 'sp_dx', 'sp_dose', 'sp_freq'].forEach(id => { $(id).value = ''; }); sex = ''; unit = 'years'; setSeg('spSex', ''); setSeg('spAgeUnit', 'years'); $('spLastHint').classList.add('d-none'); }
  $('sp_days').value = '1'; setDate('sp_date', next || stickyDate()); $('sp_sens').checked = true; $('spSensLbl').textContent = 'Yes'; $('sp_thu').checked = true; $('sp_renal').checked = false; if (!keepPatient) $('sp_noform').checked = false;
  document.querySelectorAll('#spForm [data-error-for]').forEach(e => { e.textContent = ''; }); document.querySelectorAll('#spForm .is-invalid').forEach(e => e.classList.remove('is-invalid'));
  regPending = null; reg.resetSample('sr'); setFieldError('sr_doctor', ''); setFieldError('sp_ward', ''); setFieldError('sr_date', ''); srDateTouched = false; syncRegDate();
  $('spFormTitle').textContent = 'New entry'; $('spSaveLbl').textContent = 'Save entry'; $('spCancelEdit').classList.add('d-none'); $('spSaveNext').classList.remove('d-none');
  $('sp_reg').checked = store.get(LS.reg, '0') === '1'; syncRegBox(); recalc();
}
function fillFrom(e, { forEdit }) {
  $('sp_patient').value = e.patientName; sex = e.sex; setSeg('spSex', sex); unit = forEdit ? (e.ageUnit || 'years') : 'years'; setSeg('spAgeUnit', unit);
  $('sp_age').value = forEdit ? (e.ageValue ?? e.ageYears) : e.ageYears; $('sp_dx').value = e.diagnosis; $('sp_dose').value = e.dose; $('sp_freq').value = e.freq;
  vial = e.vial; store.set(LS.vial, vial); setSeg('spVial', vial); $('sp_ward').innerHTML = reg.wardOptions(e.ward || ''); $('sp_noform').checked = !!e.noForm; $('sp_renal').checked = !!e.renalAdj;
  if (forEdit) { $('sp_days').value = e.days; setDate('sp_date', e.startDate); holidays = [...(e.holidays || [])]; $('sp_thu').checked = e.thursdayDouble !== false; $('sp_sens').checked = e.sens !== 'No'; $('spSensLbl').textContent = $('sp_sens').checked ? 'Yes' : 'No'; }
}
// Edit the patient's own details once; they are applied to every period of that patient in the selected month.
let peIds = []; let peSnap = '';
const peVals = () => JSON.stringify([$('pe_name').value.trim(), $('pe_sex').value, $('pe_age').value.trim(), $('pe_unit').value, $('pe_dx').value.trim(), $('pe_ward').value]);
async function editPatient(en) {
  const key = normName(en.patientName); peIds = monthEntries().filter(x => normName(x.patientName) === key).map(x => x.id);
  $('pe_name').value = en.patientName; $('pe_sex').value = en.sex || 'M'; $('pe_unit').value = en.ageUnit || 'years'; $('pe_age').value = en.ageValue ?? en.ageYears ?? ''; $('pe_dx').value = en.diagnosis || '';
  $('pe_ward').innerHTML = reg.wardOptions(en.ward || ''); setFieldError('pe_name', ''); setFieldError('pe_age', ''); peSnap = peVals();
  await showModal('spPatientModal');
}
async function savePatient(ev) {
  ev.preventDefault();
  if (!validateName($('pe_name'), { label: 'Patient name' })) return;
  const a = parseFloat($('pe_age').value.replace(',', '.')); if (!(a > 0)) { setFieldError('pe_age', 'Enter the age.'); return; } setFieldError('pe_age', '');
  const ageYears = ageToYears(a, $('pe_unit').value); const patch = { patientName: cleanName($('pe_name').value), sex: $('pe_sex').value, ageValue: a, ageUnit: $('pe_unit').value, ageYears, diagnosis: cleanName($('pe_dx').value) };
  const ward = $('pe_ward').value; const btn = $('peSave'); setBusy(btn, true, 'Saving');
  try {
    await withProgress(async () => { const b = F.writeBatch(db); peIds.forEach(id => b.update(ref(id), { ...patch, ...(ward ? { ward } : {}), updatedAt: F.serverTimestamp() })); await localFirst(b.commit()); });
    peIds.forEach(id => { const cur = entries.get(id); if (cur) entries.set(id, { ...cur, ...patch, ...(ward ? { ward } : {}) }); });
    await hideModal('spPatientModal'); render(); toast('Patient details updated.');
  } catch (e) { toast('The changes could not be saved.', false); } finally { setBusy(btn, false); }
}
function pickPatient(name) {
  const ri = lastRegisterInfo(name); if (ri) { if (!cleanName($('sr_doctor').value) && ri.doctor) $('sr_doctor').value = ri.doctor; fillWards(); if (!$('sp_ward').value && ri.ward) $('sp_ward').value = ri.ward; }
  const e = lastOf(name); if (!e) { $('sp_dx').focus(); return; }
  const nextStart = addDaysISO(endOf(e), 1); const today = localDateStr();
  fillFrom(e, { forEdit: false }); if (!$('sp_ward').value && ri && ri.ward) $('sp_ward').value = ri.ward; holidays = []; $('sp_days').value = '1'; setDate('sp_date', stickyDate(nextStart <= today ? nextStart : today));
  $('sp_sens').checked = e.sens !== 'No'; $('spSensLbl').textContent = $('sp_sens').checked ? 'Yes' : 'No';
  const h = $('spLastHint'); h.textContent = `Last entry: ${e.dose} mg × ${e.freq}, ${fmtDate(e.startDate)} for ${e.days} day${e.days === 1 ? '' : 's'}.`; h.classList.remove('d-none');
  recalc(); $('sp_days').focus(); $('sp_days').select();
}
function validate() {
  let ok = true; const bad = (id, m) => { setFieldError(id, m); ok = false; };
  if (!validateName($('sp_patient'), { label: 'Patient name' })) ok = false;
  setFieldError('sp_sex', sex ? '' : 'Select the sex.'); if (!sex) ok = false;
  const age = num('sp_age'); if (!(age >= 0) || age > 120) bad('sp_age', 'Enter a valid age.'); else setFieldError('sp_age', '');
  const dx = cleanName($('sp_dx').value); if (dx.length < 2) bad('sp_dx', 'Enter the diagnosis.'); else setFieldError('sp_dx', '');
  const dose = num('sp_dose'); if (!(dose > 0) || dose > 10000) bad('sp_dose', 'Enter the dose in mg.'); else setFieldError('sp_dose', '');
  const fr = num('sp_freq'); if (!(Number.isInteger(fr) && fr >= 1 && fr <= 6)) bad('sp_freq', 'Enter 1 to 6 doses per day.'); else setFieldError('sp_freq', '');
  const dy = num('sp_days'); if (!(Number.isInteger(dy) && dy >= 1 && dy <= 120)) bad('sp_days', 'Enter the number of days.'); else setFieldError('sp_days', '');
  if (!isoOf('sp_date')) bad('sp_date', 'Enter the start date, for example 4 12 26.'); else setFieldError('sp_date', '');
  return ok;
}
async function save(keepPatient) {
  if (!validate()) { const f = document.querySelector('#spForm .is-invalid'); if (f) f.focus(); return; }
  const f = readForm(); const c = calcSupply(f); if (!c) return; const fx = fixed(); const ym = ymOf(f.start);
  const unitNow = unit; const ageVal = num('sp_age'); const stay = new Set(Array.from({ length: f.days }, (_, i) => addDaysISO(f.start, i)));
  const doc = {
    patientName: cleanName($('sp_patient').value), sex, ageValue: ageVal, ageUnit: unitNow, ageYears: ageToYears(ageVal, unitNow), diagnosis: cleanName($('sp_dx').value),
    dose: f.dose, freq: f.freq, days: f.days, startDate: f.start, holidays: holidays.filter(d => stay.has(d) || c.doubleDays.includes(d)), thursdayDouble: f.thursdayDouble, vial,
    perDose: c.perDose, countedDays: c.countedDays, doses: c.doses, vials: c.vials, sens: $('sp_sens').checked ? 'Yes' : 'No', circle: fx.circle, hospital: fx.hospital,
    month: Number(ym.slice(5)), ym, noForm: $('sp_noform').checked, renalAdj: $('sp_renal').checked,
    ...($('sp_ward').value ? { ward: $('sp_ward').value } : {}),
  };
  const link = $('sp_reg').checked && !(editingId && entries.get(editingId) && entries.get(editingId).orderId);
  let rq = null; if (link) { rq = validateReg(); if (!rq) { const f2 = document.querySelector('#spForm .is-invalid, #spForm .field-error:not(:empty)'); if (f2) f2.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; } if (!(await confirmDuplicate(doc.patientName, rq.date))) return; }
  const btns = [$('spSave'), $('spSaveNext')]; btns.forEach(b => { b.disabled = true; });
  let stage = 'entry'; let savedId = editingId;
  try {
    if (link) {
      stage = 'request'; const doctor = await reg.resolveDoctor('sr_doctor'); const ward = $('sp_ward').value;
      const sig = JSON.stringify([doc.patientName, doctor, ward, rq.date, rq.sample]); const oid = (regPending && regPending.sig === sig) ? regPending.id : data.autoId(); regPending = { id: oid, sig };
      const r = await withProgress(() => withTimeout(createRegisterRequest(oid, { patient: doc.patientName, doctor, ward, date: rq.date, sample: rq.sample }), 10000));
      if (r === 'timeout' && !persistent) { toast('The register request is not confirmed yet. Check the connection and save again.', false); return; }
      doc.orderId = oid; stage = 'entry';
    }
    if (editingId) {
      await withProgress(() => localFirst(F.updateDoc(ref(editingId), { ...doc, updatedAt: F.serverTimestamp() })));
      entries.set(editingId, { ...entries.get(editingId), ...doc }); toast('Entry updated.');
    } else {
      const id = savedId = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
      await withProgress(() => localFirst(F.setDoc(ref(id), { ...doc, createdBy: session.name || session.email || '', createdAt: F.serverTimestamp(), updatedAt: F.serverTimestamp() })));
      entries.set(id, { id, ...doc, createdAt: Date.now() }); { const merged = groupsOf(all().filter(x => x.ym === doc.ym)).find(g => g.periods.some(p => p.id === savedId)); toast(link ? 'Entry saved and the request was sent to the laboratory.' : merged && merged.periods.length > 1 ? 'Added to the existing row of this patient.' : 'Entry saved.'); }
    }
    regPending = null; if (isoOf('sp_date')) store.set(LS.date, isoOf('sp_date')); store.set(LS.circle, fx.circle); store.set(LS.hosp, fx.hospital);
    const wasEdit = !!editingId; $('sp_month').value = ym;
    if (keepPatient && !wasEdit) resetForm({ keepPatient: true, next: addDaysISO(f.start, f.days) }); else resetForm();
    render(); if (keepPatient && !wasEdit) $('sp_days').focus();
  } catch (e) { toast(stage === 'request' ? 'The register request was not saved. Check the physician, ward and permissions.' : e && e.code === 'permission-denied' ? 'Not saved. Publish the updated Firestore rules.' : 'Not saved. Check the connection and try again.', false); }
  finally { btns.forEach(b => { b.disabled = false; }); }
}

// ---------- list ----------
// One row per patient, dose, frequency and vial size in a month: each new period adds its days and vials to that row.
const groupKey = (e) => [e.ym, normName(e.patientName), e.dose, e.freq, e.vial].join('|');
function groupsOf(list) {
  const m = new Map(); list.forEach(e => { const k = groupKey(e); if (!m.has(k)) m.set(k, []); m.get(k).push(e); });
  return [...m.values()].map(list0 => {
    const ps = dedupePeriods(list0.map(e => ({ ...e })).sort(byDate));
    const last = ps[ps.length - 1]; return { periods: ps, last, days: ps.reduce((a, e) => a + e.days, 0), vials: ps.reduce((a, e) => a + e.effVials, 0) };
  })
    .sort((a, b) => byDate(a.periods[0], b.periods[0]));
}
const periodLine = (e) => {
  const extra = e.effCounted > e.days ? ` +${e.effCounted - e.days}` : (e.effCounted < e.days ? ` (${e.days - e.effCounted} covered)` : '');
  return `<div class="sp-period"><span>${esc(fmtDate(e.startDate).slice(0, 5))}\u2192${esc(fmtDate(endOf(e)).slice(0, 5))} \u00b7 ${esc(e.days)} day${e.days === 1 ? '' : 's'}${extra} \u00b7 ${e.effVials} vial${e.effVials === 1 ? '' : 's'}${e.orderId ? ' \u00b7 <i class="bi bi-link-45deg" title="In register"></i>' : ''}</span><span class="d-flex gap-1"><button class="mini-btn" data-act="edit" data-id="${esc(e.id)}" aria-label="Edit period"><i class="bi bi-pencil"></i></button><button class="mini-btn danger" data-act="del" data-id="${esc(e.id)}" aria-label="Delete period"><i class="bi bi-trash3"></i></button></span></div>`;
};
function card(g) {
  const e = g.last; const qty = e.vial === 1000 ? `${g.vials} \u00d7 1 g` : `${g.vials} \u00d7 500 mg`;
  return `<article class="order-card sp-card" style="border-left-color:#0d9488"><div class="order-top"><h3 class="order-name rtl-txt" dir="auto">${esc(e.patientName)}</h3><div class="order-actions"><button class="mini-btn" data-act="next" data-id="${esc(e.id)}" aria-label="Add next period"><i class="bi bi-plus-lg"></i></button><button class="mini-btn" data-act="patient" data-id="${esc(e.id)}" aria-label="Edit patient"><i class="bi bi-person-gear"></i></button></div></div>
    <div class="order-meta"><div class="form-check form-switch m-0"><input class="form-check-input" type="checkbox" role="switch" id="nf_${esc(e.id)}" data-nf="${esc(e.id)}" ${g.periods.some(p => p.noForm) ? 'checked' : ''}><label class="form-check-label" for="nf_${esc(e.id)}">No official request form</label></div><div><i class="bi bi-person"></i><span class="txt">${e.sex === 'F' ? 'Female' : 'Male'}, ${esc(e.ageValue != null && e.ageUnit && e.ageUnit !== 'years' ? e.ageValue + (e.ageUnit === 'months' ? ' m' : ' d') : e.ageYears + ' y')}</span></div><div><i class="bi bi-clipboard2-pulse"></i><span class="txt">${esc(e.diagnosis)}</span></div>${g.periods.some(p => p.renalAdj) ? '<div><i class="bi bi-exclamation-triangle text-warning"></i><span class="txt">Needs renal dose modification</span></div>' : ''}</div>
    <div class="order-foot"><span class="d-flex align-items-center gap-2 flex-wrap"><span class="tag">${esc(e.dose)} mg \u00d7 ${esc(e.freq)} \u00b7 ${g.days} day${g.days === 1 ? '' : 's'}</span><span class="tag before">${qty}</span>${e.sens === 'No' ? '<span class="tag unknown">No sensitivity test</span>' : ''}</span></div>
    <div class="sp-periods">${g.periods.map(periodLine).join('')}</div></article>`;
}
function render() {
  const gs = groupsOf(monthEntries()); $('spCount').textContent = gs.length;
  const pts = new Set(gs.map(g => normName(g.last.patientName))).size; const g1 = gs.filter(g => g.last.vial === 1000).reduce((a, g) => a + g.vials, 0); const g5 = gs.filter(g => g.last.vial === 500).reduce((a, g) => a + g.vials, 0);
  $('spSummary').innerHTML = [['Rows', gs.length], ['Patients', pts], ['1 g vials', g1], ['500 mg vials', g5]].map(([l, v]) => `<div class="pill"><b>${v}</b>${l}</div>`).join('');
  const sq = normName($('spSearch').value); const vis = sq ? gs.filter(g => normName(g.last.patientName).includes(sq)) : gs;
  $('spList').innerHTML = vis.length ? vis.map(card).join('') : emptyState('bi-capsule', sq ? 'No patient matches the search.' : 'No entries in ' + monthLabel($('sp_month').value) + '.');
  $('spStatsBody').innerHTML = statsHtml(gs);
  const nf = noFormPatients(); $('spShareCount').textContent = nf.length; $('spShare').disabled = !nf.length;
  $('spExportLabel').textContent = 'Export ' + monthLabel($('sp_month').value); $('spExport').disabled = !gs.length;
}
// Patients marked as having no official request form this month, with the date of their first dispensing in the month and their ward.
function noFormPatients() {
  const by = new Map(); monthEntries().forEach(e => { const k = normName(e.patientName); if (!by.has(k)) by.set(k, []); by.get(k).push(e); });
  return [...by.values()].filter(es => es.some(e => e.noForm)).map(es => {
    es.sort(byDate); const withWard = [...es].reverse().find(e => e.ward); const w = withWard ? withWard.ward : ((lastRegisterInfo(es[0].patientName) || {}).ward || '');
    return { name: es[es.length - 1].patientName, first: es[0].startDate, ward: w };
  }).sort((a, b) => a.first < b.first ? -1 : a.first > b.first ? 1 : a.name.localeCompare(b.name, 'ar'));
}
function shareNoForm() {
  const list = noFormPatients(); if (!list.length) return;
  const lines = ['\u0637\u0644\u0628\u0627\u062a \u0645\u064a\u0631\u0648\u0628\u0646\u064a\u0645 \u0628\u062f\u0648\u0646 \u0627\u0633\u062a\u0645\u0627\u0631\u0629 \u0627\u0644\u0648\u0632\u0627\u0631\u0629 \u0627\u0644\u0631\u0633\u0645\u064a\u0629', '--------------------'];
  list.forEach((p, i) => { lines.push(`${i + 1}. ${p.name}`, `\u062a\u0627\u0631\u064a\u062e \u0623\u0648\u0644 \u0637\u0644\u0628: ${fmtDate(p.first)}`, `\u0627\u0644\u0631\u062f\u0647\u0629: ${p.ward ? wardLabel(p.ward) : '-'}`, ''); });
  window.open('https://wa.me/?text=' + encodeURIComponent(lines.join('\n').trim()), '_blank', 'noopener');
}
async function setNoForm(id, on) {
  const g = groupsOf(monthEntries()).find(x => x.periods.some(p => p.id === id)); if (!g) return;
  try {
    await withProgress(async () => { const b = F.writeBatch(db); g.periods.forEach(p => b.update(ref(p.id), { noForm: on, updatedAt: F.serverTimestamp() })); await localFirst(b.commit()); });
    g.periods.forEach(p => { entries.set(p.id, { ...entries.get(p.id), noForm: on }); }); render();
  } catch (e) { toast('Not saved. Publish the updated Firestore rules.', false); render(); }
}
async function remove(id) {
  const e = entries.get(id); if (!e) return;
  const ok = await confirmBox('Delete entry', `Delete the period of ${e.patientName} starting ${fmtDate(e.startDate)}? This cannot be undone.`, { danger: true, okText: 'Delete' }); if (!ok) return;
  try { await withProgress(() => localFirst(F.deleteDoc(ref(id)))); entries.delete(id); if (editingId === id) resetForm(); render(); toast('Entry deleted.'); }
  catch (err) { toast('Not deleted.', false); }
}
function exportMonth() {
  const gs = groupsOf(monthEntries()); if (!gs.length) return;
  const ym = $('sp_month').value; const rows = gs.map(g => { const e = g.last; return { month: e.month, circle: e.circle, hospital: e.hospital, name: e.patientName, sex: e.sex, age: e.ageYears, diagnosis: e.diagnosis, dose: e.dose, freq: e.freq, days: g.days, qty1g: e.vial === 1000 ? g.vials : null, qty500: e.vial === 500 ? g.vials : null, sens: g.periods.some(p => p.sens === 'No') ? 'No' : 'Yes' }; });
  const bytes = buildSupplyXlsx(rows, Number(ym.slice(0, 4))); const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a'); a.href = url; a.download = `Meropenem_${ym.slice(5)}-${ym.slice(0, 4)}.xlsx`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast('Excel file exported.');
}

// ---------- suggestions ----------
const patientItems = () => {
  const seen = new Map(); reg.recentPatients().forEach(p => seen.set(normName(p.value), { value: p.value, sub: `Register \u00b7 ${p.sub}` }));
  const done = new Set(); all().sort((a, b) => (b.startDate < a.startDate ? -1 : 1)).forEach(e => { const k = normName(e.patientName); if (done.has(k)) return; done.add(k); seen.set(k, { value: e.patientName, sub: `${e.dose} mg \u00d7 ${e.freq} \u00b7 ${e.diagnosis}` }); });
  return [...seen.values()];
};
const DEFAULT_DX = ['Pneumonia', 'Severe pneumonia', 'Community-acquired pneumonia', 'Hospital-acquired pneumonia', 'Ventilator-associated pneumonia', 'Aspiration pneumonia', 'Sepsis', 'Septic shock', 'Neutropenic fever', 'Meningitis', 'Urinary tract infection', 'Pyelonephritis', 'Intra-abdominal infection', 'Peritonitis', 'Surgical site infection', 'Diabetic foot infection', 'Cellulitis', 'Osteomyelitis', 'Infective bronchiectasis', 'Bullet injury', 'Burn infection', 'Febrile neutropenia'];
const dxItems = () => { const seen = new Set(); const out = []; [...all().sort((a, b) => (b.startDate < a.startDate ? -1 : 1)).map(e => e.diagnosis), ...DEFAULT_DX].forEach(d => { const k = d.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(d); } }); return out; };

// ---------- public ----------
export async function openSupply() {
  if (!isAdmin() || !auth.currentUser) return;
  if (!$('sp_month').value) $('sp_month').value = localDateStr().slice(0, 7);
  fillWards(); syncRegBox(); syncRegDate();
  render();
  try { await ensureMonth($('sp_month').value); } catch (e) { toast('Could not load the entries.', false); }
  render();
}
export function resetSupply() { if ($('spSearch')) $('spSearch').value = ''; entries.clear(); loadedMonths.clear(); loadedFloor = null; if ($('spForm')) { resetForm(); $('sp_month').value = ''; $('spList').innerHTML = ''; } }

export function initSupply() {
  if (!$('spForm')) return;
  document.querySelectorAll('#view-supply .quick button, #spAgeUnit button, #spVial button, #spHolAdd').forEach(b => { b.tabIndex = -1; });
  wireNameField($('sp_patient')); wireNameField($('sr_doctor'));
  $('srSampleBlock').innerHTML = reg.sampleHtml('sr'); reg.bindSample('sr');
  createCombo($('sr_doctor'), $('srDoctorList'), { getItems: reg.doctorChoices, emptyText: 'New name. It will be added to the list when you save.' });
  $('sp_reg').checked = store.get(LS.reg, '0') === '1';
  $('sp_reg').addEventListener('change', () => { store.set(LS.reg, $('sp_reg').checked ? '1' : '0'); syncRegBox(); });
  $('sr_date').addEventListener('input', () => { srDateTouched = true; dateHint('sr_date', 'srDateHint'); });
  $('sp_hol').addEventListener('input', () => dateHint('sp_hol', 'spHolHint'));
  $('sp_hol').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('spHolAdd').click(); } });
  $('sp_date').addEventListener('input', syncRegDate);
  wireNameField($('pe_name')); latinKeys($('pe_dx')); $('spPatientForm').addEventListener('submit', savePatient);
  $('peCancel').addEventListener('click', async () => { if (peVals() !== peSnap && !(await confirmBox('Discard changes', 'Close without saving the changes to this patient?', { okText: 'Discard', cancelText: 'Keep editing' }))) return; hideModal('spPatientModal'); });
  // Typed dates can also be stepped with the keyboard: Up/Down one day, Shift+Up/Down one week, PageUp/PageDown one month.
  ['sp_date', 'sp_hol', 'sr_date'].forEach(id => { const el = $(id); if (!el) return; el.addEventListener('keydown', (e) => {
    const k = e.key; if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(k)) return; e.preventDefault();
    const cur = isoOf(id) || localDateStr(); const up = k === 'ArrowUp' || k === 'PageUp'; let next;
    if (k.startsWith('Page')) { const d = parseDate(cur); const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + (up ? 1 : -1)); const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); d.setDate(Math.min(day, last)); next = fmtISO(d); }
    else next = addDaysISO(cur, (e.shiftKey ? 7 : 1) * (up ? 1 : -1));
    setDate(id, next); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
  }); });
  let spT; $('spSearch').addEventListener('input', () => { clearTimeout(spT); spT = setTimeout(render, 150); });
  $('sp_date').addEventListener('change', () => { const d = isoOf('sp_date'); if (d) store.set(LS.date, d); });
  ['sp_date', 'sr_date'].forEach(id => $(id).addEventListener('blur', () => { const iso = isoOf(id); if (iso) setDate(id, iso); recalc(); }));
  $('sp_circle').value = store.get(LS.circle, 'البصرة'); $('sp_hosp').value = store.get(LS.hosp, 'الموانئ التعليمي');
  vial = Number(store.get(LS.vial, '1000')) === 500 ? 500 : 1000; setSeg('spVial', vial);
  createCombo($('sp_patient'), $('spPatientList'), { getItems: patientItems, minChars: 1, limit: 6, emptyText: 'New patient.', onPick: pickPatient });
  createCombo($('sp_dx'), $('spDxList'), { getItems: dxItems, minChars: 0, limit: 8, emptyText: 'New diagnosis.', latin: true });
  $('spSex').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; sex = b.dataset.v; setSeg('spSex', sex); setFieldError('sp_sex', ''); });
  $('sp_age').addEventListener('input', () => { const m = /^(\d+(?:\.\d+)?)([mdy])$/i.exec($('sp_age').value.trim()); if (m) { unit = { m: 'months', d: 'days', y: 'years' }[m[2].toLowerCase()]; setSeg('spAgeUnit', unit); $('sp_age').value = m[1]; } });
  $('spSex').addEventListener('keydown', (e) => { const k = e.key.toLowerCase(); if (k !== 'm' && k !== 'f') return; e.preventDefault(); sex = k.toUpperCase(); setSeg('spSex', sex); setFieldError('sp_sex', ''); $('sp_age').focus(); });
  $('spAgeUnit').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; unit = b.dataset.v; setSeg('spAgeUnit', unit); });
  $('spVial').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; vial = Number(b.dataset.v); store.set(LS.vial, vial); setSeg('spVial', vial); recalc(); });
  document.querySelectorAll('#view-supply .quick').forEach(q => q.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; $(q.dataset.for).value = b.dataset.v; setFieldError(q.dataset.for, ''); recalc(); }));
  ['sp_dose', 'sp_freq', 'sp_days', 'sp_date', 'sp_thu'].forEach(id => $(id).addEventListener('input', recalc));
  $('sp_sens').addEventListener('change', () => { $('spSensLbl').textContent = $('sp_sens').checked ? 'Yes' : 'No'; });
  $('spHolAdd').addEventListener('click', () => { const d = isoOf('sp_hol'); if (!d) { $('spHolHint').textContent = 'Not a valid date'; return; } if (!holidays.includes(d)) holidays = [...holidays, d].sort(); $('sp_hol').value = ''; $('spHolHint').textContent = ''; recalc(); });
  $('spHolChips').addEventListener('click', (e) => { const b = e.target.closest('button[data-d]'); if (!b) return; holidays = holidays.filter(d => d !== b.dataset.d); recalc(); });
  const order = ['sp_patient', 'sp_age', 'sp_dx', 'sp_dose', 'sp_freq', 'sp_date', 'sp_days'];
  order.forEach((id, i) => $(id).addEventListener('keydown', (e) => { if (e.key !== 'Enter' || e.defaultPrevented) return; e.preventDefault(); if (i < order.length - 1) $(order[i + 1]).focus(); else save(false); }));
  $('spForm').addEventListener('submit', (e) => { e.preventDefault(); save(false); });
  $('spSaveNext').addEventListener('click', () => save(true));
  $('spCancelEdit').addEventListener('click', () => resetForm());
  $('sp_month').addEventListener('change', async () => { render(); try { await ensureMonth($('sp_month').value); } catch (e) { toast('Could not load this month.', false); } render(); });
  $('spExport').addEventListener('click', exportMonth); $('spShare').addEventListener('click', shareNoForm);
  $('spList').addEventListener('change', (e) => { const c = e.target.closest('input[data-nf]'); if (c) setNoForm(c.dataset.nf, c.checked); });
  $('spList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]'); if (!b) return; const en = entries.get(b.dataset.id); if (!en) return;
    if (b.dataset.act === 'del') remove(en.id);
    else if (b.dataset.act === 'patient') editPatient(en);
    else if (b.dataset.act === 'edit') { resetForm(); editingId = en.id; fillFrom(en, { forEdit: true }); $('spFormTitle').textContent = 'Edit entry'; $('spSaveLbl').textContent = 'Update entry'; $('spCancelEdit').classList.remove('d-none'); $('spSaveNext').classList.add('d-none'); syncRegBox(); recalc(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    else if (b.dataset.act === 'next') { resetForm(); pickPatient(en.patientName); window.scrollTo({ top: 0, behavior: 'smooth' }); }
  });
  resetForm();
}

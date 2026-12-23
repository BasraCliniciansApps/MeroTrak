// Data layer: live listeners (recent window + pending), range fetches for statistics, settings, writes.
import { F, db, ordersCol, settingsRef } from './fb.js';
import { DEFAULT_WARDS } from './legacy.js';
import { addDays, toMs, setDoctorAliases } from './analytics.js';
import { localDateStr, DEFAULT_ORGANISMS } from './config.js';

const handlers = {};
export const on = (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); };
const emit = (ev, ...a) => (handlers[ev] || []).forEach(f => { try { f(...a); } catch (e) { console.error(e); } });

export const WINDOW_DAYS = 14; // recent history kept live (must exceed the duplicate window); older data is fetched on demand
export const settings = { wards: [...DEFAULT_WARDS], physicians: [], organisms: [...DEFAULT_ORGANISMS], doctorAliases: {}, dupDays: 2, labWarnH: 6, labCritH: 24 };
export const state = { pending: false, ordersReady: false, settingsReady: false, windowStart: '' };

const win = new Map(), pend = new Map(), extra = new Map();
let unsubs = [];
const rangeCache = new Map(); const fetched = new Set();

const toDoc = (d) => ({ id: d.id, ...d.data() });
export const isCounted = (o) => !o.isDeleted && !o.isSmartForm;           // statistics: archived stay counted
export const isListed = (o) => isCounted(o) && !o.isArchived;              // register / lab list: archived hidden

export function allOrders() {
  const m = new Map([...extra, ...pend, ...win]);
  const t = (o) => toMs(o.createdAt) || (o.orderDate ? Date.parse(o.orderDate) : 0) || 0;
  return [...m.values()].sort((a, b) => t(b) - t(a));
}

export function startData({ lab = false } = {}) {
  stopData();
  state.windowStart = addDays(localDateStr(), -WINDOW_DAYS);
  unsubs.push(F.onSnapshot(settingsRef, (snap) => {
    const d = snap.exists() ? snap.data() : {};
    settings.wards = Array.isArray(d.wards) && d.wards.length ? d.wards : [...DEFAULT_WARDS];
    settings.physicians = Array.isArray(d.physicians) ? [...d.physicians].sort((a, b) => a.localeCompare(b, 'ar')) : [];
    settings.organisms = Array.isArray(d.organisms) && d.organisms.length ? d.organisms.filter(x => typeof x === 'string') : [...DEFAULT_ORGANISMS];
    settings.doctorAliases = d.doctorAliases && typeof d.doctorAliases === 'object' ? { ...d.doctorAliases } : {}; setDoctorAliases(settings.doctorAliases);
    settings.dupDays = Number.isFinite(d.dupDays) ? d.dupDays : 2;
    settings.labWarnH = Number.isFinite(d.labWarnH) ? d.labWarnH : 6; settings.labCritH = Number.isFinite(d.labCritH) ? d.labCritH : 24;
    state.settingsReady = true; emit('settings');
  }, (e) => emit('error', 'settings', e)));
  unsubs.push(F.onSnapshot(F.query(ordersCol, F.where('orderDate', '>=', state.windowStart)), { includeMetadataChanges: true }, (snap) => {
    win.clear(); snap.forEach(d => win.set(d.id, toDoc(d))); state.ordersReady = true; state.pending = !!(snap.metadata && snap.metadata.hasPendingWrites); emit('orders');
  }, (e) => emit('error', 'orders', e)));
  if (lab) unsubs.push(F.onSnapshot(F.query(ordersCol, F.where('status', '==', 'pending')), (snap) => {
    pend.clear(); snap.forEach(d => pend.set(d.id, toDoc(d))); emit('orders');
  }, (e) => emit('error', 'orders', e)));
}

export function stopData() {
  unsubs.forEach(u => u()); unsubs = []; win.clear(); pend.clear(); extra.clear(); rangeCache.clear(); fetched.clear();
  state.ordersReady = false; state.settingsReady = false;
}

// Fetch a date range once (used by statistics and exports).
export async function fetchRange(start, end, { force = false } = {}) {
  const key = `${start}|${end}`;
  if (!force && rangeCache.has(key) && Date.now() - rangeCache.get(key).t < 60000) return rangeCache.get(key).docs;
  const snap = await F.getDocs(F.query(ordersCol, F.where('orderDate', '>=', start), F.where('orderDate', '<=', end)));
  const docs = []; snap.forEach(d => docs.push(toDoc(d)));
  rangeCache.set(key, { t: Date.now(), docs }); return docs;
}

export async function fetchAll() { const snap = await F.getDocs(F.query(ordersCol)); const docs = []; snap.forEach(x => docs.push(toDoc(x))); return docs; }

// Make sure the register can show records older than the live window.
export async function ensureRange(from, to) {
  if (!from || from >= state.windowStart) return;
  const end = to && to < state.windowStart ? to : addDays(state.windowStart, -1);
  const key = `${from}|${end}`; if (fetched.has(key)) return;
  const docs = await fetchRange(from, end); docs.forEach(o => extra.set(o.id, o)); fetched.add(key); emit('orders');
}

export const saveSettings = (patch) => F.setDoc(settingsRef, patch, { merge: true });
// Change one list in settings from a fresh read, so two administrators editing at once do not overwrite each other.
export async function mutateList(field, fn) {
  let cur = [];
  try { const snap = await F.getDoc(settingsRef); const v = snap.exists() ? snap.data()[field] : null; cur = Array.isArray(v) && (v.length || field !== 'wards') ? v : (field === 'wards' ? [...settings.wards] : []); }
  catch (e) { cur = [...settings[field]]; }
  const next = fn([...cur]); return F.setDoc(settingsRef, { [field]: next }, { merge: true });
}
// Remember an organism typed under "Other" so it appears as a choice next time.
export async function addOrganism(name) {
  let cur = [...settings.organisms];
  try { const snap = await F.getDoc(settingsRef); if (snap.exists() && Array.isArray(snap.data().organisms) && snap.data().organisms.length) cur = snap.data().organisms.filter(x => typeof x === 'string'); } catch (e) {}
  if (cur.some(x => x.toLowerCase() === name.toLowerCase())) return false;
  await F.updateDoc(settingsRef, { organisms: [...cur, name] }); return true;
}
// Merge a spelling variant into the correct physician name. Records are untouched; statistics read the alias map.
export async function mergeDoctor(from, to) {
  let list = [...settings.physicians], al = { ...settings.doctorAliases };
  try { const snap = await F.getDoc(settingsRef); if (snap.exists()) { const d = snap.data(); list = Array.isArray(d.physicians) ? [...d.physicians] : list; al = d.doctorAliases && typeof d.doctorAliases === 'object' ? { ...d.doctorAliases } : al; } } catch (e) {}
  Object.keys(al).forEach(k => { if (al[k] === from) al[k] = to; });
  al[from] = to; delete al[to];
  if (!list.includes(to)) list.push(to);
  list = list.filter(n => n !== from).sort((a, b) => a.localeCompare(b, 'ar'));
  return F.updateDoc(settingsRef, { physicians: list, doctorAliases: al });
}
export async function undoMerge(from) {
  let list = [...settings.physicians], al = { ...settings.doctorAliases };
  try { const snap = await F.getDoc(settingsRef); if (snap.exists()) { const d = snap.data(); list = Array.isArray(d.physicians) ? [...d.physicians] : list; al = d.doctorAliases && typeof d.doctorAliases === 'object' ? { ...d.doctorAliases } : al; } } catch (e) {}
  delete al[from]; if (!list.includes(from)) list.push(from); list.sort((a, b) => a.localeCompare(b, 'ar'));
  return F.updateDoc(settingsRef, { physicians: list, doctorAliases: al });
}
export const updateOrder = (id, patch) => F.updateDoc(F.doc(db, 'meropenem_orders', id), patch);
// The id is chosen by the caller so that a retry of the same submission can never create a second record.
export async function createOrder(d, id) {
  const ref = F.doc(db, 'meropenem_orders', id);
  try { await F.setDoc(ref, { ...d, createdAt: F.serverTimestamp() }); }
  catch (e) {
    if (e && e.code === 'permission-denied') { // a retry of a write that already succeeded looks like a forbidden update
      const snap = await F.getDoc(ref).catch(() => null);
      if (snap && snap.exists() && snap.data().submitterUid === d.submitterUid) return id;
    }
    throw e;
  }
  return id;
}
// Laboratory status change plus an immutable history entry, written together.
export async function labUpdate(id, patch, event) {
  const batch = F.writeBatch(db);
  batch.update(F.doc(db, 'meropenem_orders', id), patch);
  batch.set(F.doc(db, 'meropenem_orders', id, 'events', autoId()), { ...event, at: F.serverTimestamp() });
  await batch.commit();
}
export async function addNote(id, text, byUid, byName) {
  const batch = F.writeBatch(db);
  batch.set(F.doc(db, 'meropenem_orders', id, 'comments', autoId()), { text, byUid, byName, at: F.serverTimestamp() });
  batch.update(F.doc(db, 'meropenem_orders', id), { lastNoteAt: F.serverTimestamp() });
  await batch.commit();
}
async function subList(id, name) {
  const snap = await F.getDocs(F.collection(db, 'meropenem_orders', id, name)); const out = []; snap.forEach(d => out.push({ id: d.id, ...d.data() }));
  return out.sort((a, b) => (toMs(a.at) || 0) - (toMs(b.at) || 0));
}
export const listEvents = (id) => subList(id, 'events');
export const listNotes = (id) => subList(id, 'comments');
export const autoId = () => { const c = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'; const a = new Uint8Array(20); crypto.getRandomValues(a); return [...a].map(x => c[x % c.length]).join(''); };
export async function archiveMany(ids) {
  for (let i = 0; i < ids.length; i += 450) {
    const batch = F.writeBatch(db);
    ids.slice(i, i + 450).forEach(id => batch.update(F.doc(db, 'meropenem_orders', id), { isArchived: true, archivedAt: F.serverTimestamp() }));
    await batch.commit();
  }
}
// Patch a locally cached copy so extra/old rows reflect writes immediately.
export function patchLocal(id, patch) { [win, pend, extra].forEach(m => { if (m.has(id)) m.set(id, { ...m.get(id), ...patch }); }); emit('orders'); }

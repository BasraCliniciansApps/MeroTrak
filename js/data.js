// Data layer: live listeners (recent window + pending), range fetches for statistics, settings, writes.
import { F, db, ordersCol, settingsRef } from './fb.js';
import { DEFAULT_WARDS } from './legacy.js';
import { addDays, toMs } from './analytics.js';
import { localDateStr } from './config.js';

const handlers = {};
export const on = (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); };
const emit = (ev, ...a) => (handlers[ev] || []).forEach(f => { try { f(...a); } catch (e) { console.error(e); } });

export const WINDOW_DAYS = 60; // recent history kept live; older data is fetched on demand
export const settings = { wards: [...DEFAULT_WARDS], physicians: [], dupDays: 2 };
export const state = { ordersReady: false, settingsReady: false, windowStart: '' };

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
    settings.physicians = Array.isArray(d.physicians) ? d.physicians : [];
    settings.dupDays = Number.isFinite(d.dupDays) ? d.dupDays : 2;
    state.settingsReady = true; emit('settings');
  }, (e) => emit('error', 'settings', e)));
  unsubs.push(F.onSnapshot(F.query(ordersCol, F.where('orderDate', '>=', state.windowStart)), (snap) => {
    win.clear(); snap.forEach(d => win.set(d.id, toDoc(d))); state.ordersReady = true; emit('orders');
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
export const updateOrder = (id, patch) => F.updateDoc(F.doc(db, 'meropenem_orders', id), patch);
export const createOrder = (data) => F.addDoc(ordersCol, { ...data, createdAt: F.serverTimestamp() });
export async function archiveMany(ids) {
  for (let i = 0; i < ids.length; i += 450) {
    const batch = F.writeBatch(db);
    ids.slice(i, i + 450).forEach(id => batch.update(F.doc(db, 'meropenem_orders', id), { isArchived: true, archivedAt: F.serverTimestamp() }));
    await batch.commit();
  }
}
// Patch a locally cached copy so extra/old rows reflect writes immediately.
export function patchLocal(id, patch) { [win, pend, extra].forEach(m => { if (m.has(id)) m.set(id, { ...m.get(id), ...patch }); }); emit('orders'); }

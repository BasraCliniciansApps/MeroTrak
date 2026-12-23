import { persistent } from './fb.js';
import { normName, NAME_STRIP_RE, NAME_ERROR, isValidName, cleanName, NAME_MIN_LETTERS, esc } from './config.js';
// Search ignores hamza, yaa/alif-maqsura, taa marbuta, diacritics and letter case, so أحمد finds احمد.
const fold = (v) => normName(String(v || '')).toLowerCase();

const $ = (id) => document.getElementById(id);
export { $ };

// ---------- progress ----------
let busy = 0;
export function progress(on) { busy = Math.max(0, busy + (on ? 1 : -1)); $('progress').classList.toggle('on', busy > 0); }
export async function withProgress(fn) { progress(true); try { return await fn(); } finally { progress(false); } }
// Resolves to the promise's value, or to the string 'timeout' if it has not settled in time (the promise keeps running).
// With the on-device cache a write is already stored locally when it is issued, so waiting long for the server only
// delays the person. Offline it gives up almost at once; the write keeps running and is sent when the connection returns.
export const withTimeout = (p, ms = 10000) => { const t = persistent ? (navigator.onLine ? Math.min(ms, 3000) : 300) : ms; return Promise.race([p, new Promise(res => setTimeout(() => res('timeout'), t))]); };
// Same idea for writes that are simply awaited: resolves to 'queued' when the server has not answered in time.
export const localFirst = (p, ms = 2500) => {
  if (!persistent) return p;
  let queued = false; const watch = Promise.resolve(p).catch((e) => { if (queued) toast('A change saved offline was rejected by the server. Check your permissions.', false); throw e; });
  return Promise.race([watch, new Promise(res => setTimeout(() => { queued = true; watch.catch(() => {}); res('queued'); }, navigator.onLine ? ms : 250))]);
};
export function setBusy(btn, on, label) {
  if (!btn) return;
  if (on) { btn.dataset.html = btn.innerHTML; btn.classList.add('is-busy'); btn.disabled = true; btn.innerHTML = `<span class="spinner-border" aria-hidden="true"></span>${esc(label || 'Please wait')}`; }
  else { btn.classList.remove('is-busy'); btn.disabled = false; if (btn.dataset.html) btn.innerHTML = btn.dataset.html; }
}

// ---------- toast ----------
export function toast(text, ok = true) {
  const el = document.createElement('div'); el.className = `toast-ui ${ok ? 'ok' : 'err'}`;
  el.innerHTML = `<i class="bi ${ok ? 'bi-check-circle-fill' : 'bi-exclamation-circle-fill'}"></i><span>${esc(text)}</span>`;
  $('toastHost').appendChild(el); setTimeout(() => el.remove(), 3200);
}

// ---------- modals ----------
export const modal = (id) => bootstrap.Modal.getOrCreateInstance($(id));
export function hideModal(id) {
  return new Promise(resolve => {
    const el = $(id);
    if (!el.classList.contains('show')) return resolve();
    el.addEventListener('hidden.bs.modal', () => resolve(), { once: true });
    modal(id).hide();
  });
}
export function showModal(id) { return new Promise(resolve => { const el = $(id); if (el.classList.contains('show')) return resolve(); el.addEventListener('shown.bs.modal', () => resolve(), { once: true }); modal(id).show(); }); }
// Run fn while another modal is temporarily hidden (avoids stacked-modal glitches), then reopen it.
export async function over(modalId, fn) { await hideModal(modalId); try { return await fn(); } finally { await showModal(modalId); } }

// ---------- dialogs ----------
let queue = Promise.resolve();
function dialog(opts) {
  const run = () => new Promise(async (resolve) => {
    const o = { icon: 'bi-info-circle-fill', tone: 'text-primary', okText: 'OK', cancelText: 'Cancel', cancel: true, input: null, okClass: 'btn-primary', ...opts };
    $('dlgIcon').innerHTML = `<i class="bi ${o.icon} ${o.tone}"></i>`;
    $('dlgTitle').textContent = o.title; $('dlgText').textContent = o.text || '';
    const inp = $('dlgInput'); inp.classList.toggle('d-none', !o.input); inp.type = o.input || 'text'; inp.value = '';
    const ok = $('dlgOk'), cancel = $('dlgCancel');
    ok.textContent = o.okText; ok.className = `btn flex-fill ${o.okClass}`; cancel.textContent = o.cancelText; cancel.classList.toggle('d-none', !o.cancel);
    const finish = async (val) => { ok.onclick = cancel.onclick = inp.onkeydown = null; await hideModal('dlg'); resolve(val); };
    ok.onclick = () => finish({ ok: true, value: inp.value }); cancel.onclick = () => finish({ ok: false, value: null });
    inp.onkeydown = (e) => { if (e.key === 'Enter') ok.click(); };
    await showModal('dlg'); if (o.input) inp.focus(); else ok.focus();
  });
  const p = queue.then(run); queue = p.catch(() => {}); return p;
}
export const alertBox = (title, text, ok = true) => dialog({ title, text, cancel: false, icon: ok ? 'bi-check-circle-fill' : 'bi-x-circle-fill', tone: ok ? 'text-success' : 'text-danger', okClass: ok ? 'btn-primary' : 'btn-danger' });
export const confirmBox = async (title, text, { danger = false, okText = 'Confirm', cancelText = 'Cancel' } = {}) => (await dialog({ title, text, okText, cancelText, icon: 'bi-question-circle-fill', tone: danger ? 'text-danger' : 'text-primary', okClass: danger ? 'btn-danger' : 'btn-primary' })).ok;
export const promptBox = async (title, text, type = 'password') => { const r = await dialog({ title, text, input: type, icon: 'bi-shield-lock-fill', okText: 'Continue' }); return r.ok ? r.value : null; };

// ---------- Arabic-only name fields ----------
export function setFieldError(inputOrId, msg) {
  const id = typeof inputOrId === 'string' ? inputOrId : inputOrId.id;
  const el = document.querySelector(`[data-error-for="${id}"]`); const inp = $(id);
  if (el) el.textContent = msg || '';
  if (inp) { inp.classList.toggle('is-invalid', !!msg); if (msg) inp.setAttribute('aria-invalid', 'true'); else inp.removeAttribute('aria-invalid'); }
}
export function wireNameField(input) {
  if (input.dataset.wired) return; input.dataset.wired = '1';
  input.addEventListener('input', () => {
    const raw = input.value; const caret = input.selectionStart;
    let v = raw.replace(NAME_STRIP_RE, '').replace(/ {2,}/g, ' ');
    if (v !== raw) { const removed = raw.length - v.length; input.value = v; try { input.setSelectionRange(Math.max(0, caret - removed), Math.max(0, caret - removed)); } catch (e) {} setFieldError(input, NAME_ERROR); }
    else setFieldError(input, '');
  });
}
export function validateName(input, { required = true, label = 'Name' } = {}) {
  const v = cleanName(input.value); input.value = v;
  if (!v) { if (!required) { setFieldError(input, ''); return true; } setFieldError(input, `${label} is required.`); return false; }
  if (!isValidName(v)) { setFieldError(input, v.length < NAME_MIN_LETTERS ? `${label} is too short.` : NAME_ERROR); return false; }
  setFieldError(input, ''); return true;
}

// ---------- combobox (searchable single select) ----------
// Items are strings or { value, sub } (sub is a small secondary line, e.g. ward and date).
// Arabic keyboard layout -> the Latin key on the same physical key, so typing in an English field with the
// Arabic layout still produces English letters (س -> s).
const AR_KEYS = { 'ض': 'q', 'ص': 'w', 'ث': 'e', 'ق': 'r', 'ف': 't', 'غ': 'y', 'ع': 'u', 'ه': 'i', 'خ': 'o', 'ح': 'p', 'ج': '[', 'د': ']', 'ش': 'a', 'س': 's', 'ي': 'd', 'ب': 'f', 'ل': 'g', 'ا': 'h', 'ت': 'j', 'ن': 'k', 'م': 'l', 'ك': ';', 'ط': "'", 'ئ': 'z', 'ء': 'x', 'ؤ': 'c', 'ر': 'v', 'ى': 'n', 'ة': 'm', 'و': ',', 'ز': '.', 'ظ': '/', 'أ': 'H', 'إ': 'H', 'آ': 'H' };
export function latinKeys(input) {
  input.addEventListener('input', () => {
    const v = input.value; if (!/[\u0600-\u06FF]/.test(v)) return;
    const pos = input.selectionStart; const out = v.replace(/لا/g, 'b').replace(/[\u0600-\u06FF]/g, ch => AR_KEYS[ch] || '');
    input.value = out; try { input.setSelectionRange(Math.min(pos, out.length), Math.min(pos, out.length)); } catch (e) {}
  });
}
export function createCombo(input, listEl, { getItems, emptyText = 'No matching entry.', minChars = 0, limit = Infinity, onPick = null, latin = false }) {
  let hl = -1; let shown = [];
  if (latin) latinKeys(input);
  const close = () => { listEl.classList.add('d-none'); input.setAttribute('aria-expanded', 'false'); hl = -1; };
  const render = () => {
    const items = getItems().map(i => typeof i === 'string' ? { value: i } : i); if (!items.length) return close();
    const q = cleanName(input.value); if (q.length < minChars) return close();
    const fq = fold(q);
    shown = items.filter(n => !q || fold(n.value).includes(fq)).slice(0, limit);
    if (!shown.length && minChars) return close();
    listEl.innerHTML = shown.length ? shown.map((n, i) => `<button type="button" class="combo-item" role="option" data-i="${i}"><span>${esc(n.value)}</span>${n.sub ? `<small>${esc(n.sub)}</small>` : ''}</button>`).join('') : `<div class="combo-empty">${esc(emptyText)}</div>`;
    listEl.classList.remove('d-none'); input.setAttribute('aria-expanded', 'true');
  };
  const pick = (name) => { input.value = name; input.dispatchEvent(new Event('input', { bubbles: true })); close(); input.dispatchEvent(new Event('change', { bubbles: true })); if (onPick) onPick(name); };
  input.addEventListener('focus', render); input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    const btns = [...listEl.querySelectorAll('.combo-item')];
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown' && btns.length) { e.preventDefault(); hl = (hl + 1) % btns.length; }
    else if (e.key === 'ArrowUp' && btns.length) { e.preventDefault(); hl = (hl - 1 + btns.length) % btns.length; }
    else if (e.key === 'Enter' && hl >= 0 && btns[hl]) { e.preventDefault(); pick(shown[hl].value); return; }
    btns.forEach((b, i) => b.classList.toggle('hl', i === hl));
  });
  listEl.addEventListener('mousedown', (e) => { const b = e.target.closest('.combo-item'); if (b) { e.preventDefault(); pick(shown[+b.dataset.i].value); } });
  document.addEventListener('click', (e) => { if (!listEl.parentElement.contains(e.target)) close(); });
  return { close };
}

// ---------- multi-select dropdown with a checkbox per item ----------
export function createMultiSelect(host, { noun = 'items', searchable = true, onChange = () => {} } = {}) {
  let items = []; let sel = new Set(); const uid = 'ms' + Math.random().toString(36).slice(2, 7);
  host.classList.add('ms');
  host.innerHTML = `<button type="button" class="ms-btn" aria-haspopup="listbox" aria-expanded="false"><span></span><i class="bi bi-chevron-down"></i></button><div class="ms-panel d-none" role="listbox" aria-multiselectable="true"></div>`;
  const btn = host.querySelector('.ms-btn'), panel = host.querySelector('.ms-panel'); let q = '';
  const label = () => { const n = sel.size; if (!n) return `All ${noun}`; if (n === 1) return (items.find(i => i.value === [...sel][0]) || {}).label || '1 selected'; return `${n} selected`; };
  const paint = () => btn.firstElementChild.textContent = label();
  const renderPanel = () => {
    const shown = items.filter(i => !q || fold(i.label).includes(fold(q)));
    panel.innerHTML = `<div class="ms-tools">${searchable ? '<input type="search" class="form-control" placeholder="Search" aria-label="Search">' : ''}<button type="button" data-a="all">Select all</button><button type="button" data-a="none">Clear</button></div>` +
      (shown.map((i, k) => `<label class="ms-opt"><input type="checkbox" value="${esc(i.value)}" ${sel.has(i.value) ? 'checked' : ''}><span>${esc(i.label)}</span></label>`).join('') || '<div class="combo-empty">Nothing to select.</div>');
    const s = panel.querySelector('input[type=search]'); if (s) { s.value = q; s.oninput = () => { q = s.value; const pos = s.selectionStart; renderPanel(); const ns = panel.querySelector('input[type=search]'); ns.focus(); ns.setSelectionRange(pos, pos); }; }
  };
  const toggle = (open) => { host.classList.toggle('open', open); panel.classList.toggle('d-none', !open); btn.setAttribute('aria-expanded', String(open)); if (open) { q = ''; renderPanel(); } };
  btn.onclick = () => toggle(panel.classList.contains('d-none'));
  panel.addEventListener('change', (e) => { const c = e.target; if (c.type !== 'checkbox') return; c.checked ? sel.add(c.value) : sel.delete(c.value); paint(); onChange(new Set(sel)); });
  panel.addEventListener('click', (e) => { const a = e.target.dataset && e.target.dataset.a; if (!a) return; sel = a === 'all' ? new Set(items.filter(i => !q || fold(i.label).includes(fold(q))).map(i => i.value)) : new Set(); renderPanel(); paint(); onChange(new Set(sel)); });
  document.addEventListener('click', (e) => { if (!host.contains(e.target)) toggle(false); });
  host.addEventListener('keydown', (e) => { if (e.key === 'Escape') { toggle(false); btn.focus(); } });
  paint();
  return {
    setItems(list) { items = list; sel = new Set([...sel].filter(v => list.some(i => i.value === v))); paint(); if (!panel.classList.contains('d-none')) renderPanel(); },
    getSelected: () => new Set(sel), clear() { sel = new Set(); paint(); }, setSelected(vals) { sel = new Set(vals); paint(); }
  };
}

// Share plain text through the phone's share sheet; fall back to the clipboard, then to a dialog.
export async function shareText(text) {
  try { if (navigator.share) { await navigator.share({ text }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text); toast('Copied to the clipboard.'); } catch (e) { await alertBox('Summary', text); }
}

// ---------- misc ----------
export function skeletons(n, cls = 'skeleton-card') { return Array.from({ length: n }, () => `<div class="skeleton ${cls}"></div>`).join(''); }
export const emptyState = (icon, text) => `<div class="empty-state"><i class="bi ${icon}"></i><p>${esc(text)}</p></div>`;
export function download(filename, text, mime = 'text/csv;charset=utf-8;') {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}

import { hasPerm, initAuth, session } from './auth.js';
import * as data from './data.js';
import { initOrders, renderList, renderLab, refreshLists } from './orders.js';
import { initStats, refreshStats, statsRange } from './stats.js';
import { initExport, openExport } from './export.js';
import { initUsers } from './users.js';
import { initSettings, applyPermVisibility } from './settings.js';
import { stopUsers } from './users.js';
import { $, modal, toast } from './ui.js';

// Launch splash: stays at least MIN ms (so the animation plays), then fades once the sign-in state is known.
const SPLASH_MIN = 3000; const t0 = performance.now(); let splashDone = false;
function hideSplash() {
  if (splashDone) return; splashDone = true;
  const el = $('splash'); const wait = Math.max(0, SPLASH_MIN - (performance.now() - t0));
  setTimeout(() => { el.classList.add('hide'); setTimeout(() => el.remove(), 600); }, wait);
}
setTimeout(hideSplash, 8000); // failsafe if sign-in never resolves

const TABS = ['orders', 'lab', 'stats'];
let activeTab = 'orders';

function showTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${tab}`));
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  window.scrollTo({ top: 0 });
  if (tab === 'stats') refreshStats(); if (tab === 'lab') renderLab();
}

function onSignedIn() {
  hideSplash();
  applyPermVisibility(document);
  data.startData({ lab: hasPerm('lab') });
  const first = TABS.find(t => hasPerm(t === 'orders' ? 'orders' : t));
  if (first) showTab(first); else { document.querySelectorAll('.view').forEach(v => v.classList.remove('active')); }
  renderList(); renderLab(); refreshLists();
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (!standalone && !localStorage.getItem('merotrak_install_shown')) setTimeout(() => { modal('installModal').show(); localStorage.setItem('merotrak_install_shown', '1'); }, 2500);
}

function onSignedOut() {
  hideSplash();
  data.stopData(); stopUsers();
  document.querySelectorAll('.modal.show').forEach(m => bootstrap.Modal.getInstance(m)?.hide());
  $('ordersList').innerHTML = ''; $('labList').innerHTML = ''; $('statsBody').classList.add('d-none'); $('labBadge').classList.add('d-none');
}

function setNet() {
  const on = navigator.onLine; $('offlineBanner').classList.toggle('d-none', on); $('netPill').classList.toggle('offline', !on); $('netPill').querySelector('.net-text').textContent = on ? 'Online' : 'Offline';
}

function boot() {
  initOrders(); initStats(); initExport(); initUsers(); initSettings();
  document.querySelector('.bottom-nav').addEventListener('click', (e) => { const b = e.target.closest('.nav-btn'); if (b) showTab(b.dataset.tab); });
  $('btnInfo').onclick = () => modal('infoModal').show(); $('btnInstall').onclick = () => modal('installModal').show();
  $('btnExportStats').onclick = () => { const r = statsRange(); openExport(r && r.start, r && r.end); };
  data.on('error', (what, e) => { console.error(what, e); toast(e && e.code === 'permission-denied' ? 'Access denied by the server. Publish the latest Firestore rules.' : 'Live updates were interrupted.', false); });
  window.addEventListener('online', setNet); window.addEventListener('offline', setNet); setNet();
  initAuth({ onSignedIn, onSignedOut });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
boot();

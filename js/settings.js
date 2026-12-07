// Settings modal: wards, physicians, preferences, archive, account.
import { F, settingsRef } from './fb.js';
import { wardLabel, cleanName, isValidName, esc } from './config.js';
import { addDays } from './analytics.js';
import { localDateStr } from './config.js';
import * as data from './data.js';
import { session, hasPerm, isAdmin, changeMyPassword, logout } from './auth.js';
import { startUsers, stopUsers } from './users.js';
import { $, alertBox, confirmBox, over, modal, hideModal, validateName, wireNameField, setFieldError, withProgress, setBusy, toast } from './ui.js';
import { openExport } from './export.js';
import { alertsEnabled, setAlertsEnabled } from './alerts.js';

export function applyPermVisibility(root = document) {
  root.querySelectorAll('[data-perm]').forEach(el => { const k = el.dataset.perm; const ok = k === 'users' ? isAdmin() : hasPerm(k); el.classList.toggle('perm-hidden', !ok); });
}

function renderWards() {
  $('wardsList').innerHTML = data.settings.wards.map((w, i) => `<li><div class="grow"><div class="t">${esc(wardLabel(w))}</div></div><div class="acts"><button class="mini-btn danger" data-i="${i}" aria-label="Remove ward"><i class="bi bi-x-lg"></i></button></div></li>`).join('');
}
function renderDoctors() {
  const q = $('doctorSearch').value.trim(); const list = data.settings.physicians.filter(n => !q || n.includes(q));
  $('doctorsList').innerHTML = list.map(n => `<li><div class="grow"><div class="t rtl">${esc(n)}</div></div><div class="acts"><button class="mini-btn danger" data-n="${esc(n)}" aria-label="Remove physician"><i class="bi bi-x-lg"></i></button></div></li>`).join('');
}

const fillPrefs = () => {
  $('setDupDays').value = String(data.settings.dupDays); $('setLabWarn').value = String(data.settings.labWarnH); $('setLabCrit').value = String(data.settings.labCritH); $('setAlerts').checked = alertsEnabled();
};

export function initSettings() {
  wireNameField($('newDoctor'));
  data.on('settings', () => { renderWards(); renderDoctors(); fillPrefs(); });
  $('btnSettings').onclick = () => {
    applyPermVisibility($('settingsModal')); $('accountName').textContent = session.name || session.email || '';
    if (isAdmin()) startUsers(); renderWards(); renderDoctors(); fillPrefs(); modal('settingsModal').show();
    // Remove legacy plaintext fields once per device (not on every open, which would cost a write and wake every client).
    if (hasPerm('wards') && !localStorage.getItem('merotrak_legacy_clean')) F.updateDoc(settingsRef, { passcode: F.deleteField(), adminPass: F.deleteField(), settingsPass: F.deleteField() }).then(() => localStorage.setItem('merotrak_legacy_clean', '1')).catch(() => {});
  };
  let reopen = false;
  $('setExport').onclick = async () => { await hideModal('settingsModal'); reopen = true; openExport(); };
  $('exportModal').addEventListener('hidden.bs.modal', () => { if (reopen && session.uid) modal('settingsModal').show(); reopen = false; });

  $('addWard').onclick = async () => {
    const v = $('newWard').value.trim(); if (!v) return;
    if (data.settings.wards.some(w => w.toLowerCase() === v.toLowerCase())) return over('settingsModal', () => alertBox('Already listed', 'This ward is already in the list.', false));
    try { await withProgress(() => data.mutateList('wards', (l) => l.some(w => w.toLowerCase() === v.toLowerCase()) ? l : [...l, v])); $('newWard').value = ''; toast('Ward added.'); } catch (e) { toast('Could not save the ward.', false); }
  };
  $('wardsList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-i]'); if (!b) return; const w = data.settings.wards[+b.dataset.i]; if (w === undefined) return;
    await over('settingsModal', async () => {
      if (await confirmBox('Remove ward', `Remove "${wardLabel(w)}" from the list? Existing requests keep their ward.`, { danger: true, okText: 'Remove' })) {
        try { await withProgress(() => data.mutateList('wards', (l) => l.filter(x => x !== w))); toast('Ward removed.'); } catch (err) { toast('Could not save.', false); }
      }
    });
  });

  $('addDoctor').onclick = async () => {
    if (!validateName($('newDoctor'), { label: 'Physician' })) return; const n = cleanName($('newDoctor').value);
    if (data.settings.physicians.includes(n)) return setFieldError('newDoctor', 'This physician is already in the list.');
    try { await withProgress(() => data.mutateList('physicians', (l) => l.includes(n) ? l : [...l, n].sort((a, b) => a.localeCompare(b, 'ar')))); $('newDoctor').value = ''; toast('Physician added.'); } catch (e) { toast('Could not save the physician.', false); }
  };
  $('doctorSearch').addEventListener('input', renderDoctors);
  $('doctorsList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-n]'); if (!b) return; const n = b.dataset.n;
    await over('settingsModal', async () => {
      if (await confirmBox('Remove physician', `Remove ${n} from the list? Existing requests keep the name.`, { danger: true, okText: 'Remove' })) {
        try { await withProgress(() => data.mutateList('physicians', (l) => l.filter(x => x !== n))); toast('Physician removed.'); } catch (err) { toast('Could not save.', false); }
      }
    });
  });
  $('importDoctors').onclick = async () => {
    const btn = $('importDoctors'); setBusy(btn, true, 'Reading records');
    try {
      const docs = await withProgress(() => data.fetchRange(addDays(localDateStr(), -365), localDateStr()));
      const have = new Set(data.settings.physicians); const found = [...new Set(docs.filter(data.isCounted).map(o => cleanName(o.doctorName)).filter(n => n && isValidName(n) && !have.has(n)))];
      if (!found.length) return over('settingsModal', () => alertBox('Nothing to import', 'No new physician names in Arabic letters were found in the last 12 months.'));
      await over('settingsModal', async () => {
        if (await confirmBox('Import physicians', `Add ${found.length} physician name(s) found in recent requests? Review the list afterwards and remove any spelling duplicates.`, { okText: 'Import' })) {
          await withProgress(() => data.mutateList('physicians', (l) => [...new Set([...l, ...found])].sort((a, b) => a.localeCompare(b, 'ar')))); toast(`${found.length} physicians added.`);
        }
      });
    } catch (e) { toast('Could not read records.', false); } finally { setBusy(btn, false); }
  };

  $('setDupDays').onchange = async () => { try { await withProgress(() => data.saveSettings({ dupDays: +$('setDupDays').value })); toast('Preference saved.'); } catch (e) { toast('Could not save.', false); } };
  const saveNum = (id, key) => async () => { try { await withProgress(() => data.saveSettings({ [key]: +$(id).value })); toast('Preference saved.'); } catch (e) { toast('Could not save.', false); } };
  $('setLabWarn').onchange = async () => { if (+$('setLabWarn').value >= +$('setLabCrit').value) { $('setLabCrit').value = String([12, 24, 48, 72].find(v => v > +$('setLabWarn').value)); await saveNum('setLabCrit', 'labCritH')(); } saveNum('setLabWarn', 'labWarnH')(); };
  $('setLabCrit').onchange = async () => { if (+$('setLabCrit').value <= +$('setLabWarn').value) { $('setLabWarn').value = String([2, 4, 6, 12].filter(v => v < +$('setLabCrit').value).pop() || 2); await saveNum('setLabWarn', 'labWarnH')(); } saveNum('setLabCrit', 'labCritH')(); };
  $('setAlerts').onchange = () => { setAlertsEnabled($('setAlerts').checked); toast($('setAlerts').checked ? 'Alerts turned on for this device.' : 'Alerts turned off for this device.'); };
  $('changePass').onclick = async () => { await over('settingsModal', changeMyPassword); };
  $('logoutBtn').onclick = async () => { if (await confirmBox('Sign out', 'Sign out of MeroTrak on this device?', { okText: 'Sign out' })) { await hideModal('settingsModal'); stopUsers(); await logout(); } };
  $('archiveAll').onclick = async () => {
    await over('settingsModal', async () => {
      let ids = [];
      try { ids = (await withProgress(() => data.fetchAll())).filter(o => data.isListed(o)).map(o => o.id); } catch (e) { return alertBox('Could not read records', 'Check the connection and try again.', false); }
      if (!ids.length) return alertBox('Nothing to archive', 'There are no active records to archive.', false);
      if (!(await confirmBox('Archive records', `Archive ${ids.length} active record(s)? They leave the register and laboratory list, and stay counted in statistics.`, { danger: true, okText: 'Archive' }))) return;
      try { await withProgress(() => data.archiveMany(ids)); toast(`${ids.length} records archived.`); } catch (e) { await alertBox('Archive failed', 'Some records could not be archived. You may not have permission.', false); }
    });
  };
}

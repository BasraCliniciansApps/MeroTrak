// User management (administrator only): accounts live in Firebase Auth, access profiles in /roles/{uid}.
import { F, auth, db, getSecondaryAuth } from './fb.js';
import { PERMS, USER_DOMAIN, esc } from './config.js';
import { $, alertBox, confirmBox, over, validateName, setFieldError, wireNameField, withProgress, setBusy, hideModal, showModal, modal, toast } from './ui.js';
import { session, isAdmin } from './auth.js';

let users = []; let unsub = null;
const permSwitches = (prefix, perms) => PERMS.map(([k, label]) => `<div class="form-check form-switch"><label class="form-check-label" for="${prefix}_${k}">${esc(label)}</label><input class="form-check-input" type="checkbox" role="switch" id="${prefix}_${k}" ${perms[k] ? 'checked' : ''}></div>`).join('');
const readPerms = (prefix) => Object.fromEntries(PERMS.map(([k]) => [k, $(`${prefix}_${k}`).checked]));

export function startUsers() {
  if (!isAdmin() || unsub) return;
  $('newUserPerms').innerHTML = permSwitches('np', { orders: true });
  unsub = F.onSnapshot(F.collection(db, 'roles'), (snap) => { users = snap.docs.map(d => ({ uid: d.id, ...d.data() })); render(); }, () => {});
}
export function stopUsers() { if (unsub) unsub(); unsub = null; users = []; }

function render() {
  const ul = $('usersList'); if (!ul) return;
  const sorted = [...users].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  ul.innerHTML = sorted.map(u => {
    const me = u.uid === session.uid; const up = u.role === 'lab' ? { lab: true } : (u.perms || {});
    const labels = u.role === 'admin' ? 'Full access' : (PERMS.filter(([k]) => up[k]).map(([, l]) => l).join(', ') || 'No permissions');
    const acts = me ? '<span class="tag">You</span>' :
      `<div class="form-check form-switch m-0"><input class="form-check-input" type="checkbox" role="switch" data-act="toggle" data-uid="${esc(u.uid)}" ${u.active !== false ? 'checked' : ''} aria-label="Active"></div>
       <button class="mini-btn" data-act="edit" data-uid="${esc(u.uid)}" aria-label="Edit access"><i class="bi bi-pencil"></i></button>
       <button class="mini-btn danger" data-act="del" data-uid="${esc(u.uid)}" aria-label="Delete user"><i class="bi bi-trash3"></i></button>`;
    return `<li class="${u.active === false ? 'off' : ''}"><div class="grow"><div class="t rtl">${esc(u.name || '')}</div><div class="s">${esc(u.username || u.email || '')}</div><div class="s">${esc(labels)}</div></div><div class="acts"><span class="badge-role ${u.role === 'admin' ? '' : 'user'}">${u.role === 'admin' ? 'Admin' : 'User'}</span>${acts}</div></li>`;
  }).join('') || '<li class="text-muted">No users yet.</li>';
}

export function initUsers() {
  wireNameField($('newUserName'));
  $('newUserRole').onchange = () => $('newUserPerms').classList.toggle('d-none', $('newUserRole').value === 'admin');
  $('addUser').onclick = addUser;
  $('usersList').addEventListener('change', async (e) => {
    const t = e.target; if (t.dataset.act !== 'toggle') return;
    try { await F.updateDoc(F.doc(db, 'roles', t.dataset.uid), { active: t.checked }); toast(t.checked ? 'User activated.' : 'User deactivated.'); }
    catch (err) { t.checked = !t.checked; toast('Could not update the user.', false); }
  });
  $('usersList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'edit') editPerms(b.dataset.uid); else if (b.dataset.act === 'del') removeUser(b.dataset.uid);
  });
}

async function addUser() {
  if (!isAdmin()) return;
  const nameEl = $('newUserName'); const uname = $('newUserLogin').value.trim().toLowerCase(); const pass = $('newUserPass').value; const role = $('newUserRole').value;
  if (!validateName(nameEl, { label: 'Display name' })) return;
  const name = nameEl.value;
  let err = '';
  if (!/^[a-z0-9._-]{3,30}$/.test(uname)) err = 'Username: 3–30 lowercase English letters, digits, dot, dash or underscore.';
  else if (pass.length < 6) err = 'The password must contain at least 6 characters.';
  else if (users.some(u => u.username === uname)) err = 'This username already exists.';
  if (err) return over('settingsModal', () => alertBox('Check the form', err, false));
  const email = `${uname}@${USER_DOMAIN}`; const btn = $('addUser'); setBusy(btn, true, 'Creating');
  try {
    await withProgress(async () => {
      const sec = getSecondaryAuth(); let cred;
      try { cred = await F.createUserWithEmailAndPassword(sec, email, pass); }
      catch (e) { if (e.code === 'auth/email-already-in-use') cred = await F.signInWithEmailAndPassword(sec, email, pass); else throw e; }
      const uid = cred.user.uid; await F.signOut(sec);
      await F.setDoc(F.doc(db, 'roles', uid), { role, perms: role === 'admin' ? {} : readPerms('np'), name, username: uname, email, active: true, createdAt: F.serverTimestamp(), createdBy: session.email || '' });
    });
    ['newUserName', 'newUserLogin', 'newUserPass'].forEach(id => { $(id).value = ''; }); toast('User added.');
  } catch (e) {
    const used = ['auth/email-already-in-use', 'auth/invalid-credential', 'auth/wrong-password'].includes(e.code);
    await over('settingsModal', () => alertBox('User not created', used ? 'This username is already used by another account. Choose a different one.' : `Could not create the user. ${e.message || ''}`, false));
  } finally { setBusy(btn, false); }
}

async function editPerms(uid) {
  const u = users.find(x => x.uid === uid); if (!u) return;
  await hideModal('settingsModal');
  $('permsName').textContent = u.name || u.username || '';
  const cur = u.role === 'lab' ? { lab: true } : (u.perms || {});
  $('permsBody').innerHTML = `<select id="pm_role" class="form-select mb-3"><option value="user" ${u.role !== 'admin' ? 'selected' : ''}>Selected permissions</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Full administrator</option></select><div id="pm_perms" class="perm-box ${u.role === 'admin' ? 'd-none' : ''}">${permSwitches('pm', cur)}</div>`;
  $('pm_role').onchange = (e) => $('pm_perms').classList.toggle('d-none', e.target.value === 'admin');
  const done = async () => { $('permsSave').onclick = $('permsCancel').onclick = null; await hideModal('permsModal'); showModal('settingsModal'); };
  $('permsCancel').onclick = done;
  $('permsSave').onclick = async () => {
    const role = $('pm_role').value;
    try { await withProgress(() => F.updateDoc(F.doc(db, 'roles', uid), { role, perms: role === 'admin' ? {} : readPerms('pm') })); toast('Access updated.'); }
    catch (e) { toast('Could not save access.', false); }
    await done();
  };
  modal('permsModal').show();
}

async function removeUser(uid) {
  const u = users.find(x => x.uid === uid); if (!u) return;
  await over('settingsModal', async () => {
    const ok = await confirmBox('Delete user', `Delete ${u.name || u.username}? The user loses access immediately. To keep the account and only block sign-in, deactivate it instead.`, { danger: true, okText: 'Delete' });
    if (ok) { try { await withProgress(() => F.deleteDoc(F.doc(db, 'roles', uid))); toast('User deleted.'); } catch (e) { await alertBox('Not deleted', 'Could not delete the user.', false); } }
  });
}

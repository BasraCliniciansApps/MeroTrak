import { F, auth, db } from './fb.js';
import { toLoginEmail } from './config.js';
import { $, alertBox, promptBox, setBusy, withProgress } from './ui.js';

export const session = { uid: null, role: null, perms: {}, name: null, email: null };
export const hasPerm = (k) => session.role === 'admin' || (session.role !== null && session.perms[k] === true);
export const isAdmin = () => session.role === 'admin';

let loginMsg = ''; let info = '';
const hooks = { signedIn: () => {}, signedOut: () => {} };

function clearSession() { Object.assign(session, { uid: null, role: null, perms: {}, name: null, email: null }); }

async function loadRole(user) {
  clearSession();
  try {
    const snap = await F.getDoc(F.doc(db, 'roles', user.uid)); const d = snap.exists() ? snap.data() : null;
    info = !d ? 'missing' : d.active === false ? 'disabled' : (['admin', 'user', 'lab'].includes(d.role) ? '' : 'badrole');
    if (d && d.active !== false && ['admin', 'user', 'lab'].includes(d.role)) {
      session.role = d.role; session.perms = d.role === 'lab' ? { lab: true, orders: true } : (d.perms || {}); session.name = d.name || null;
    }
  } catch (e) { info = 'error:' + (e.code || e.message); }
  session.uid = user.uid; session.email = user.email || null;
  return session.role;
}

export function showLogin(msg) {
  const err = $('appLoginError'); err.textContent = msg || ''; err.classList.toggle('d-none', !msg);
  $('appLogin').classList.remove('d-none'); setBusy($('appLoginBtn'), false);
}

export function initAuth({ onSignedIn, onSignedOut }) {
  hooks.signedIn = onSignedIn; hooks.signedOut = onSignedOut;
  $('togglePass').onclick = () => { const p = $('appLoginPass'); const show = p.type === 'password'; p.type = show ? 'text' : 'password'; $('togglePass').innerHTML = `<i class="bi ${show ? 'bi-eye-slash' : 'bi-eye'}"></i>`; };
  $('appLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const u = $('appLoginUser').value, p = $('appLoginPass').value;
    if (!u.trim() || !p) return showLogin('Enter your username and password.');
    setBusy($('appLoginBtn'), true, 'Signing in'); loginMsg = '';
    try { await F.signInWithEmailAndPassword(auth, toLoginEmail(u), p); $('appLoginPass').value = ''; }
    catch (err) {
      const offline = err && err.code === 'auth/network-request-failed';
      showLogin(offline ? 'No connection. Check your internet and try again.' : (err && err.code === 'auth/too-many-requests') ? 'Too many attempts. Wait a few minutes and try again.' : 'Incorrect username or password.');
    }
  });
  F.onAuthStateChanged(auth, async (user) => {
    if (user && user.isAnonymous) { try { await F.signOut(auth); } catch (e) {} return; }
    if (!user) { clearSession(); hooks.signedOut(); showLogin(loginMsg); loginMsg = ''; return; }
    await loadRole(user);
    if (!session.role) {
      const m = { missing: `No access profile exists for this account.\nAccount ID: ${user.uid}`, disabled: 'This account is deactivated.', badrole: 'The access level stored for this account is invalid.' };
      loginMsg = info.startsWith('error:') ? `Could not read access permissions (${info.slice(6)}). Check the connection and the published Firestore rules.` : (m[info] || 'This account has no access.');
      try { await F.signOut(auth); } catch (e) {} return;
    }
    $('appLogin').classList.add('d-none'); hooks.signedIn(session);
  });
}

export async function logout() { try { await F.signOut(auth); } catch (e) {} }

export async function changeMyPassword() {
  const user = auth.currentUser; if (!user) return;
  const oldP = await promptBox('Change password', 'Enter your current password.'); if (oldP === null) return;
  const newP = await promptBox('New password', 'Enter the new password (at least 6 characters).'); if (newP === null) return;
  if (newP.length < 6) return alertBox('Not changed', 'The password must contain at least 6 characters.', false);
  try {
    await withProgress(async () => { await F.reauthenticateWithCredential(user, F.EmailAuthProvider.credential(user.email, oldP)); await F.updatePassword(user, newP); });
    await alertBox('Password changed', 'Your password was updated.');
  } catch (e) { await alertBox('Not changed', 'The current password is incorrect.', false); }
}

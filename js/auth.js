import { F, auth, db } from './fb.js';
import { toLoginEmail, IDLE_MINUTES, HIDDEN_MINUTES } from './config.js';
import { $, alertBox, promptBox, setBusy, withProgress } from './ui.js';

export const session = { uid: null, role: null, perms: {}, name: null, email: null };
export const hasPerm = (k) => session.role === 'admin' || (session.role !== null && session.perms[k] === true);
export const isAdmin = () => session.role === 'admin';

let loginMsg = ''; let info = ''; let retryUser = null; let roleSig = ''; let unsubRole = null;
const hooks = { signedIn: () => {}, signedOut: () => {}, roleChanged: () => {} };

function clearSession() { Object.assign(session, { uid: null, role: null, perms: {}, name: null, email: null }); }

// Permissions are remembered per account so that a weak connection at launch does not lock the person out.
// They only decide what the screen shows; Firestore rules still enforce every read and write.
const cacheKey = (uid) => 'merotrak_role_' + uid;
const readCache = (uid) => { try { return JSON.parse(localStorage.getItem(cacheKey(uid)) || 'null'); } catch (e) { return null; } };
const NETWORK_CODES = ['unavailable', 'deadline-exceeded', 'cancelled'];
const sigOf = (d) => JSON.stringify([d.role || '', d.active !== false, d.perms || {}]);

async function loadRole(user) {
  clearSession(); roleSig = '';
  try {
    const snap = await F.getDoc(F.doc(db, 'roles', user.uid)); const d = snap.exists() ? snap.data() : null;
    info = !d ? 'missing' : d.active === false ? 'disabled' : (['admin', 'user', 'lab'].includes(d.role) ? '' : 'badrole');
    if (d && d.active !== false && ['admin', 'user', 'lab'].includes(d.role)) {
      session.role = d.role; session.perms = d.role === 'lab' ? { lab: true, orders: true } : (d.perms || {}); session.name = d.name || null; roleSig = sigOf(d);
      try { localStorage.setItem(cacheKey(user.uid), JSON.stringify({ role: session.role, perms: session.perms, name: session.name, sig: roleSig })); } catch (e) {}
    }
  } catch (e) {
    const network = !navigator.onLine || NETWORK_CODES.includes(e.code) || /offline/i.test(e.message || '');
    const c = network ? readCache(user.uid) : null;
    if (c && c.role) { Object.assign(session, { role: c.role, perms: c.perms || {}, name: c.name || null }); info = ''; }
    else info = network ? 'network' : 'error:' + (e.code || e.message);
  }
  session.uid = user.uid; session.email = user.email || null;
  return session.role;
}

// Follow the account's access document so that a deactivated or changed account takes effect without a new login.
function watchRole(user) {
  if (unsubRole) unsubRole(); let started = false; setTimeout(() => { started = true; }, 0);
  unsubRole = F.onSnapshot(F.doc(db, 'roles', user.uid), (snap) => {
    const d = snap.exists() ? snap.data() : null;
    if (!d && snap.metadata && snap.metadata.fromCache) return; // not known on this device yet: says nothing about the account
    if (!d || d.active === false || !['admin', 'user', 'lab'].includes(d.role)) { if (session.role) autoLogout('Your access was changed by an administrator. Sign in again.'); return; }
    const sig = sigOf(d);
    if (sig !== roleSig) {
      roleSig = sig; Object.assign(session, { role: d.role, perms: d.role === 'lab' ? { lab: true, orders: true } : (d.perms || {}), name: d.name || session.name });
      try { localStorage.setItem(cacheKey(user.uid), JSON.stringify({ role: session.role, perms: session.perms, name: session.name, sig })); } catch (e) {}
      if (started) hooks.roleChanged();
    }
  }, () => {});
}

// ---- automatic sign-out on shared phones ----
let idleTimer = null, hiddenAt = 0, idleOn = false;
const bump = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => autoLogout('You were signed out after a period of inactivity.'), IDLE_MINUTES * 60000); };
function onVisibility() {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (HIDDEN_MINUTES && hiddenAt && Date.now() - hiddenAt > HIDDEN_MINUTES * 60000) autoLogout('You were signed out because the app stayed in the background.'); else bump();
  hiddenAt = 0;
}
const keepSignedIn = () => { try { return localStorage.getItem('merotrak_keep') !== '0'; } catch (e) { return true; } };
function startIdle() { if (idleOn || keepSignedIn()) return; idleOn = true; ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach(ev => window.addEventListener(ev, bump, { passive: true, capture: true })); document.addEventListener('visibilitychange', onVisibility); bump(); }
function stopIdle() { idleOn = false; clearTimeout(idleTimer); ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach(ev => window.removeEventListener(ev, bump, { capture: true })); document.removeEventListener('visibilitychange', onVisibility); }
let deferredLogout = null;
window.addEventListener('online', () => { if (deferredLogout) { const m = deferredLogout; deferredLogout = null; autoLogout(m); } });
async function autoLogout(msg) {
  // Offline, signing out would lock the person out until the connection returns, so it waits for the connection.
  if (!navigator.onLine && auth.currentUser && !/administrator/.test(msg)) { deferredLogout = msg; return; }
  loginMsg = msg; stopIdle(); try { await F.signOut(auth); } catch (e) {} }

export function showLogin(msg) {
  const err = $('appLoginError'); err.textContent = msg || ''; err.classList.toggle('d-none', !msg);
  $('appLogin').classList.remove('d-none'); setBusy($('appLoginBtn'), false);
}

async function handleUser(user) {
  // A device that has signed in before opens at once from the saved access level (it only decides what the screen shows;
  // the rules still check every read and write). The live access document is followed in the background.
  const c = readCache(user.uid);
  if (c && c.role && !retryUser) {
    clearSession(); info = ''; roleSig = c.sig || '';
    Object.assign(session, { uid: user.uid, email: user.email || null, role: c.role, perms: c.perms || {}, name: c.name || null });
    $('appLogin').classList.add('d-none'); watchRole(user); startIdle(); hooks.signedIn(session); return;
  }
  await loadRole(user);
  if (!session.role) {
    if (info === 'network') { // do not sign out: the account is fine, the connection is not
      retryUser = user; hooks.signedOut(); showLogin('Cannot reach the server. Check your internet connection. MeroTrak will try again when you are back online.'); return;
    }
    const m = { missing: `No access profile exists for this account.\nAccount ID: ${user.uid}`, disabled: 'This account is deactivated.', badrole: 'The access level stored for this account is invalid.' };
    loginMsg = info.startsWith('error:') ? `Could not read access permissions (${info.slice(6)}). Check the connection and the published Firestore rules.` : (m[info] || 'This account has no access.');
    try { await F.signOut(auth); } catch (e) {} return;
  }
  retryUser = null; $('appLogin').classList.add('d-none'); watchRole(user); startIdle(); hooks.signedIn(session);
}

export function initAuth({ onSignedIn, onSignedOut, onRoleChanged }) {
  hooks.signedIn = onSignedIn; hooks.signedOut = onSignedOut; hooks.roleChanged = onRoleChanged || (() => {});
  $('togglePass').onclick = () => { const p = $('appLoginPass'); const show = p.type === 'password'; p.type = show ? 'text' : 'password'; $('togglePass').innerHTML = `<i class="bi ${show ? 'bi-eye-slash' : 'bi-eye'}"></i>`; };
  $('appLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (retryUser) { setBusy($('appLoginBtn'), true, 'Connecting'); await handleUser(retryUser); setBusy($('appLoginBtn'), false); return; }
    const u = $('appLoginUser').value, p = $('appLoginPass').value;
    if (!u.trim() || !p) return showLogin('Enter your username and password.');
    try { localStorage.setItem('merotrak_keep', $('appLoginKeep').checked ? '1' : '0'); } catch (e) {}
    setBusy($('appLoginBtn'), true, 'Signing in'); loginMsg = '';
    try { await F.signInWithEmailAndPassword(auth, toLoginEmail(u), p); $('appLoginPass').value = ''; }
    catch (err) {
      const offline = err && err.code === 'auth/network-request-failed';
      showLogin(offline ? 'No connection. Check your internet and try again.' : (err && err.code === 'auth/too-many-requests') ? 'Too many attempts. Wait a few minutes and try again.' : 'Incorrect username or password.');
    }
  });
  window.addEventListener('online', () => { if (retryUser) handleUser(retryUser); });
  F.onAuthStateChanged(auth, async (user) => {
    if (user && user.isAnonymous) { try { await F.signOut(auth); } catch (e) {} return; }
    if (!user) { retryUser = null; stopIdle(); if (unsubRole) { unsubRole(); unsubRole = null; } clearSession(); hooks.signedOut(); showLogin(loginMsg); loginMsg = ''; return; }
    await handleUser(user);
  });
}

export async function logout() { try { await F.signOut(auth); } catch (e) {} }
export { autoLogout };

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

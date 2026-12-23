// In-memory stand-in for vendor/firebase.js used by the headless smoke tests.
class Ts { constructor(ms) { this.ms = ms; this.seconds = Math.floor(ms / 1000); } toMillis() { return this.ms; } toDate() { return new Date(this.ms); } }
export const Timestamp = Ts;
const SERVER_TS = { __ts: true };
export const serverTimestamp = () => SERVER_TS;
const DEL = { __del: true }; export const deleteField = () => DEL;
const S = (window.__store = window.__store || { docs: {}, subs: [], authCbs: [], current: null, users: {} });
const resolve = (data) => { const o = {}; for (const [k, v] of Object.entries(data)) { if (v === SERVER_TS) o[k] = new Ts(Date.now()); else if (v === DEL) continue; else o[k] = v; } return o; };
const colOf = (path) => path.split('/')[0];
const inCol = (name) => { const depth = name.split('/').length + 1; return Object.entries(S.docs).filter(([p]) => p.startsWith(name + '/') && p.split('/').length === depth).map(([p, d]) => ({ id: p.split('/').pop(), data: () => d })); };
const snapOf = (docs) => ({ docs, forEach: (f) => docs.forEach(f), size: docs.length, empty: !docs.length });
const matches = (d, cons) => cons.every(c => { const v = d[c.f]; if (v === undefined) return false; return c.op === '>=' ? v >= c.v : c.op === '<=' ? v <= c.v : c.op === '==' ? v === c.v : true; });
const run = (q) => snapOf(inCol(q.col).filter(x => matches(x.data(), q.cons)));
const notify = () => S.subs.forEach(s => s.fire());

export const initializeApp = (cfg, name) => ({ name: name || '[DEFAULT]' });
export const getFirestore = () => ({}); export const initializeFirestore = () => ({}); export const persistentLocalCache = () => ({}); export const persistentMultipleTabManager = () => ({}); export const getAuth = (app) => ({ app, get currentUser() { return S.current; } });
export const collection = (db, ...parts) => ({ type: 'col', col: parts.join('/'), cons: [] });
export const doc = (db, ...parts) => ({ type: 'doc', path: parts.join('/'), id: parts[parts.length - 1] });
export const where = (f, op, v) => ({ f, op, v }); export const orderBy = () => ({}); export const limit = () => ({});
export const query = (col, ...cons) => ({ type: 'q', col: col.col, cons: cons.filter(c => c.f) });
const docSnap = (path) => ({ exists: () => !!S.docs[path], data: () => S.docs[path], id: path.split('/').pop() });
export const getDoc = async (ref) => { if (S.failRoleCode && ref.path.startsWith('roles/')) { const e = new Error('offline'); e.code = S.failRoleCode; throw e; } return docSnap(ref.path); };
export const getDocs = async (q) => { (window.__reads = window.__reads || []).push(q.col); return run(q); };
export const onSnapshot = (target, a, b, c) => {
  let cb = a, err = b; if (typeof a === 'object') { cb = b; err = c; }
  const sub = { fire: () => { if (target.type === 'doc') cb(docSnap(target.path)); else if (target.type === 'col') cb(run({ col: target.col, cons: [] })); else cb(run(target)); } };
  S.subs.push(sub); setTimeout(sub.fire, 0); return () => { S.subs = S.subs.filter(x => x !== sub); };
};
const deny = (msg) => { const e = new Error(msg); e.code = 'permission-denied'; throw e; };
export const addDoc = async (col, data) => { if (S.failWrites) deny('denied'); const id = 'o' + Math.random().toString(36).slice(2, 9); S.docs[`${col.col}/${id}`] = resolve(data); notify(); return { id }; };
export const setDoc = async (ref, data, opts) => { (window.__setPaths = window.__setPaths || []).push(ref.path); if (S.hang) await new Promise(r => { S.release = r; }); if (S.failWrites) deny('denied'); S.docs[ref.path] = { ...(opts && opts.merge ? S.docs[ref.path] || {} : {}), ...resolve(data) }; notify(); };
export const updateDoc = async (ref, data) => { if (S.failWrites) deny('denied'); const cur = S.docs[ref.path] || {}; const next = { ...cur }; for (const [k, v] of Object.entries(data)) { if (v === DEL) delete next[k]; else next[k] = v === SERVER_TS ? new Ts(Date.now()) : v; } S.docs[ref.path] = next; (window.__writes = window.__writes || []).push({ path: ref.path, data }); notify(); };
export const deleteDoc = async (ref) => { delete S.docs[ref.path]; notify(); };
export const writeBatch = () => { const ops = []; return { update: (r, d) => ops.push([r, d, 'u']), set: (r, d) => ops.push([r, d, 's']), commit: async () => { for (const [r, d, k] of ops) { if (k === 's') await setDoc(r, d); else await updateDoc(r, d); } } }; };

// ---- auth ----
const fireAuth = () => S.authCbs.forEach(cb => cb(S.current));
export const onAuthStateChanged = (auth, cb) => { S.authCbs.push(cb); setTimeout(() => cb(S.current), 0); return () => {}; };
export const signInWithEmailAndPassword = async (auth, email, pw) => {
  if (auth.app && auth.app.name === 'secondary') { const u = S.users[email]; if (!u || u.password !== pw) { const e = new Error('x'); e.code = 'auth/invalid-credential'; throw e; } return { user: { uid: u.uid } }; }
  const u = S.users[email]; if (!u || u.password !== pw) { const e = new Error('bad'); e.code = 'auth/invalid-credential'; throw e; }
  S.current = { uid: u.uid, email, isAnonymous: false }; fireAuth(); return { user: S.current };
};
export const createUserWithEmailAndPassword = async (auth, email, pw) => { if (S.users[email]) { const e = new Error('dup'); e.code = 'auth/email-already-in-use'; throw e; } const uid = 'u' + Math.random().toString(36).slice(2, 8); S.users[email] = { uid, password: pw }; return { user: { uid } }; };
export const signOut = async (auth) => { if (auth.app && auth.app.name === 'secondary') return; S.current = null; fireAuth(); };
export const updatePassword = async () => {}; export const reauthenticateWithCredential = async () => {};
export const EmailAuthProvider = { credential: () => ({}) };

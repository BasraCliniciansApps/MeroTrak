// Firebase bootstrap. The SDK is bundled locally in vendor/firebase.js (no runtime CDN).
import * as F from '../vendor/firebase.js';
import { firebaseConfig } from './config.js';

export { F };
export const app = F.initializeApp(firebaseConfig);
// Offline use: Firestore keeps a persistent local cache (IndexedDB, shared by all tabs). Reads are served from it
// without a connection, and writes made offline are stored on the device and sent when the connection returns.
let _db; let _persistent = false;
try { _db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); _persistent = true; }
catch (e) { _db = F.getFirestore(app); }
export const db = _db;
export const persistent = _persistent;
export const auth = F.getAuth(app);
export const ordersCol = F.collection(db, 'meropenem_orders');
export const settingsRef = F.doc(db, 'settings', 'lab_config');

let secondary = null;
// A second app instance lets the administrator create accounts without being signed out.
export const getSecondaryAuth = () => secondary || (secondary = F.getAuth(F.initializeApp(firebaseConfig, 'secondary')));

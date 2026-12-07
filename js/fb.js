// Firebase bootstrap. The SDK is bundled locally in vendor/firebase.js (no runtime CDN).
import * as F from '../vendor/firebase.js';
import { firebaseConfig } from './config.js';

export { F };
export const app = F.initializeApp(firebaseConfig);
export const db = F.getFirestore(app);
export const auth = F.getAuth(app);
export const ordersCol = F.collection(db, 'meropenem_orders');
export const settingsRef = F.doc(db, 'settings', 'lab_config');

let secondary = null;
// A second app instance lets the administrator create accounts without being signed out.
export const getSecondaryAuth = () => secondary || (secondary = F.getAuth(F.initializeApp(firebaseConfig, 'secondary')));

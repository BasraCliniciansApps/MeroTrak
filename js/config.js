import { WARD_LABELS } from './legacy.js';

export const firebaseConfig = {
  apiKey: 'AIzaSyAgDh0aZ-mht93lBo_i5sN0j-rDgBcFj70',
  authDomain: 'merotrak.firebaseapp.com',
  projectId: 'merotrak',
  storageBucket: 'merotrak.firebasestorage.app',
  messagingSenderId: '1073305094310',
  appId: '1:1073305094310:web:c103679183ced7a1988c67',
  measurementId: 'G-DBLN15LFRX'
};

export const USER_DOMAIN = 'merotrak.app';
export const toLoginEmail = (s) => { s = (s || '').trim().toLowerCase(); return s.includes('@') ? s : `${s}@${USER_DOMAIN}`; };

// ---- Arabic-only name rule (single source of truth; mirrored in firestore.rules) ----
// Arabic letters, Arabic diacritics and spaces only. Digits, Latin letters and symbols are rejected.
export const NAME_ALLOWED = '\\u0621-\\u063A\\u0641-\\u064A\\u064B-\\u0652\\u0670\\u0671-\\u06D3 ';
export const NAME_RE = new RegExp(`^[${NAME_ALLOWED}]+$`);
export const NAME_STRIP_RE = new RegExp(`[^${NAME_ALLOWED}]`, 'g');
export const NAME_MIN_LETTERS = 2;
export const NAME_MAX = 60;
export const NAME_ERROR = 'Arabic letters only. Latin letters, digits and symbols are not allowed.';
export const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// Spelling-insensitive key used only to compare names (duplicate detection): drops diacritics and tatweel,
// and unifies alef, yaa and taa-marbuta variants. Stored names are never changed by this.
export const normName = (s) => cleanName(s).replace(/[ً-ْٰـ]/g, '').replace(/[آأإٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
export const isValidName = (s) => { const v = cleanName(s); return v.length >= NAME_MIN_LETTERS && v.length <= NAME_MAX && NAME_RE.test(v); };

// ---- Statuses ----
export const STATUSES = ['pending', 'confirmed', 'rejected', 'failed_draw', 'failed_culture', 'not_sent'];
export const STATUS_META = {
  pending:        { label: 'Awaiting arrival',  short: 'Awaiting',      icon: 'bi-hourglass-split',      color: '#d97706', tone: 'warning' },
  confirmed:      { label: 'Sample received',   short: 'Received',      icon: 'bi-check-circle-fill',    color: '#0d9488', tone: 'success' },
  rejected:       { label: 'Not received',      short: 'Not received',  icon: 'bi-x-circle-fill',        color: '#e11d48', tone: 'danger' },
  failed_draw:    { label: 'Sample draw failed', short: 'Draw failed',  icon: 'bi-droplet-half',         color: '#0284c7', tone: 'info' },
  failed_culture: { label: 'Culture failed',    short: 'Culture failed', icon: 'bi-bug-fill',            color: '#7c3aed', tone: 'violet' },
  not_sent:       { label: 'Not sent',          short: 'Not sent',      icon: 'bi-slash-circle-fill',    color: '#64748b', tone: 'secondary' }
};
export const statusKey = (o) => (o && (o.status === 'doctor_refused' || o.status === 'not_sent')) ? 'not_sent' : ((o && o.status) || 'pending');

export const TIMING_META = {
  before:  { label: 'Before antibiotics', color: '#0d9488' },
  after:   { label: 'After antibiotics',  color: '#d97706' },
  unknown: { label: 'Timing unknown',     color: '#0284c7' },
  not_sent:{ label: 'Not sent',           color: '#64748b' }
};

export const REASONS = {
  doctor_refused: 'Physician declined',
  no_tools: 'Supplies unavailable',
  no_service: 'Service unavailable',
  other: 'Other'
};
// Reasons the laboratory can attach when it records a problem with a sample (stored as `labReason`).
export const LAB_REASONS = {
  rejected: { never_arrived: 'Sample never arrived', unlabelled: 'Unlabelled or mislabelled', wrong_container: 'Wrong container', insufficient: 'Insufficient volume', other: 'Other' },
  failed_draw: { difficult_access: 'Difficult venous access', patient_unavailable: 'Patient unavailable', other: 'Other' },
  failed_culture: { contaminated: 'Contaminated sample', insufficient: 'Insufficient sample', lab_issue: 'Laboratory processing issue', other: 'Other' }
};
export const labReasonLabel = (key) => { for (const s of Object.values(LAB_REASONS)) if (s[key]) return s[key]; return key || ''; };

// Small-number guard for rates (a rate from fewer requests than this is flagged) and session timeouts.
export const MIN_N = 10;
export const IDLE_MINUTES = 60;    // sign out after this long without interaction
export const HIDDEN_MINUTES = 0;   // 0 = never sign out just because the app was in the background
export const NOTE_MAX = 300; export const LAB_NOTE_MAX = 200;
export const SAMPLE_TYPES =['Blood', 'Urine', 'Wound swab', 'Sputum / respiratory', 'CSF', 'Stool', 'Other'];

export const PERMS = [
  ['orders', 'Submit requests and view the register'],
  ['lab', 'Laboratory list and status updates'],
  ['stats', 'Statistics'],
  ['adminStats', 'Physician-level statistics'],
  ['export', 'Data export'],
  ['wards', 'Manage wards and physicians'],
  ['archive', 'Archive records']
];

export const wardLabel = (w) => WARD_LABELS[w] || w || 'Unspecified';

// ---- Formatting ----
export const fmtInt = (n) => (n == null || isNaN(n)) ? '—' : Number(n).toLocaleString('en-GB');
export const fmtPct = (r, digits = 0) => (r == null || isNaN(r)) ? '—' : `${(r * 100).toFixed(digits)}%`;
export const fmtDate = (iso) => { if (!iso) return ''; const [y, m, d] = String(iso).split('-'); return (y && m && d) ? `${d}/${m}/${y}` : iso; };
export const fmtDateTime = (d) => d ? d.toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
export const fmtHours = (h) => { if (h == null || isNaN(h)) return '—'; if (h < 1) return `${Math.round(h * 60)} min`; if (h < 48) return `${h.toFixed(1)} h`; return `${(h / 24).toFixed(1)} d`; };
export const localDateStr = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
export const esc = (str) => (str == null ? '' : String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;'));

// ---- similar-name detection (hints only; never blocks saving) ----
const TITLES = new Set(['د', 'دكتور', 'الدكتور', 'دكتوره', 'الدكتوره']);
export const nameTokens = (s) => { const t = normName(s).split(' ').filter(Boolean); while (t.length > 1 && TITLES.has(t[0])) t.shift(); return t; };
const oneEdit = (a, b) => {
  if (a === b) return true; if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i);
};
// Same name after normalisation, one name being the beginning of the other (first two words equal), or a one-letter typo.
export function similarName(a, b) {
  const ta = nameTokens(a), tb = nameTokens(b); if (!ta.length || !tb.length) return false;
  const ja = ta.join(' '), jb = tb.join(' '); if (ja === jb) return true;
  const k = Math.min(ta.length, tb.length);
  if (k >= 2 && ta.slice(0, k).join(' ') === tb.slice(0, k).join(' ')) return true;
  return ja.length >= 6 && oneEdit(ja, jb);
}

// ---- culture result (recorded by the laboratory on a received sample) ----
export const CULTURE_RESULTS = {
  growth:       { label: 'Growth',       color: '#be123c' },
  no_growth:    { label: 'No growth',    color: '#0d9488' },
  contaminated: { label: 'Contaminated', color: '#94a3b8' }
};
export const MAX_ORGANISMS = 3;
export const ORGANISM_RE = /^[A-Za-z][A-Za-z0-9 .\-\/()]{1,39}$/;
export const DEFAULT_ORGANISMS = ['Escherichia coli', 'Klebsiella pneumoniae', 'Acinetobacter baumannii', 'Pseudomonas aeruginosa', 'Staphylococcus aureus', 'Enterococcus species', 'Proteus mirabilis', 'Enterobacter species', 'Citrobacter species', 'Serratia marcescens', 'Stenotrophomonas maltophilia', 'Streptococcus species', 'Coagulase-negative staphylococci', 'Candida species'];
export const resultLabel = (r, orgs = []) => r && CULTURE_RESULTS[r] ? CULTURE_RESULTS[r].label + (r === 'growth' && orgs.length ? ': ' + orgs.join(', ') : '') : '';

// Physician names are stored without a title; every place that shows one prefixes "د." (unless a title is already typed).
export const drName = (n) => { const v = String(n || '').trim(); return !v ? '' : /^(د|دكتور|الدكتور)(\s|$)/.test(v) ? v : 'د. ' + v; };

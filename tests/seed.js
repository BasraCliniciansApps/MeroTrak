// Seed data (generated relative to "today" so the test never depends on a fixed date).
(() => {
  const S = (window.__store = window.__store || { docs: {}, subs: [], authCbs: [], current: null, users: {} });
  const pad = (n) => String(n).padStart(2, '0');
  const ds = (off) => { const d = new Date(); d.setDate(d.getDate() + off); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const ts = (hoursAgo) => { const ms = Date.now() - hoursAgo * 3600e3; return { toMillis: () => ms, toDate: () => new Date(ms), seconds: Math.floor(ms / 1000) }; };
  S.users = { 'admin@merotrak.app': { uid: 'adm', password: 'secret1' }, 'lab1@merotrak.app': { uid: 'lab', password: 'secret1' }, 'ph1@merotrak.app': { uid: 'ph', password: 'secret1' } };
  S.docs['roles/adm'] = { role: 'admin', name: 'saadalhamady', username: 'admin', active: true };
  S.docs['roles/lab'] = { role: 'user', perms: { lab: true }, name: 'مختبر', username: 'lab1', active: true };
  S.docs['roles/ph'] = { role: 'user', perms: { orders: true, stats: true }, name: 'صيدلي', username: 'ph1', active: true };
  S.docs['settings/lab_config'] = { physicians: ['أحمد علي', 'سارة حسن'] };
  const W = ['الأطفال', 'العناية المركزة', 'الباطنية - رجال', 'كسور - نساء'];
  let n = 0; const add = (o) => { S.docs['meropenem_orders/s' + (n++)] = { isDeleted: false, isArchived: false, isSmartForm: false, ...o }; };
  for (let i = 0; i < 40; i++) {
    const off = -(i % 28); const ward = W[i % 4]; const doc = ['أحمد علي', 'سارة حسن', 'خالد عمر'][i % 3];
    const kind = i % 7;
    const base = { patientName: 'مريض ' + ['ا', 'ب', 'ج', 'د', 'ه'][i % 5] + ['س', 'ص', 'ع'][i % 3], doctorName: doc, ward, orderDate: ds(off), createdAt: ts(-off * 24 + 3), submitterUid: i % 2 ? 'ph' : 'other' };
    if (kind === 0) add({ ...base, status: 'confirmed', sampleTiming: 'before', labBy: 'مختبر', labAt: ts(-off * 24 + 1) });
    else if (kind === 1) add({ ...base, status: 'confirmed', sampleTiming: 'after', updatedAt: ts(-off * 24 + 2) });
    else if (kind === 2) add({ ...base, status: 'rejected', sampleTiming: 'before', labAt: ts(-off * 24 - 20) });
    else if (kind === 3) add({ ...base, status: 'not_sent', notSentReason: 'no_service', notSentDetails: 'بعد الدوام الرسمي (الساعة: 2' + (i % 4) + ':15)' });
    else if (kind === 4) add({ ...base, status: 'not_sent', notSentReason: 'no_tools', notSentDetails: i % 2 ? 'مسحة جرح' : 'Blood' });
    else if (kind === 5) add({ ...base, status: 'pending', sampleTiming: 'unknown' });
    else add({ ...base, status: 'doctor_refused' });
  }
  add({ patientName: 'Legacy Latin Name', doctorName: 'Dr Latin', ward: 'الأطفال', orderDate: ds(0), status: 'pending', sampleTiming: 'before', createdAt: ts(2), submitterUid: 'ph' });
  add({ patientName: 'قديم', doctorName: 'أحمد علي', ward: 'ward not in list', orderDate: ds(-100), status: 'confirmed', sampleTiming: 'before', createdAt: ts(2400) });
})();

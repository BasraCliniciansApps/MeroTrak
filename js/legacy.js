// Legacy data compatibility layer.
// This is the ONLY source file that may contain Arabic literals: they are the exact values that
// existing Firestore records already store (ward names, service-gap labels, detail formats).
// They are mapped to English for display and must never be rewritten in the database.

export const DEFAULT_WARDS = [
  'الأطفال', 'الإنعاش', 'الباطنية - رجال', 'الباطنية - نساء', 'الجراحة العامة - رجال', 'الجراحة العامة - نساء',
  'الجناح الخاص - رجال', 'الجناح الخاص - نساء', 'الخدج الأولى', 'الخدج الثانية', 'العناية المركزة',
  'النسائية - خاص', 'النسائية - عام', 'جملة عصبية - رجال', 'جملة عصبية - نساء', 'صالة الولادة', 'كسور - رجال', 'كسور - نساء'
];

export const WARD_LABELS = {
  'الأطفال': 'Pediatrics',
  'الإنعاش': 'Cardiac Care Unit',
  'الباطنية - رجال': 'Internal Medicine (Male)',
  'الباطنية - نساء': 'Internal Medicine (Female)',
  'الجراحة العامة - رجال': 'General Surgery (Male)',
  'الجراحة العامة - نساء': 'General Surgery (Female)',
  'الجناح الخاص - رجال': 'Private Ward (Male)',
  'الجناح الخاص - نساء': 'Private Ward (Female)',
  'الخدج الأولى': 'Neonatal Unit 1',
  'الخدج الثانية': 'Neonatal Unit 2',
  'العناية المركزة': 'Intensive Care Unit',
  'النسائية - خاص': 'Obstetrics and Gynecology (Private)',
  'النسائية - عام': 'Obstetrics and Gynecology (General)',
  'جملة عصبية - رجال': 'Neurology (Male)',
  'جملة عصبية - نساء': 'Neurology (Female)',
  'صالة الولادة': 'Delivery Room',
  'كسور - رجال': 'Orthopedics (Male)',
  'كسور - نساء': 'Orthopedics (Female)'
};

// Stored values for the "service unavailable during" field (kept byte-for-byte).
export const SERVICE_TIMINGS = [
  { value: 'خلال الدوام الرسمي', key: 'official', label: 'During official hours' },
  { value: 'بعد الدوام الرسمي', key: 'after', label: 'After official hours' },
  { value: 'عطلة', key: 'holiday', label: 'Holiday' }
];

// Stored format: "<timing> (الساعة: HH:MM)"
export const SERVICE_TIME_TOKEN = '(الساعة:';
export const buildServiceDetails = (timingValue, hhmm) => `${timingValue} ${SERVICE_TIME_TOKEN} ${hhmm})`;

export function parseServiceDetails(details) {
  const s = String(details || '');
  const timing = SERVICE_TIMINGS.find(t => s.includes(t.value)) || null;
  const m = s.match(/(\d{1,2}):(\d{2})/);
  return { timing, hour: m ? Math.min(23, parseInt(m[1], 10)) : null, time: m ? `${m[1].padStart(2, '0')}:${m[2]}` : '' };
}

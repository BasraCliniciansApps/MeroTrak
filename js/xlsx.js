// Minimal .xlsx writer for the Meropenem dispensing sheet. It reuses the styles, table and print setup of the
// laboratory's own workbook (js/xlsx-template.js), so the export matches that file.
import { TPL } from './xlsx-template.js';

const enc = new TextEncoder();
const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (u8) => { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };

// ZIP container, "stored" (no compression): simple and valid for Excel.
export function zip(files) {
  const parts = []; const central = []; let offset = 0;
  const now = new Date(); const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const name = enc.encode(f.name); const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data; const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30)); lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, data);
    const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((a, p) => a + p.length, 0);
  const end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)]; const out = new Uint8Array(all.reduce((a, p) => a + p.length, 0)); let o = 0; all.forEach(p => { out.set(p, o); o += p.length; }); return out;
}

const esc = (s) => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const COLS = 'ABCDEFGHIJKLM';

// rows: [{ month, circle, hospital, name, sex, age, diagnosis, dose, freq, days, qty1g, qty500, sens }]
export function buildSupplyXlsx(rows, year = new Date().getFullYear()) {
  const sst = []; const idx = new Map(); let refs = 0;
  const str = (s) => { refs++; const k = String(s); if (!idx.has(k)) { idx.set(k, sst.length); sst.push(k); } return idx.get(k); };
  TPL.headers.forEach(h => str(h.replace(/&amp;/g, '&')));
  const n = rows.length; const last = n + 1;
  const hdr = TPL.headers.map((_, i) => `<c r="${COLS[i]}1" s="${i === 0 ? 7 : i === 12 ? 9 : 8}" t="s"><v>${i}</v></c>`).join('');
  let sd = `<row r="1" spans="1:13" ht="15.75">${hdr}</row>`;
  rows.forEach((r, i) => {
    const rn = i + 2; const band = i % 2 === 0 ? 1 : 2; const lines = Math.max(1, Math.ceil(String(r.name || '').length / 20), Math.ceil(String(r.diagnosis || '').length / 20));
    const cell = (c, v, s, text) => v === null || v === undefined || v === '' ? `<c r="${COLS[c]}${rn}" s="${s}"/>` : text ? `<c r="${COLS[c]}${rn}" s="${s}" t="s"><v>${str(v)}</v></c>` : `<c r="${COLS[c]}${rn}" s="${s}"><v>${Number(v)}</v></c>`;
    sd += `<row r="${rn}" spans="1:13"${lines > 1 ? ` ht="${14.25 * lines}" customHeight="1"` : ''}>` + [
      cell(0, r.month, 5), cell(1, r.circle, band, true), cell(2, r.hospital, band, true), cell(3, r.name, band, true), cell(4, r.sex, band, true), cell(5, r.age, band), cell(6, r.diagnosis, band, true),
      cell(7, r.dose, band), cell(8, r.freq, band), cell(9, r.days, band), cell(10, r.qty1g, band), cell(11, r.qty500, band), cell(12, r.sens, 6, true)].join('') + '</row>';
  });
  const sheet = TPL.sheetHead.replace('@@DIM@@', `A1:M${last}`) + '<sheetData>' + sd + TPL.sheetTail.replace('\u0627\u0644\u0639\u0631\u0627\u0642 2022', '\u0627\u0644\u0639\u0631\u0627\u0642 ' + Number(year));
  const sstXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${refs}" uniqueCount="${sst.length}">${sst.map(s => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`;
  const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  return zip([
    { name: '[Content_Types].xml', data: X + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/xl/tables/table1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/></Types>' },
    { name: '_rels/.rels', data: X + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: X + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView xWindow="-98" yWindow="-98" windowWidth="20715" windowHeight="13155" tabRatio="612"/></bookViews><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="191029"/></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: X + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>' },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
    { name: 'xl/worksheets/_rels/sheet1.xml.rels', data: X + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>' },
    { name: 'xl/tables/table1.xml', data: TPL.table.replace(/@@REF@@/g, `A1:M${last}`) },
    { name: 'xl/styles.xml', data: TPL.styles }, { name: 'xl/theme/theme1.xml', data: TPL.theme }, { name: 'xl/sharedStrings.xml', data: sstXml },
  ]);
}

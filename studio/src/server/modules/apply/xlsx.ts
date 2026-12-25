// A small Excel (.xlsx) writer with no dependency: an .xlsx file is a zip of XML parts. Supports several sheets, a title
// block, a frozen and filterable header row, column widths, dates and numbers as real cell types, and a fixed set of
// styles (status colours among them), and native charts (bars, columns, lines, pies) drawn from a sheet's own rows. Every value is written as text or number, never as a formula, so a value that
// starts with "=" cannot run in Excel.
import { deflateRawSync } from 'node:zlib';

// ---------------------------------------------------------------- zip (deflate + CRC-32, as the format requires)
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files: { name: string; data: string | Buffer }[]) {
  const parts: Buffer[] = [], central: Buffer[] = []; let offset = 0;
  const now = new Date(); const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1); const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const raw = typeof f.data === 'string' ? Buffer.from(f.data, 'utf8') : f.data, comp = deflateRawSync(raw), name = Buffer.from(f.name, 'utf8'), crc = crc32(raw);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8); local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10); cen.writeUInt16LE(time, 12); cen.writeUInt16LE(date, 14);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(raw.length, 24); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
    parts.push(local, name, comp); central.push(cen, name); offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

// ---------------------------------------------------------------- styles (index = the `s` attribute of a cell)
export const S = { text: 1, header: 2, title: 3, note: 4, date: 5, num1: 6, ref: 7, wrap: 8, bold: 9,
  grey: 10, blue: 11, violet: 12, amber: 13, green: 14, red: 15, slate: 16, teal: 17, dark: 18, pct: 19, day: 20, h2: 21, band: 22, link: 23 } as const;
export type Tone = 'grey' | 'blue' | 'violet' | 'amber' | 'green' | 'red' | 'slate' | 'teal' | 'dark';
const TONES: Record<Tone, [string, string]> = { grey: ['F3F3F1', '3F3F46'], blue: ['EAF2FF', '1D4ED8'], violet: ['F1EDFF', '5B21B6'], amber: ['FEF6E4', '92400E'], green: ['EAF7EE', '166534'], red: ['FDEEEE', 'B42318'], slate: ['F1F3F5', '475569'], teal: ['E6F6F4', '0F766E'], dark: ['E7E7E9', '27272A'] };
const tones = Object.values(TONES);
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="3"><numFmt numFmtId="164" formatCode="d mmm yyyy, hh:mm"/><numFmt numFmtId="165" formatCode="0.0"/><numFmt numFmtId="166" formatCode="d mmm yyyy"/></numFmts>
<fonts count="${8 + tones.length}"><font><sz val="11"/><color rgb="FF18181B"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="18"/><color rgb="FF18181B"/><name val="Calibri"/><family val="2"/></font><font><i/><sz val="10"/><color rgb="FF5F5B57"/><name val="Calibri"/><family val="2"/></font><font><sz val="11"/><color rgb="FF18181B"/><name val="Consolas"/><family val="3"/></font><font><b/><sz val="11"/><color rgb="FF18181B"/><name val="Calibri"/><family val="2"/></font>${tones.map(([, fg]) => `<font><b/><sz val="10"/><color rgb="FF${fg}"/><name val="Calibri"/><family val="2"/></font>`).join('')}<font><b/><sz val="13"/><color rgb="FF18181B"/><name val="Calibri"/><family val="2"/></font><font><u/><sz val="11"/><color rgb="FF1D4ED8"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="${4 + tones.length}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF18181B"/><bgColor indexed="64"/></patternFill></fill>${tones.map(([bg]) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${bg}"/><bgColor indexed="64"/></patternFill></fill>`).join('')}<fill><patternFill patternType="solid"><fgColor rgb="FFE7E5E4"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFE8E6E3"/></bottom><diagonal/></border><border><left style="medium"><color rgb="FFFFFFFF"/></left><right style="medium"><color rgb="FFFFFFFF"/></right><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${15 + tones.length}">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="bottom"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top"/></xf>
<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
<xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="5" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
${tones.map((_, i) => `<xf numFmtId="0" fontId="${6 + i}" fillId="${3 + i}" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>`).join('\n')}
<xf numFmtId="9" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
<xf numFmtId="166" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top"/></xf>
<xf numFmtId="0" fontId="${6 + tones.length}" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="5" fillId="${3 + tones.length}" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>
<xf numFmtId="0" fontId="${7 + tones.length}" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

// ---------------------------------------------------------------- sheets
export type Cell = string | number | Date | null | undefined | { v: string | number | Date | null | undefined; s: number };
/** A native chart over a sheet's own rows: categories from column `cat`, values from column `val`, data rows `from` to
 *  `to` (0-based, inclusive), placed at a cell (0-based column and row of the whole sheet) with a size in cells. */
export type Chart = { kind: 'bar' | 'column' | 'line' | 'pie'; title: string; series: string; cat: number; val: number; from: number; to: number;
  at: { col: number; row: number; cols: number; rows: number }; dates?: boolean; percent?: boolean; colour?: string; colours?: string[] };
export type Sheet = { name: string; title: string; note: string; columns: { header: string; width: number }[]; rows: Cell[][]; charts?: Chart[]; noFilter?: boolean;
  /** PNG pictures (logos) at the top of the sheet, in pixels; `top` is the title row's height in points, to make room for them. */
  images?: { png: Buffer; alt: string; x: number; y: number; w: number; h: number }[]; top?: number;
  /** Columns kept in view when scrolling sideways. */ freeze?: number;
  /** Headings over groups of columns (0-based, inclusive), on the row above the header: the form's pages. */ bands?: { label: string; from: number; to: number }[];
  /** Columns (0-based) of scores out of 100, drawn with a bar inside each cell. */ bars?: number[];
  /** Links on cells (0-based data row and column): to a web address or email, or to another sheet by its place in the
   *  workbook. A link is the file's own, never a formula. */ links?: { row: number; col: number; url?: string; sheet?: number }[];
  /** Printing: every column on one page's width, the header repeated on each page, page numbers. */ print?: boolean;
  /** Heights in points: each data row, and the header. */ heights?: number[]; headHeight?: number };
/** The first data row of every sheet (1-based), under the title, the note, a blank row and the header. */
export const FIRST_ROW = 5;

const x = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const col = (i: number) => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
const serial = (d: Date) => d.getTime() / 86400000 + 25569;
function cell(ref: string, c: Cell, base: number) {
  const { v, s } = c !== null && typeof c === 'object' && !(c instanceof Date) ? c : { v: c, s: base };
  if (v === null || v === undefined || v === '') return `<c r="${ref}" s="${s}"/>`;
  if (v instanceof Date) return `<c r="${ref}" s="${s === base ? S.date : s}"><v>${serial(v)}</v></c>`;
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
  return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${x(String(v).slice(0, 32000))}</t></is></c>`;
}
function sheetXml(sh: Sheet, names: string[]) {
  const H = 4;   // title, note, blank, header
  const last = col(Math.max(0, sh.columns.length - 1));
  const rows = [
    `<row r="1" ht="${sh.top ?? 28}" customHeight="1">${cell('A1', { v: sh.title, s: S.title }, S.title)}</row>`,
    `<row r="2">${cell('A2', { v: sh.note, s: S.note }, S.note)}</row>`,
    ...(sh.bands?.length ? [`<row r="3" ht="20" customHeight="1">${sh.bands.map((b) => Array.from({ length: b.to - b.from + 1 }, (_, i) => cell(`${col(b.from + i)}3`, { v: i ? '' : b.label, s: S.band }, S.band)).join('')).join('')}</row>`] : []),
    `<row r="${H}" ht="${sh.headHeight ?? 30}" customHeight="1">${sh.columns.map((c, i) => cell(`${col(i)}${H}`, { v: c.header, s: S.header }, S.header)).join('')}</row>`,
    ...sh.rows.map((r, ri) => `<row r="${H + 1 + ri}"${sh.heights?.[ri] ? ` ht="${sh.heights[ri]}" customHeight="1"` : ''}>${r.map((c, i) => cell(`${col(i)}${H + 1 + ri}`, c, S.text)).join('')}</row>`),
  ];
  const fz = Math.min(sh.freeze ?? 0, sh.columns.length - 1);
  const merges = (sh.bands ?? []).filter((b) => b.to > b.from).map((b) => `<mergeCell ref="${col(b.from)}3:${col(b.to)}3"/>`);
  const end = H + sh.rows.length;
  // the cursor of each frozen part, or Excel scrolls the title out of view when the sheet is first opened
  const first = `${col(Math.max(0, fz))}${H + 1}`;
  const sel = (fz > 0 ? [['topRight', `${col(fz)}1`], ['bottomLeft', `A${H + 1}`], ['bottomRight', first]] : [['bottomLeft', first]]).map(([p, c]) => `<selection pane="${p}" activeCell="${c}" sqref="${c}"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${sh.print ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' : ''}
<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ${fz > 0 ? `xSplit="${fz}" ` : ''}ySplit="${H}" topLeftCell="${col(fz > 0 ? fz : 0)}${H + 1}" activePane="${fz > 0 ? 'bottomRight' : 'bottomLeft'}" state="frozen"/>${sel}</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="18"/>
<cols>${sh.columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"/>`).join('')}</cols>
<sheetData>${rows.join('')}</sheetData>
${sh.rows.length && !sh.noFilter ? `<autoFilter ref="A${H}:${last}${H + sh.rows.length}"/>` : ''}
${merges.length ? `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>` : ''}
${sh.rows.length ? (sh.bars ?? []).map((b, i) => `<conditionalFormatting sqref="${col(b)}${H + 1}:${col(b)}${end}"><cfRule type="dataBar" priority="${i + 1}"><dataBar><cfvo type="num" val="0"/><cfvo type="num" val="100"/><color rgb="FF93C5FD"/></dataBar></cfRule></conditionalFormatting>`).join('') : ''}
${sh.links?.length ? `<hyperlinks>${sh.links.map((l, i) => `<hyperlink ref="${col(l.col)}${H + 1 + l.row}" ${l.sheet !== undefined ? `location="'${x(names[l.sheet]).replace(/'/g, "''")}'!A1"` : `r:id="rIdL${i}"`}/>`).join('')}</hyperlinks>` : ''}
<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>
<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>
${sh.print ? '<headerFooter><oddFooter>&amp;L&amp;8AFCD Foundation&amp;C&amp;8&amp;A&amp;R&amp;8&amp;P / &amp;N</oddFooter></headerFooter>' : ''}
${sh.rows.length ? `<ignoredErrors><ignoredError sqref="A${H + 1}:${last}${end}" numberStoredAsText="1"/></ignoredErrors>` : ''}
${sh.charts?.length || sh.images?.length ? '<drawing r:id="rId1"/>' : ''}
</worksheet>`;
}
const sheetName = (s: string, used: Set<string>) => { let n = s.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Sheet'; let i = 2; const base = n; while (used.has(n.toLowerCase())) n = `${base.slice(0, 28)} ${i++}`; used.add(n.toLowerCase()); return n; };

// ---------------------------------------------------------------- charts (DrawingML), with cached values so they show before Excel recalculates
const plain = (c: Cell) => (c !== null && typeof c === 'object' && !(c instanceof Date) ? c.v : c);
const rich = (t: string, sz: number, b = false) => `<c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}" b="${b ? 1 : 0}"/></a:pPr><a:r><a:rPr lang="en-GB" sz="${sz}" b="${b ? 1 : 0}"><a:solidFill><a:srgbClr val="18181B"/></a:solidFill></a:rPr><a:t>${x(t)}</a:t></a:r></a:p></c:rich></c:tx>`;
const txPr = (sz: number) => `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}"><a:solidFill><a:srgbClr val="52525B"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="en-GB"/></a:p></c:txPr>`;
const fill = (hex: string) => `<a:solidFill><a:srgbClr val="${hex.replace('#', '').toUpperCase()}"/></a:solidFill>`;
function chartXml(ch: Chart, sheet: string, rows: Cell[][]) {
  const ref = (c: number) => `'${sheet.replace(/'/g, "''")}'!$${col(c)}$${FIRST_ROW + ch.from}:$${col(c)}$${FIRST_ROW + ch.to}`;
  const data = rows.slice(ch.from, ch.to + 1);
  const pts = (vals: unknown[]) => vals.map((v, i) => `<c:pt idx="${i}"><c:v>${x(String(v ?? ''))}</c:v></c:pt>`).join('');
  const catVals = data.map((r) => plain(r[ch.cat]));
  const cat = ch.dates
    ? `<c:cat><c:numRef><c:f>${x(ref(ch.cat))}</c:f><c:numCache><c:formatCode>d mmm</c:formatCode><c:ptCount val="${data.length}"/>${pts(catVals.map((v) => (v instanceof Date ? serial(v) : v)))}</c:numCache></c:numRef></c:cat>`
    : `<c:cat><c:strRef><c:f>${x(ref(ch.cat))}</c:f><c:strCache><c:ptCount val="${data.length}"/>${pts(catVals)}</c:strCache></c:strRef></c:cat>`;
  const val = `<c:val><c:numRef><c:f>${x(ref(ch.val))}</c:f><c:numCache><c:formatCode>${ch.percent ? '0%' : 'General'}</c:formatCode><c:ptCount val="${data.length}"/>${pts(data.map((r) => plain(r[ch.val]) ?? 0))}</c:numCache></c:numRef></c:val>`;
  const colour = ch.colour ?? '#257DE0';
  const labels = (pos: string, pct = false) => `<c:dLbls><c:numFmt formatCode="${pct ? '0%' : 'General'}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${txPr(900)}${pos ? `<c:dLblPos val="${pos}"/>` : ''}<c:showLegendKey val="0"/><c:showVal val="${pct ? 0 : 1}"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="${pct ? 1 : 0}"/><c:showBubbleSize val="0"/></c:dLbls>`;
  const ser = (extra: string, lbl: string) => `<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>${x(ch.series)}</c:v></c:tx>${extra}${lbl}${cat}${val}${ch.kind === 'line' ? '<c:smooth val="0"/>' : ''}</c:ser>`;
  const grid = '<c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="E4E4E7"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>';
  const axLine = '<c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="A1A1AA"/></a:solidFill></a:ln></c:spPr>';
  const axes = (horizontal: boolean) => `<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="${horizontal ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? 'l' : 'b'}"/>${ch.dates ? '<c:numFmt formatCode="d mmm" sourceLinked="0"/>' : ''}<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>${axLine}${txPr(900)}<c:crossAx val="2"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`
    + `<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/><c:min val="0"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? 't' : 'l'}"/>${grid}<c:numFmt formatCode="${ch.percent ? '0%' : '0'}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${txPr(900)}<c:crossAx val="1"/><c:crosses val="${horizontal ? 'max' : 'autoZero'}"/><c:crossBetween val="between"/></c:valAx>`;
  let plot: string;
  if (ch.kind === 'pie') {
    const cs = ch.colours ?? [];
    const dpts = data.map((_, i) => `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/><c:spPr>${fill(cs[i % Math.max(1, cs.length)] ?? colour)}<a:ln w="19050"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></c:spPr></c:dPt>`).join('');
    plot = `<c:pieChart><c:varyColors val="1"/>${ser(dpts, labels('outEnd', true))}<c:firstSliceAng val="0"/></c:pieChart>`;
  } else if (ch.kind === 'line') {
    plot = `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${ser(`<c:spPr><a:ln w="28575" cap="rnd"><a:solidFill><a:srgbClr val="${colour.replace('#', '')}"/></a:solidFill><a:round/></a:ln></c:spPr><c:marker><c:symbol val="none"/></c:marker>`, '')}<c:marker val="1"/><c:axId val="1"/><c:axId val="2"/></c:lineChart>${axes(false)}`;
  } else {
    const h = ch.kind === 'bar';
    plot = `<c:barChart><c:barDir val="${h ? 'bar' : 'col'}"/><c:grouping val="clustered"/><c:varyColors val="0"/>${ser(`<c:spPr>${fill(colour)}</c:spPr><c:invertIfNegative val="0"/>`, data.length <= 40 ? labels('outEnd') : '')}<c:gapWidth val="${h ? 45 : 35}"/><c:axId val="1"/><c:axId val="2"/></c:barChart>${axes(h)}`;
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:roundedCorners val="0"/>
<c:chart><c:title>${rich(ch.title, 1200, true)}<c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>${plot}</c:plotArea>${ch.kind === 'pie' ? `<c:legend><c:legendPos val="r"/><c:overlay val="0"/>${txPr(900)}</c:legend>` : ''}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>
<c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="E4E4E7"/></a:solidFill></a:ln></c:spPr><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr><a:latin typeface="Calibri"/></a:defRPr></a:pPr><a:endParaRPr lang="en-GB"/></a:p></c:txPr></c:chartSpace>`;
}
function drawingXml(charts: Chart[], first: number, images: NonNullable<Sheet['images']> = []) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">${charts.map((ch, i) => `
<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>${ch.at.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${ch.at.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${ch.at.col + ch.at.cols}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${ch.at.row + ch.at.rows}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${first + i}" descr="${x(ch.title)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId${i + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`).join('')}${images.map((m, i) => `
<xdr:absoluteAnchor><xdr:pos x="${m.x * 9525}" y="${m.y * 9525}"/><xdr:ext cx="${m.w * 9525}" cy="${m.h * 9525}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${charts.length + i + 2}" name="Logo ${i + 1}" descr="${x(m.alt)}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rIdP${i + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="${m.x * 9525}" y="${m.y * 9525}"/><a:ext cx="${m.w * 9525}" cy="${m.h * 9525}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:absoluteAnchor>`).join('')}
</xdr:wsDr>`;
}

export function workbook(sheets: Sheet[], meta: { title: string; author: string }) {
  const used = new Set<string>(); const names = sheets.map((s) => sheetName(s.name, used));
  // drawing n belongs to the n-th sheet that has charts; charts are numbered across the workbook
  const drawn: { sheet: number; drawing: number; firstChart: number }[] = []; let chartNo = 1;
  sheets.forEach((s, i) => { if (s.charts?.length || s.images?.length) { drawn.push({ sheet: i, drawing: drawn.length + 1, firstChart: chartNo }); chartNo += s.charts?.length ?? 0; } });
  const chartParts = drawn.flatMap((d) => (sheets[d.sheet].charts ?? []).map((ch, k) => ({ n: d.firstChart + k, xml: chartXml(ch, names[d.sheet], sheets[d.sheet].rows) })));
  const q = (i: number) => `'${x(names[i]).replace(/'/g, "''")}'`;
  const defined = sheets.flatMap((s, i) => [
    ...(s.rows.length && !s.noFilter ? [`<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${q(i)}!$A$4:$${col(s.columns.length - 1)}$${4 + s.rows.length}</definedName>`] : []),
    ...(s.print ? [`<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${s.freeze ? `${q(i)}!$A:$${col(Math.max(0, s.freeze - 1))},` : ''}${q(i)}!$4:$4</definedName>`] : []),
  ]);
  const drawingOf = new Map(drawn.map((d) => [d.sheet, d.drawing]));
  const relsOf = (s: Sheet, i: number) => [
    ...(drawingOf.has(i) ? [`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${drawingOf.get(i)}.xml"/>`] : []),
    ...(s.links ?? []).flatMap((l, k) => (l.url && l.sheet === undefined ? [`<Relationship Id="rIdL${k}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${x(l.url)}" TargetMode="External"/>`] : [])),
  ];
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  return zip([
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}${drawn.map((d) => `<Override PartName="/xl/drawings/drawing${d.drawing}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`).join('')}${chartParts.map((c) => `<Override PartName="/xl/charts/chart${c.n}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
    { name: 'docProps/core.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${x(meta.title)}</dc:title><dc:creator>${x(meta.author)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created></cp:coreProperties>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${x(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${defined.length ? `<definedNames>${defined.join('')}</definedNames>` : ''}</workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: STYLES },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s, names) })),
    ...sheets.flatMap((s, i) => { const rels = relsOf(s, i); return rels.length ? [{ name: `xl/worksheets/_rels/sheet${i + 1}.xml.rels`, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>` }] : []; }),
    ...drawn.flatMap((d) => [
      ...(sheets[d.sheet].images ?? []).map((m, k) => ({ name: `xl/media/logo${d.drawing}-${k + 1}.png`, data: m.png })),
      { name: `xl/drawings/drawing${d.drawing}.xml`, data: drawingXml(sheets[d.sheet].charts ?? [], d.firstChart, sheets[d.sheet].images) },
      { name: `xl/drawings/_rels/drawing${d.drawing}.xml.rels`, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${(sheets[d.sheet].images ?? []).map((_, k) => `<Relationship Id="rIdP${k + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/logo${d.drawing}-${k + 1}.png"/>`).join('')}${(sheets[d.sheet].charts ?? []).map((_, k) => `<Relationship Id="rId${k + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${d.firstChart + k}.xml"/>`).join('')}</Relationships>` },
    ]),
    ...chartParts.map((c) => ({ name: `xl/charts/chart${c.n}.xml`, data: c.xml })),
  ]);
}
export const tone = (t: Tone) => S[t];

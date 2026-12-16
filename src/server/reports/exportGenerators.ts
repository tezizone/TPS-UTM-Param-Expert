import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';

export type ReportFormat = 'csv' | 'xlsx' | 'pdf' | 'json';

export interface ReportColumn {
  key: string;
  label: string;
  type: 'string' | 'number' | 'percentage' | 'datetime';
}

export interface ReportDataset {
  schemaVersion: string;
  reportTitle: string;
  reportType: string;
  workspaceName: string;
  projectName: string;
  trafficMode: 'live' | 'test';
  timezone: string;
  fromUtc: string;
  toUtc: string;
  generatedAtUtc: string;
  generatedAtLocal: string;
  summary: Record<string, string | number | null>;
  columns: ReportColumn[];
  rows: Array<Record<string, string | number | null>>;
}

export const REPORT_SCHEMA_VERSION = 'tps.report.v1';

/**
 * Mitigates spreadsheet formula injection (CSV/XLSX) by neutralizing any cell
 * beginning with '=', '+', '-', '@', tab, CR, or leading control/whitespace followed by formula triggers.
 */
export function sanitizeSpreadsheetFormula(value: string): string {
  if (/^[=+\-@\t\r]/.test(value) || /^[\s\u0000-\u001F]+[=+\-@]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

export function formatCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return String(value);
  }
  const safe = sanitizeSpreadsheetFormula(String(value));
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

function columnLetters(indexZeroBased: number): string {
  let idx = indexZeroBased;
  let letters = '';
  while (idx >= 0) {
    letters = String.fromCharCode((idx % 26) + 65) + letters;
    idx = Math.floor(idx / 26) - 1;
  }
  return letters;
}

// =====================================================================
// 1. STREAMING CSV GENERATOR
// =====================================================================

export function* generateCsvChunks(dataset: ReportDataset): Generator<string> {
  // Header row
  yield `${dataset.columns.map((c) => formatCsvCell(c.label)).join(',')}\r\n`;

  for (const row of dataset.rows) {
    const line = dataset.columns
      .map((col) => formatCsvCell(row[col.key]))
      .join(',');
    yield `${line}\r\n`;
  }
}

export function createCsvReadableStream(dataset: ReportDataset): Readable {
  return Readable.from(generateCsvChunks(dataset), { encoding: 'utf8' });
}

export function buildCsvBuffer(dataset: ReportDataset): Buffer {
  const parts: string[] = [];
  for (const chunk of generateCsvChunks(dataset)) {
    parts.push(chunk);
  }
  return Buffer.from(parts.join(''), 'utf8');
}

// =====================================================================
// 2. SCHEMA-VERSIONED JSON GENERATOR
// =====================================================================

export function buildJsonReportObject(dataset: ReportDataset) {
  return {
    schema_version: dataset.schemaVersion,
    generated_at_utc: dataset.generatedAtUtc,
    generated_at_local: dataset.generatedAtLocal,
    timezone: dataset.timezone,
    scope: {
      report_title: dataset.reportTitle,
      report_type: dataset.reportType,
      workspace_name: dataset.workspaceName,
      project_name: dataset.projectName,
      traffic_mode: dataset.trafficMode,
      from_utc: dataset.fromUtc,
      to_utc: dataset.toUtc,
    },
    summary: dataset.summary,
    row_count: dataset.rows.length,
    columns: dataset.columns,
    rows: dataset.rows,
  };
}

export function buildJsonBuffer(dataset: ReportDataset): Buffer {
  return Buffer.from(JSON.stringify(buildJsonReportObject(dataset), null, 2), 'utf8');
}

// =====================================================================
// 3. TYPED XLSX (OpenXML ZIP) GENERATOR — ZERO EXTERNAL DEPS
// =====================================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipArchive(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed);
    const crc = crc32(uncompressed);

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // deflate compression
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5421, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localChunks.push(localHeader, nameBuf, compressed);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // deflate
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDir.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDir, endRecord]);
}

function renderXlsxCell(
  ref: string,
  val: string | number | null | undefined,
  colType: ReportColumn['type'],
  styleIdx = 0
): string {
  if (val === null || val === undefined || val === '') {
    return `<c r="${ref}" s="${styleIdx}" t="inlineStr"><is><t></t></is></c>`;
  }
  if ((colType === 'number' || colType === 'percentage') && typeof val === 'number' && Number.isFinite(val)) {
    return `<c r="${ref}" s="${styleIdx}" t="n"><v>${val}</v></c>`;
  }
  const safeText = sanitizeSpreadsheetFormula(String(val));
  return `<c r="${ref}" s="${styleIdx}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(safeText)}</t></is></c>`;
}

export function buildXlsxBuffer(dataset: ReportDataset): Buffer {
  // Sheet 1: Report Data
  const dataRowsXml: string[] = [];
  const headerCells = dataset.columns
    .map((col, idx) => renderXlsxCell(`${columnLetters(idx)}1`, col.label, 'string', 1))
    .join('');
  dataRowsXml.push(`<row r="1">${headerCells}</row>`);

  dataset.rows.forEach((row, rIdx) => {
    const rowNum = rIdx + 2;
    const cells = dataset.columns
      .map((col, cIdx) => renderXlsxCell(`${columnLetters(cIdx)}${rowNum}`, row[col.key], col.type, 0))
      .join('');
    dataRowsXml.push(`<row r="${rowNum}">${cells}</row>`);
  });

  const sheet1Xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<sheetData>${dataRowsXml.join('')}</sheetData>` +
    `</worksheet>`;

  // Sheet 2: Metadata & Summary
  const metaPairs: Array<[string, string | number | null]> = [
    ['Schema Version', dataset.schemaVersion],
    ['Report Title', dataset.reportTitle],
    ['Report Type', dataset.reportType],
    ['Workspace', dataset.workspaceName],
    ['Project', dataset.projectName],
    ['Traffic Mode', dataset.trafficMode],
    ['Display Timezone', dataset.timezone],
    ['Range From (UTC)', dataset.fromUtc],
    ['Range To (UTC)', dataset.toUtc],
    ['Generated At (UTC)', dataset.generatedAtUtc],
    ['Generated At (Local)', dataset.generatedAtLocal],
    ['Total Rows', dataset.rows.length],
    ...Object.entries(dataset.summary).map(([k, v]) => [k, v] as [string, string | number | null]),
  ];

  const sheet2RowsXml = metaPairs
    .map(([label, value], idx) => {
      const rowNum = idx + 1;
      const valType = typeof value === 'number' ? 'number' : 'string';
      return `<row r="${rowNum}">${renderXlsxCell(`A${rowNum}`, label, 'string', 1)}${renderXlsxCell(`B${rowNum}`, value, valType, 0)}</row>`;
    })
    .join('');

  const sheet2Xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetData>${sheet2RowsXml}</sheetData>` +
    `</worksheet>`;

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets>` +
    `<sheet name="Report Data" sheetId="1" r:id="rId1"/>` +
    `<sheet name="Summary &amp; Scope" sheetId="2" r:id="rId2"/>` +
    `</sheets>` +
    `</workbook>`;

  const workbookRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2"><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="10"/><name val="Calibri"/></font></fonts>` +
    `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>` +
    `</styleSheet>`;

  return buildZipArchive([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRelsXml, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRelsXml, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(stylesXml, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheet1Xml, 'utf8') },
    { name: 'xl/worksheets/sheet2.xml', data: Buffer.from(sheet2Xml, 'utf8') },
  ]);
}

// =====================================================================
// 4. PAGINATED PDF 1.4 GENERATOR — ZERO EXTERNAL DEPS
// =====================================================================

function escapePdfText(input: string): string {
  const ascii = input
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
  return ascii;
}

function fitCellText(value: string | number | null | undefined, maxChars: number): string {
  if (value === null || value === undefined || value === '') return '-';
  const str = String(value).replace(/[\r\n\t]+/g, ' ');
  if (str.length <= maxChars) return str;
  return `${str.slice(0, Math.max(1, maxChars - 3))}...`;
}

export function buildPaginatedPdfBuffer(dataset: ReportDataset): Buffer {
  // Landscape Letter: 792 x 612 pt
  const pageWidth = 792;
  const pageHeight = 612;
  const marginX = 36;
  const usableWidth = pageWidth - marginX * 2;

  const displayCols = dataset.columns.slice(0, 8);
  const colCharBudget = Math.max(10, Math.floor(114 / Math.max(1, displayCols.length)));
  const colStepX = usableWidth / Math.max(1, displayCols.length);

  const rowsPerFirstPage = 24;
  const rowsPerNextPage = 32;

  const pagesRows: Array<Array<Record<string, string | number | null>>> = [];
  if (dataset.rows.length === 0) {
    pagesRows.push([]);
  } else {
    pagesRows.push(dataset.rows.slice(0, rowsPerFirstPage));
    let cursor = rowsPerFirstPage;
    while (cursor < dataset.rows.length) {
      pagesRows.push(dataset.rows.slice(cursor, cursor + rowsPerNextPage));
      cursor += rowsPerNextPage;
    }
  }

  const totalPages = pagesRows.length;
  const objects: string[] = [];

  // Obj 1: Catalog, Obj 2: Pages, Obj 3: Helvetica, Obj 4: Helvetica-Bold, Obj 5: Courier
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(''); // placeholder for /Pages
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
  objects.push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n');
  objects.push('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n');

  const pageObjectIds: number[] = [];

  pagesRows.forEach((rowsSlice, pageIndex) => {
    const cmds: string[] = [];
    const pageNum = pageIndex + 1;

    // Title Bar
    cmds.push('BT');
    cmds.push('/F2 13 Tf');
    cmds.push(`36 574 Td (${escapePdfText(dataset.reportTitle)}) Tj`);
    cmds.push('ET');

    cmds.push('BT');
    cmds.push('/F1 8 Tf');
    cmds.push(
      `36 558 Td (${escapePdfText(
        `Workspace: ${dataset.workspaceName} | Project: ${dataset.projectName} | Mode: ${dataset.trafficMode.toUpperCase()} | TZ: ${dataset.timezone}`
      )}) Tj`
    );
    cmds.push('ET');

    let tableTopY = 532;
    if (pageIndex === 0) {
      cmds.push('BT');
      cmds.push('/F1 8 Tf');
      cmds.push(
        `36 544 Td (${escapePdfText(
          `Range UTC: ${dataset.fromUtc} to ${dataset.toUtc} | Rows: ${dataset.rows.length} | Schema: ${dataset.schemaVersion}`
        )}) Tj`
      );
      cmds.push('ET');

      const summaryLine = Object.entries(dataset.summary)
        .slice(0, 6)
        .map(([k, v]) => `${k}: ${v ?? '-'}`)
        .join('  |  ');
      if (summaryLine) {
        cmds.push('BT');
        cmds.push('/F3 7.5 Tf');
        cmds.push(`36 528 Td (${escapePdfText(fitCellText(summaryLine, 128))}) Tj`);
        cmds.push('ET');
      }
      tableTopY = 506;
    }

    // Divider line above headers
    cmds.push('0.8 w');
    cmds.push(`36 ${tableTopY + 12} m ${pageWidth - 36} ${tableTopY + 12} l S`);

    // Column Headers
    displayCols.forEach((col, cIdx) => {
      const x = Math.round(marginX + cIdx * colStepX);
      cmds.push('BT');
      cmds.push('/F2 8 Tf');
      cmds.push(`${x} ${tableTopY} Td (${escapePdfText(fitCellText(col.label, colCharBudget))}) Tj`);
      cmds.push('ET');
    });

    cmds.push('0.5 w');
    cmds.push(`36 ${tableTopY - 5} m ${pageWidth - 36} ${tableTopY - 5} l S`);

    if (rowsSlice.length === 0) {
      cmds.push('BT');
      cmds.push('/F1 9 Tf');
      cmds.push(`36 ${tableTopY - 24} Td (No matching records found for this filter and traffic mode.) Tj`);
      cmds.push('ET');
    } else {
      rowsSlice.forEach((row, rIdx) => {
        const y = tableTopY - 19 - rIdx * 14;
        displayCols.forEach((col, cIdx) => {
          const x = Math.round(marginX + cIdx * colStepX);
          const cellText = fitCellText(row[col.key], colCharBudget);
          cmds.push('BT');
          cmds.push('/F3 7.5 Tf');
          cmds.push(`${x} ${y} Td (${escapePdfText(cellText)}) Tj`);
          cmds.push('ET');
        });
      });
    }

    // Footer
    cmds.push('0.5 w');
    cmds.push('36 34 m 756 34 l S');
    cmds.push('BT');
    cmds.push('/F1 8 Tf');
    cmds.push(
      `36 22 Td (${escapePdfText(
        `TPS-UTM-Param Expert · Generated ${dataset.generatedAtLocal} (${dataset.timezone}) · Page ${pageNum} of ${totalPages}`
      )}) Tj`
    );
    cmds.push('ET');

    const streamStr = cmds.join('\n');
    const contentObjId = objects.length + 1;
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${Buffer.byteLength(streamStr, 'utf8')} >>\nstream\n${streamStr}\nendstream\nendobj\n`
    );

    const pageObjId = objects.length + 1;
    pageObjectIds.push(pageObjId);
    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
    );
  });

  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjectIds.length} >>\nendobj\n`;

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  const offsets: number[] = [0];
  let bytePos = chunks[0].length;

  for (const objStr of objects) {
    offsets.push(bytePos);
    const buf = Buffer.from(objStr, 'latin1');
    chunks.push(buf);
    bytePos += buf.length;
  }

  const xrefStart = bytePos;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i <= objects.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer =
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(Buffer.from(xrefLines.join('') + trailer, 'latin1'));

  return Buffer.concat(chunks);
}

// =====================================================================
// UNIFIED ARTIFACT BUILDER
// =====================================================================

export function renderReportArtifact(
  dataset: ReportDataset,
  format: ReportFormat
): {
  buffer: Buffer;
  mimeType: string;
  extension: string;
  sha256: string;
  byteSize: number;
} {
  let buffer: Buffer;
  let mimeType: string;
  let extension: string;

  switch (format) {
    case 'csv':
      buffer = buildCsvBuffer(dataset);
      mimeType = 'text/csv; charset=utf-8';
      extension = 'csv';
      break;
    case 'xlsx':
      buffer = buildXlsxBuffer(dataset);
      mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      extension = 'xlsx';
      break;
    case 'pdf':
      buffer = buildPaginatedPdfBuffer(dataset);
      mimeType = 'application/pdf';
      extension = 'pdf';
      break;
    case 'json':
      buffer = buildJsonBuffer(dataset);
      mimeType = 'application/json; charset=utf-8';
      extension = 'json';
      break;
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return {
    buffer,
    mimeType,
    extension,
    sha256,
    byteSize: buffer.length,
  };
}

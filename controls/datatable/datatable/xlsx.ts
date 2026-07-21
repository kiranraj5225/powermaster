// ============================================================================
// Minimal .xlsx writer.
//
// Produces a real Excel workbook without pulling in a spreadsheet library — the
// bundle is already over the recommended size and an export path does not justify
// another few hundred kilobytes. Entries are stored uncompressed (ZIP method 0),
// which is a valid archive Excel reads directly and keeps this to arithmetic.
// ============================================================================

export interface XlsxColumn {
  key: string;
  label: string;
}

export type XlsxCell = string | number | boolean | null | undefined;

// ----------------------------------------------------------------------------
// CRC32 — required by the ZIP entry headers.
// ----------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ----------------------------------------------------------------------------
// XML helpers
// ----------------------------------------------------------------------------

function stripIllegalXmlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    // Tab, newline and carriage return are the only control characters XML 1.0 permits;
    // any other control byte makes Excel reject the whole file.
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) continue;
    out += value[i];
  }
  return out;
}

function escapeXml(value: string): string {
  return stripIllegalXmlChars(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** 0 -> A, 25 -> Z, 26 -> AA. */
export function columnLetter(index: number): string {
  let n = index;
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/**
 * True only for values Excel should treat as numeric. Strings that merely look like
 * numbers are left as text so identifiers keep their leading zeros and long account
 * numbers are not rounded into scientific notation.
 */
function isNumeric(value: XlsxCell): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function cellXml(ref: string, value: XlsxCell): string {
  if (value == null || value === "") return "";
  if (isNumeric(value)) return `<c r="${ref}"><v>${value}</v></c>`;
  if (typeof value === "boolean") return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
  // Inline strings avoid a shared-strings part entirely.
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`;
}

function sheetXml(columns: XlsxColumn[], rows: XlsxCell[][]): string {
  const parts: string[] = [];

  const headerCells = columns.map((col, i) => cellXml(`${columnLetter(i)}1`, col.label)).join("");
  parts.push(`<row r="1">${headerCells}</row>`);

  rows.forEach((row, r) => {
    const rowNumber = r + 2;
    const cells = columns
      .map((_, c) => cellXml(`${columnLetter(c)}${rowNumber}`, row[c]))
      .join("");
    parts.push(`<row r="${rowNumber}">${cells}</row>`);
  });

  // A width per column keeps the sheet readable instead of every column at default.
  const cols = columns
    .map((_, i) => `<col min="${i + 1}" max="${i + 1}" width="22" customWidth="1"/>`)
    .join("");

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<cols>${cols}</cols>` +
    `<sheetData>${parts.join("")}</sheetData>` +
    `</worksheet>`
  );
}

// ----------------------------------------------------------------------------
// ZIP container
// ----------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  size: number;
  crc: number;
  offset: number;
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function writeUint16(target: number[], value: number): void {
  target.push(value & 0xff, (value >>> 8) & 0xff);
}

function writeUint32(target: number[], value: number): void {
  target.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

/** DOS time/date, as the ZIP header format requires. */
function dosDateTime(date: Date): { time: number; date: number } {
  const time =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    (Math.floor(date.getSeconds() / 2) & 0x1f);
  const d =
    (((date.getFullYear() - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { time, date: d };
}

export function zipStore(files: { name: string; content: string }[]): Blob {
  const stamp = dosDateTime(new Date());
  const entries: ZipEntry[] = [];
  const chunks: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const data = utf8(file.content);
    const nameBytes = utf8(file.name);
    const crc = crc32(data);

    const header: number[] = [];
    writeUint32(header, 0x04034b50); // local file header
    writeUint16(header, 20); // version needed
    writeUint16(header, 0x0800); // UTF-8 filename flag
    writeUint16(header, 0); // method: stored
    writeUint16(header, stamp.time);
    writeUint16(header, stamp.date);
    writeUint32(header, crc);
    writeUint32(header, data.length); // compressed size == uncompressed
    writeUint32(header, data.length);
    writeUint16(header, nameBytes.length);
    writeUint16(header, 0); // extra length

    const headerBytes = new Uint8Array(header);
    chunks.push(headerBytes, nameBytes, data);
    entries.push({ name: file.name, size: data.length, crc, offset });
    offset += headerBytes.length + nameBytes.length + data.length;
  }

  const centralStart = offset;
  for (const entry of entries) {
    const nameBytes = utf8(entry.name);
    const record: number[] = [];
    writeUint32(record, 0x02014b50); // central directory header
    writeUint16(record, 20); // version made by
    writeUint16(record, 20); // version needed
    writeUint16(record, 0x0800);
    writeUint16(record, 0); // method: stored
    writeUint16(record, stamp.time);
    writeUint16(record, stamp.date);
    writeUint32(record, entry.crc);
    writeUint32(record, entry.size);
    writeUint32(record, entry.size);
    writeUint16(record, nameBytes.length);
    writeUint16(record, 0); // extra
    writeUint16(record, 0); // comment
    writeUint16(record, 0); // disk number start
    writeUint16(record, 0); // internal attributes
    writeUint32(record, 0); // external attributes
    writeUint32(record, entry.offset);

    const recordBytes = new Uint8Array(record);
    chunks.push(recordBytes, nameBytes);
    offset += recordBytes.length + nameBytes.length;
  }

  const end: number[] = [];
  writeUint32(end, 0x06054b50); // end of central directory
  writeUint16(end, 0); // this disk
  writeUint16(end, 0); // disk with central directory
  writeUint16(end, entries.length);
  writeUint16(end, entries.length);
  writeUint32(end, offset - centralStart); // central directory size
  writeUint32(end, centralStart); // central directory offset
  writeUint16(end, 0); // comment length
  chunks.push(new Uint8Array(end));

  return new Blob(chunks as BlobPart[], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

// ----------------------------------------------------------------------------
// Workbook assembly
// ----------------------------------------------------------------------------

/** Excel rejects these characters in a sheet name, and caps it at 31 characters. */
function safeSheetName(name: string): string {
  const cleaned = name.replace(/[\\/?*[\]:]/g, " ").trim();
  return (cleaned || "Sheet1").slice(0, 31);
}

export function xlsxParts(
  columns: XlsxColumn[],
  rows: XlsxCell[][],
  sheetName = "Sheet1",
): { name: string; content: string }[] {
  const sheet = safeSheetName(sheetName);
  return [
    {
      name: "[Content_Types].xml",
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
        `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
        `</Types>`,
    },
    {
      name: "_rels/.rels",
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
        `</Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
        `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        `<sheets><sheet name="${escapeXml(sheet)}" sheetId="1" r:id="rId1"/></sheets>` +
        `</workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
        `</Relationships>`,
    },
    { name: "xl/worksheets/sheet1.xml", content: sheetXml(columns, rows) },
  ];
}

export function buildXlsx(columns: XlsxColumn[], rows: XlsxCell[][], sheetName = "Sheet1"): Blob {
  return zipStore(xlsxParts(columns, rows, sheetName));
}

/** Hands the workbook to the browser as a download. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  // Revoking immediately can cancel the download in some browsers.
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

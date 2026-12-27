// src/common/utils/spreadsheet.util.ts
//
// قراءة ملف جدول رفعه المستخدم (Excel xlsx أو CSV) إلى صفوف خلايا — لاستيراد
// البصمات وكشوف شركات الشحن وغيرها. ملف xls القديم يُرفض برسالة واضحة.
import { BadRequestException } from '@nestjs/common';
import { Workbook, type CellValue } from 'exceljs';

/** خلية كما قُرئت: نص، رقم، تاريخ (Excel)، أو فارغة */
export type Cell = string | number | Date | null;

export interface SpreadsheetLimits {
  /** أقصى حجم بالبايت (الافتراضي 5 ميجا) */
  maxBytes?: number;
  /** أقصى عدد صفوف */
  maxRows: number;
}

export const SPREADSHEET_MAX_BYTES = 5 * 1024 * 1024;

export async function readSpreadsheet(
  file: Express.Multer.File | undefined,
  limits: SpreadsheetLimits,
): Promise<Cell[][]> {
  const maxBytes = limits.maxBytes ?? SPREADSHEET_MAX_BYTES;
  if (!file?.buffer?.length) throw new BadRequestException('الملف مطلوب');
  if (file.size > maxBytes) {
    throw new BadRequestException(
      `حجم الملف أكبر من ${Math.round(maxBytes / 1024 / 1024)} ميجا`,
    );
  }
  const head = file.buffer.subarray(0, 4);
  // ملف Excel القديم (.xls): مكتبتنا لا تقرؤه
  if (head.equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
    throw new BadRequestException(
      'صيغة xls القديمة غير مدعومة: افتح الملف واحفظه بصيغة xlsx أو csv',
    );
  }

  const rows = head.subarray(0, 2).equals(Buffer.from('PK'))
    ? await readXlsx(file.buffer)
    : readCsv(file.buffer);
  if (rows.length === 0) throw new BadRequestException('الملف فارغ');
  if (rows.length > limits.maxRows) {
    throw new BadRequestException(
      `الملف أكبر من ${limits.maxRows} صف: قسّمه على أكثر من ملف`,
    );
  }
  return rows;
}

async function readXlsx(buffer: Buffer): Promise<Cell[][]> {
  const workbook = new Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new BadRequestException('تعذّرت قراءة ملف Excel');
  }
  const sheet = workbook.worksheets.find((ws) => ws.actualRowCount > 0);
  if (!sheet) return [];
  const rows: Cell[][] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const cells: Cell[] = [];
    for (let col = 1; col <= row.cellCount; col++) {
      cells.push(fromExcel(row.getCell(col).value));
    }
    rows.push(cells);
  });
  return rows;
}

function fromExcel(value: CellValue): Cell {
  if (value === null || value === undefined) return null;
  if (value instanceof Date || typeof value === 'number') return value;
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'object') {
    if ('result' in value) return fromExcel(value.result);
    if ('richText' in value) {
      return value.richText
        .map((part) => part.text)
        .join('')
        .trim();
    }
    if ('text' in value) return String(value.text).trim();
  }
  return null;
}

/** CSV بفاصلة أو فاصلة منقوطة أو tab، مع النصوص بين علامتي تنصيص */
function readCsv(buffer: Buffer): Cell[][] {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = [',', ';', '\t'].reduce((best, candidate) =>
    firstLine.split(candidate).length > firstLine.split(best).length
      ? candidate
      : best,
  );

  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let field = '';
  let quoted = false;
  const pushField = () => {
    row.push(field.trim() === '' ? null : field.trim());
    field = '';
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      pushField();
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      pushField();
      if (row.some((cell) => cell !== null)) rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  pushField();
  if (row.some((cell) => cell !== null)) rows.push(row);
  return rows;
}

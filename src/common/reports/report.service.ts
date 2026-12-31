// src/common/reports/report.service.ts
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { Response } from 'express';
import * as ExcelJS from 'exceljs';
import * as puppeteer from 'puppeteer';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { currentTenantId } from '../context/tenant-context';

export type ReportFormat = 'excel' | 'pdf';

export interface ReportColumn {
  header: string;
  key: string;
  /** في الـ PDF: يُحذف العمود إن كان فارغاً أو صفراً في كل الصفوف */
  hideEmpty?: boolean;
  /** في الـ PDF: نص طويل يُكتب سطراً كاملاً تحت صفه بدل عمود ضيق */
  note?: boolean;
}

export type ReportCell = string | number | boolean | null | undefined;
export type ReportRow = Record<string, ReportCell>;

export interface ReportDefinition {
  rows: ReportRow[];
  columns: ReportColumn[];
  /** صفوف الإجمالي: آخر الجدول بخط بارز، ولا تُعدّ من السجلات */
  totals?: ReportRow[];
  /** عنوان التقرير (يظهر في الـ PDF) */
  title: string;
}

/** أعمدة تقارير "البيان / القيمة" المستخدمة في تصدير سجل واحد */
export const DETAIL_COLUMNS: ReportColumn[] = [
  { header: 'البيان', key: 'label' },
  { header: 'القيمة', key: 'value' },
];

const REPORT_FILE_META: Record<
  ReportFormat,
  { contentType: string; extension: string }
> = {
  excel: {
    contentType:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    extension: 'xlsx',
  },
  pdf: { contentType: 'application/pdf', extension: 'pdf' },
};

/** يمنع حقن HTML داخل قالب الـ PDF (القيم تأتي من بيانات يُدخلها المستخدمون) */
function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function assertReportFormat(
  format: string,
): asserts format is ReportFormat {
  if (format !== 'excel' && format !== 'pdf') {
    throw new BadRequestException('نوع التصدير غير مدعوم');
  }
}

/** يضبط ترويسات التنزيل ويرسل الملف — `filename` بدون امتداد */
export function sendReportBuffer(
  res: Response,
  format: ReportFormat,
  filename: string,
  buffer: Buffer,
): void {
  const { contentType, extension } = REPORT_FILE_META[format];
  res.setHeader('Content-Type', contentType);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename=${filename}.${extension}`,
  );
  res.send(buffer);
}

const EMPTY_CELL = /^(?:0(?:\.0+)?|-|—|)$/;
const isEmptyCell = (value: ReportCell): boolean =>
  value === null ||
  value === undefined ||
  EMPTY_CELL.test(String(value).trim());

/** رقم أو تاريخ أو كود: لا ينكسر على سطرين، واتجاهه من اليسار */
const isPlainCell = (text: string): boolean =>
  text.length <= 28 && !/[\u0600-\u06FF]/.test(text);

/** عرض A4 بالبكسل (96 نقطة للبوصة) */
const PAGE_WIDTH = { portrait: 794, landscape: 1123 } as const;
/** أكثر من هذا عدداً يبدأ بالعرض مباشرة */
const PORTRAIT_COLUMNS = 8;

@Injectable()
export class ReportService {
  private readonly logger = new Logger(ReportService.name);

  constructor(private readonly dataSource: DataSource) {}

  /** يولّد التقرير بالصيغة المطلوبة (يرفض أي صيغة غير مدعومة بـ 400) */
  async generate(format: string, report: ReportDefinition): Promise<Buffer> {
    assertReportFormat(format);
    return format === 'excel'
      ? this.generateExcel(report.rows, report.columns, report.totals)
      : this.generatePdf(
          report.rows,
          report.columns,
          report.title,
          report.totals,
        );
  }

  /**
   * المسار الموحّد لكل endpoints التصدير: توليد + ترويسات + إرسال.
   * `filename` بدون امتداد.
   */
  async sendReport(
    res: Response,
    format: string,
    report: ReportDefinition & { filename: string },
  ): Promise<void> {
    assertReportFormat(format);
    const buffer = await this.generate(format, report);
    sendReportBuffer(res, format, report.filename, buffer);
  }

  // ✅ ألوان الهوية البصرية لـ STB
  private readonly brand = {
    primary: '#0a4fa8',
    primaryLight: '#1a6fd4',
    primaryDark: '#062d6b',
    accent: '#00aaff',
    accentGlow: '#00d4ff',
    dark: '#0d1117',
    surface: '#111827',
    surface2: '#1a2332',
    border: '#1e3a5f',
    textPrimary: '#e8f1ff',
    textSecondary: '#7a9cc4',
    textMuted: '#4a6a8a',
    success: '#10b981',
    warning: '#f59e0b',
    danger: '#ef4444',
  };

  /**
   * ✅ قراءة اللوجو وتحويله لـ Base64 لضمان ظهوره في Puppeteer
   */
  private getLogoBase64(): string {
    try {
      // البحث عن اللوجو في مجلد assets بجوار package.json
      const logoPath = path.join(process.cwd(), 'assets', 'logo.png');

      if (!fs.existsSync(logoPath)) {
        this.logger.warn(`لم يتم العثور على اللوجو في: ${logoPath}`);
        return '';
      }

      const imageBuffer = fs.readFileSync(logoPath);
      return `data:image/png;base64,${imageBuffer.toString('base64')}`;
    } catch (error) {
      this.logger.error('خطأ في قراءة ملف اللوجو', error);
      return '';
    }
  }

  /**
   * هوية الشركة صاحبة الطلب (اسمها وشعارها) — من سياق الطلب. null خارج طلب
   * شركة (مالك النظام، مهمة مجدولة): يبقى رأس التقرير بهوية STB.
   */
  private async companyBranding(): Promise<{
    companyName: string;
    logo: string | null;
  } | null> {
    const tenantId = currentTenantId();
    if (!tenantId) return null;
    try {
      const [row] = await this.dataSource.query<
        { companyName: string; logo: string | null }[]
      >(
        `SELECT "companyName", "logo_url" AS "logo" FROM tenants WHERE "id" = $1`,
        [tenantId],
      );
      return row ?? null;
    } catch (error) {
      this.logger.warn(`تعذر قراءة هوية الشركة للتقرير: ${String(error)}`);
      return null;
    }
  }

  /** أعمدة الجدول في الـ PDF: بلا الملاحظات (سطر تحت صفها) والفارغ كله */
  private visibleColumns(
    data: ReportRow[],
    columns: ReportColumn[],
  ): ReportColumn[] {
    return columns.filter(
      (c) =>
        !c.note &&
        !(c.hideEmpty && data.every((row) => isEmptyCell(row[c.key]))),
    );
  }

  private buildHtmlTemplate(
    data: ReportRow[],
    columns: ReportColumn[],
    title: string,
    company: { companyName: string; logo: string | null } | null = null,
    totals: ReportRow[] = [],
  ): string {
    const b = this.brand;
    const logoBase64 = this.getLogoBase64();

    // شعار الشركة إن رفعته (على خلفية بيضاء: قد يكون داكناً)، وإلا شعار STB
    const logoImg = company?.logo
      ? `<img src="${escapeHtml(company.logo)}" class="logo logo--company" alt="" />`
      : logoBase64
        ? `<img src="${logoBase64}" class="logo" alt="STB Logo" />`
        : `<div class="logo-fallback">STB</div>`;
    const headerName = company
      ? escapeHtml(company.companyName)
      : 'STB ERP System';
    const headerTagline = company
      ? 'تقرير صادر عبر نظام STB ERP'
      : 'نظام إدارة المؤسسات';

    const shown = this.visibleColumns(data, columns);
    const noteColumns = columns.filter((c) => c.note);
    const tableHeaders = shown
      .map((c) => `<th>${escapeHtml(c.header)}</th>`)
      .join('');
    const cellsOf = (row: ReportRow) =>
      shown
        .map((c) => {
          const text = String(row[c.key] ?? '—');
          return isPlainCell(text)
            ? `<td class="plain"><bdi dir="ltr">${escapeHtml(text)}</bdi></td>`
            : `<td>${escapeHtml(text)}</td>`;
        })
        .join('');
    // كل سجل في tbody: لا ينفصل سطر ملاحظاته عنه عند آخر الصفحة
    const tableRows = data
      .map((row, i) => {
        const notes = noteColumns
          .filter((c) => !isEmptyCell(row[c.key]))
          .map(
            (c) =>
              `<tr class="note"><td colspan="${shown.length}"><b>${escapeHtml(c.header)}:</b> ${escapeHtml(row[c.key])}</td></tr>`,
          )
          .join('');
        return `<tbody class="record${i % 2 ? ' record--alt' : ''}"><tr>${cellsOf(row)}</tr>${notes}</tbody>`;
      })
      .join('');
    const totalRows = totals.length
      ? `<tbody class="totals">${totals
          .map((row) => `<tr>${cellsOf(row)}</tr>`)
          .join('')}</tbody>`
      : '';

    const issueDate = new Date().toLocaleDateString('ar-EG-u-nu-latn', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    return `
      <!DOCTYPE html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="UTF-8" />
        <style>
          @import url('https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap');

          :root {
            --primary: ${b.primary};
            --primary-light: ${b.primaryLight};
            --primary-dark: ${b.primaryDark};
            --accent: ${b.accent};
            --accent-glow: ${b.accentGlow};
            --dark: ${b.dark};
            --surface: ${b.surface};
            --surface-2: ${b.surface2};
            --border: ${b.border};
            --text-secondary: ${b.textSecondary};
            --text-muted: ${b.textMuted};
          }

          /* الهوامش من هنا لا من المتصفح: الرأس يملأ أول صفحة، وما بعدها بهامش */
          @page {
            margin: 12mm 0 13mm;
            @bottom-center {
              content: "صفحة " counter(page) " من " counter(pages);
              font: 9px Arial, sans-serif;
              color: #7a9cc4;
            }
          }
          @page :first { margin-top: 0; }

          * { margin: 0; padding: 0; box-sizing: border-box; }

          body {
            font-family: 'Cairo', Arial, sans-serif;
            direction: rtl;
            color: #1c2b3a;
            background: #fff;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }

          /* ===== Header ===== */
          .report-header {
            position: relative;
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 22px 34px;
            background: linear-gradient(135deg, var(--primary-dark) 0%, var(--primary) 55%, var(--primary-light) 100%);
            overflow: hidden;
          }

          .report-header::before {
            content: "";
            position: absolute;
            inset: 0;
            background: repeating-linear-gradient(
              65deg,
              rgba(199, 211, 224, 0.08) 0px,
              rgba(199, 211, 224, 0.08) 2px,
              transparent 2px,
              transparent 14px
            );
            pointer-events: none;
          }

          .report-header::after {
            content: "";
            position: absolute;
            top: -60px;
            left: -60px;
            width: 180px;
            height: 180px;
            background: radial-gradient(circle, rgba(0, 212, 255, 0.35) 0%, transparent 70%);
            filter: blur(6px);
          }

          .report-header__brand {
            display: flex;
            align-items: center;
            gap: 14px;
            z-index: 1;
          }

          /* ✅ تم إزالة filter: brightness(0) invert(1) الذي كان يسبب المشكلة */
          .logo { 
            height: 50px; 
            width: auto;
            object-fit: contain; 
          }
          
          .logo--company {
            max-width: 140px;
            padding: 4px 8px;
            background: #fff;
            border-radius: 8px;
          }

          .logo-fallback {
            font-weight: 800;
            font-size: 20px;
            letter-spacing: 2px;
            color: #fff;
            border: 2px solid rgba(255,255,255,0.6);
            padding: 6px 12px;
            border-radius: 8px;
          }

          .report-header__meta {
            display: flex;
            flex-direction: column;
            gap: 2px;
          }
          .report-header__company {
            color: #fff;
            font-weight: 700;
            font-size: 15px;
          }
          .report-header__tagline {
            color: rgba(232, 241, 255, 0.75);
            font-size: 11px;
          }

          .report-header__badge {
            z-index: 1;
            font-size: 11px;
            font-weight: 700;
            color: var(--accent-glow);
            border: 1px solid rgba(0, 212, 255, 0.5);
            background: rgba(0, 170, 255, 0.12);
            padding: 5px 14px;
            border-radius: 999px;
            letter-spacing: 0.5px;
          }

          .report-header__underline {
            height: 3px;
            background: linear-gradient(90deg, var(--accent) 0%, var(--accent-glow) 50%, transparent 100%);
            box-shadow: 0 0 10px rgba(0, 212, 255, 0.6);
          }

          /* ===== Title Block ===== */
          .report-title {
            padding: 26px 34px 14px;
          }
          .report-title h1 {
            font-size: 21px;
            font-weight: 800;
            color: var(--primary-dark);
            letter-spacing: 0.2px;
          }
          .report-title__underline {
            width: 60px;
            height: 4px;
            border-radius: 4px;
            margin-top: 8px;
            background: linear-gradient(90deg, var(--accent), var(--accent-glow));
            box-shadow: 0 0 8px rgba(0, 170, 255, 0.4);
          }
          .report-meta-row {
            display: flex;
            gap: 20px;
            margin-top: 12px;
            font-size: 11.5px;
            color: var(--text-secondary);
          }
          .report-meta-row span {
            display: flex;
            align-items: center;
            gap: 6px;
          }
          .report-meta-row span::before {
            content: "";
            width: 6px;
            height: 6px;
            border-radius: 50%;
            background: var(--accent);
          }

          /* ===== Table Card ===== */
          .report-card {
            margin: 0 24px 24px;
            border: 1px solid #dbe6f2;
          }

          /* --cell: حجم خط الجدول، يصغّره fitTable حتى يسع عرض الصفحة */
          table {
            --cell: 12.5px;
            width: 100%;
            border-collapse: collapse;
            font-size: var(--cell);
          }

          thead { display: table-header-group; }

          th {
            background: var(--primary-dark);
            color: #fff;
            padding: 0.8em 0.55em;
            text-align: center;
            vertical-align: middle;
            font-weight: 700;
            font-size: 0.95em;
            line-height: 1.35;
            border-bottom: 2px solid var(--accent-glow);
          }

          td {
            padding: 0.7em 0.55em;
            text-align: center;
            vertical-align: middle;
            line-height: 1.45;
            color: #2a3b4d;
            border-bottom: 1px solid #eaf1f8;
          }
          td.plain { white-space: nowrap; font-variant-numeric: tabular-nums; }

          tbody { break-inside: avoid; }
          .record--alt td { background-color: #f4f8fd; }
          tr:has(+ .note) td { border-bottom: none; padding-bottom: 0.3em; }
          .note td {
            padding-top: 0;
            text-align: right;
            font-size: 0.92em;
            color: #5b6f86;
          }
          .totals td {
            font-weight: 800;
            color: var(--primary-dark);
            background: #e3eefb;
            border-top: 1.5px solid var(--primary);
          }

          /* ===== Footer ===== */
          .report-footer {
            position: relative;
            margin-top: 24px;
            padding: 16px 34px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            background: linear-gradient(135deg, var(--primary-dark) 0%, var(--dark) 100%);
            overflow: hidden;
          }
          .report-footer::before {
            content: "";
            position: absolute;
            top: 0; left: 0; right: 0;
            height: 2px;
            background: linear-gradient(90deg, transparent, var(--accent-glow), transparent);
          }
          .report-footer__brand {
            color: #fff;
            font-weight: 800;
            font-size: 13px;
            letter-spacing: 1px;
            z-index: 1;
          }
          .report-footer__brand span {
            color: var(--accent-glow);
          }
          .report-footer__meta {
            color: rgba(232, 241, 255, 0.6);
            font-size: 10.5px;
            z-index: 1;
          }
        </style>
      </head>
      <body>

        <div class="report-header">
          <div class="report-header__brand">
            ${logoImg}
            <div class="report-header__meta">
              <span class="report-header__company">${headerName}</span>
              <span class="report-header__tagline">${headerTagline}</span>
            </div>
          </div>
          <div class="report-header__badge">تقرير رسمي</div>
        </div>
        <div class="report-header__underline"></div>

        <div class="report-title">
          <h1>${escapeHtml(title)}</h1>
          <div class="report-title__underline"></div>
          <div class="report-meta-row">
            <span>عدد السجلات: ${data.length}</span>
            <span>تاريخ الإصدار: ${issueDate}</span>
          </div>
        </div>

        <div class="report-card">
          <table>
            <thead><tr>${tableHeaders}</tr></thead>
            ${tableRows}${totalRows}
          </table>
        </div>

        <div class="report-footer">
          <div class="report-footer__brand">STB<span>ERP</span></div>
          <div class="report-footer__meta">تم إصدار هذا التقرير آليًا عبر نظام STB ERP</div>
        </div>

      </body>
      </html>
    `;
  }

  async generateExcel(
    data: ReportRow[],
    columns: ReportColumn[],
    totals: ReportRow[] = [],
  ): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Report');

    worksheet.views = [{ state: 'frozen', ySplit: 1, rightToLeft: true }];

    worksheet.columns = columns.map((col) => ({
      header: col.header,
      key: col.key,
      width: 25,
    }));

    const headerRow = worksheet.getRow(1);
    headerRow.eachCell((cell) => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF0A4FA8' },
      };
      cell.font = {
        color: { argb: 'FFE8F1FF' },
        bold: true,
        name: 'Cairo',
        size: 11,
      };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = {
        bottom: { style: 'medium', color: { argb: 'FF00D4FF' } },
      };
    });
    headerRow.height = 30;

    const dataRows = worksheet.addRows(data);
    dataRows.forEach((row, i) => {
      row.eachCell((cell) => {
        cell.font = { name: 'Cairo', size: 10, color: { argb: 'FF2A3B4D' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = {
          bottom: { style: 'thin', color: { argb: 'FFE0E8F2' } },
        };
        if (i % 2 === 1) {
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFF4F8FD' },
          };
        }
      });
    });

    for (const row of worksheet.addRows(totals)) {
      row.eachCell((cell) => {
        cell.font = {
          name: 'Cairo',
          size: 10,
          bold: true,
          color: { argb: 'FF062D6B' },
        };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = { top: { style: 'medium', color: { argb: 'FF0A4FA8' } } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFE3EEFB' },
        };
      });
    }

    return (await workbook.xlsx.writeBuffer()) as unknown as Buffer;
  }

  async generatePdf(
    data: ReportRow[],
    columns: ReportColumn[],
    title: string,
    totals: ReportRow[] = [],
  ): Promise<Buffer> {
    const html = this.buildHtmlTemplate(
      data,
      columns,
      title,
      await this.companyBranding(),
      totals,
    );

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'puppeteer-'));

    const browser = await puppeteer.launch({
      headless: true,
      userDataDir: tempDir,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    });

    try {
      const page = await browser.newPage();
      // ✅ networkidle0 يضمن تحميل صور Base64 بالكامل قبل التوليد
      await page.setContent(html, { waitUntil: 'load' });

      await page.emulateMediaType('print');
      const landscape = await this.fitTable(
        page,
        this.visibleColumns(data, columns).length > PORTRAIT_COLUMNS,
      );

      const pdfBuffer = await page.pdf({
        format: 'A4',
        landscape,
        printBackground: true,
      });

      return Buffer.from(pdfBuffer);
    } finally {
      await browser.close();
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }
  }

  /**
   * يصغّر خط الجدول حتى يسع عرض الصفحة: لا عمود يُقصّ أبداً. ما لا يسعه الطول
   * بخط مقروء يُطبع بالعرض. يعيد true إن كانت الصفحة بالعرض.
   */
  private async fitTable(
    page: puppeteer.Page,
    startLandscape: boolean,
  ): Promise<boolean> {
    const fits = async (width: number, smallest: number) => {
      await page.setViewport({ width, height: 1000 });
      return page.evaluate(async (min: number) => {
        await document.fonts.ready;
        const table = document.querySelector('table')!;
        const room = table.parentElement!.clientWidth;
        const set = (name: string, value: string) =>
          table.style.setProperty(name, value);
        set('zoom', '1');
        for (let size = 12.5; size >= min; size -= 0.5) {
          set('--cell', `${size}px`);
          if (table.scrollWidth <= room + 1 && table.offsetWidth <= room + 1)
            return true;
        }
        // آخر حل: يُصغَّر الجدول كله بنسبة ما زاد
        set('zoom', String((room / table.offsetWidth) * 0.99));
        return false;
      }, smallest);
    };
    if (!startLandscape && (await fits(PAGE_WIDTH.portrait, 9))) return false;
    await fits(PAGE_WIDTH.landscape, 7);
    return true;
  }
}

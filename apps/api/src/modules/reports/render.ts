import { createRequire } from 'node:module';

import type { Content } from 'pdfmake/interfaces.js';
import {
  Worker,
  parentPort,
  workerData,
  isMainThread,
} from 'node:worker_threads';
import type { loadReport, loadCombinedReport } from './data.js';
type Report = Awaited<ReturnType<typeof loadReport>>;
type Combined = Awaited<ReturnType<typeof loadCombinedReport>>;

import { kg, dryingLabels, showDrying } from '@bobik/shared/weight';
const date = (v: string) => v.split('-').reverse().join('.');
const show = (label: string, value: string) =>
  value === '—'
    ? value
    : label.endsWith(', кг')
      ? kg(value).slice(0, -3).replaceAll('\u202f', ' ')
      : label === 'Дата' && /^\d{4}-/.test(value)
        ? date(value)
        : showDrying(label, value);
const rateFormat = (label: string) =>
  label === dryingLabels.percent
    ? '0.00%'
    : label === dryingLabels.coefficient
      ? '0.00"×"'
      : undefined;
const excelRate = (label: string, value: string) =>
  label === dryingLabels.percent ? Number(value) / 100 : Number(value);
const numberFormat = (value: number) =>
  Number.isInteger(value) ? '#,##0' : '#,##0.0##';
function summary(report: Report) {
  const period = report.dateFrom
    ? `${date(report.dateFrom)} — ${date(report.dateTo)}`
    : `По ${date(report.dateTo)}`;
  const totals = [
    ...(report.metrics ?? []).map(
      (metric) => `${metric.name} ${kg(metric.weight)}`,
    ),
    ...report.dryingMetrics.map(
      ({ name, value }) =>
        name.replace(', %', '') + ' ' + showDrying(name, value),
    ),
  ].join(' | ');
  return `${period} | Строк: ${report.total}${totals ? ` | ${totals}` : report.weight === undefined ? '' : ` | Вес: ${kg(report.weight)}`}`;
}

const dryingColumns = (report: Report) => [
  'Продукция',
  'До сушки, кг',
  'Выход, кг',
  'Потеря, кг',
  ...report.dryingMetrics.map((m) => m.name),
];
const dryingRows = (report: Report) =>
  report.dryingByProduct.map((r) => [
    r.name,
    r.input,
    r.output,
    r.loss,
    ...r.values,
  ]);
const groupRows = (report: Report) => [
  ['Получатель', 'Вес, кг'],
  ...report.groups.map((row) => [row.name, row.weight]),
];

async function excel(reports: Report[], combined?: Combined) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  if (combined) {
    const sheet = workbook.addWorksheet('Сводка');
    sheet.columns = [
      { width: 30 },
      { width: 32 },
      { width: 19 },
      { width: 15 },
    ];
    sheet.addRows([
      ['Сводный отчёт'],
      [`${date(combined.dateFrom)} — ${date(combined.dateTo)}`],
      ['Раздел', 'Показатель', 'Вес, кг', 'Строк в разделе'],
      ...combined.sections.flatMap((section) =>
        (section.metrics ?? []).map((metric, index) => [
          section.title,
          metric.name,
          Number(metric.weight),
          index === 0 ? section.total : undefined,
        ]),
      ),
    ]);
    if (combined.productDefects)
      sheet.addRow([
        'Брак продукции',
        'При фасовке и отдельно',
        Number(combined.productDefects),
      ]);
    sheet.getColumn(3).eachCell((cell) => {
      if (typeof cell.value === 'number')
        cell.numFmt = numberFormat(cell.value);
    });
    for (const section of combined.sections) {
      for (const { name, value } of section.dryingMetrics) {
        sheet.getCell('E3').value = 'Усушка';
        sheet.getColumn(5).width = 19;
        const cell = sheet.addRow([section.title, name]).getCell(5);
        if (value === '—') cell.value = value;
        else {
          cell.value = excelRate(name, value);
          cell.numFmt = rateFormat(name)!;
        }
      }
    }
    sheet.getRow(3).font = { bold: true };
  }
  for (const report of reports) {
    const sheet = workbook.addWorksheet(combined ? report.title : 'Отчёт');
    sheet.addRows([[report.title], [summary(report)], report.columns]);
    sheet.getRow(3).font = { bold: true };
    sheet.views = [{ state: 'frozen', ySplit: 3 }];
    report.columns.forEach((column, index) => {
      sheet.getColumn(index + 1).width = column === 'Детали' ? 55 : 24;
    });
    // ExcelJS emits formulas only for formula objects. Free text stays typed as text.
    const subtotal = report.columns.indexOf('Документ, кг');
    let tinted = false;
    for (const item of report.rows) {
      const row = sheet.addRow(
        item.cells.map((value, index) => {
          const label = report.columns[index]!;
          if (value === '—') return null;
          if (rateFormat(label)) return excelRate(label, value);
          if (label === 'Дата' && /^\d{4}-/.test(value)) return new Date(value);
          if (
            label.endsWith(', кг') ||
            label === 'Брак, пач.' ||
            label === 'Пачек' ||
            label === 'Фасовка, г'
          )
            return Number(value);
          return value;
        }),
      );
      if (subtotal >= 0 && item.cells[subtotal] !== '—') tinted = !tinted;
      row.eachCell((cell, col) => {
        if (typeof cell.value === 'number')
          cell.numFmt =
            rateFormat(report.columns[col - 1]!) ?? numberFormat(cell.value);
        if (cell.value instanceof Date) cell.numFmt = 'dd.mm.yyyy';
        if (typeof cell.value === 'string')
          cell.alignment = { wrapText: true, vertical: 'top' };
        if (tinted)
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFF7F6F2' },
          };
        if (col === subtotal + 1) cell.font = { bold: true };
      });
    }
    for (const n of [1, 2]) {
      sheet.mergeCells(n, 1, n, report.columns.length);
      sheet.getCell(n, 1).alignment = { wrapText: true, vertical: 'middle' };
      sheet.getRow(n).height = n === 1 ? 23 : 34;
    }
    sheet.autoFilter = {
      from: { row: 3, column: 1 },
      to: {
        row: Math.max(3, report.rows.length + 3),
        column: report.columns.length,
      },
    };
    if (!report.total) sheet.addRow(['Нет записей по выбранным условиям']);
    if (report.dryingByProduct.length) {
      sheet.addRow([]);
      sheet.addRow(['Усушка по продукции']).font = { bold: true };
      const headers = dryingColumns(report);
      sheet.addRow(headers).font = { bold: true };
      for (const cells of dryingRows(report)) {
        const line = sheet.addRow(
          cells.map((v, i) =>
            !i || v === '—' ? v : i < 4 ? Number(v) : excelRate(headers[i]!, v),
          ),
        );
        line.getCell(1).alignment = { wrapText: true };
        line.eachCell((cell, i) => {
          if (typeof cell.value === 'number')
            cell.numFmt =
              rateFormat(headers[i - 1]!) ?? numberFormat(cell.value);
        });
      }
    }
    const totals = groupRows(report).map(([name, value], index) => [
      name,
      index ? Number(value) : value,
    ]);
    if (report.groups.length && combined) {
      sheet.addRow([]);
      sheet.addRow(['Итоги по получателям']).font = { bold: true };
      sheet.addRows(totals).forEach((row) => {
        const cell = row.getCell(2);
        if (typeof cell.value === 'number')
          cell.numFmt = numberFormat(cell.value);
        row.getCell(1).alignment = { wrapText: true };
      });
    } else if (report.groups.length) {
      const groups = workbook.addWorksheet('По получателям');
      groups.columns = [{ width: 46 }, { width: 18 }];
      groups.addRows(totals).forEach((row) => {
        const cell = row.getCell(2);
        if (typeof cell.value === 'number')
          cell.numFmt = numberFormat(cell.value);
        row.getCell(1).alignment = { wrapText: true };
      });
      groups.getRow(1).font = { bold: true };
    }
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function pdfRows(report: Report) {
  const subtotal = report.columns.indexOf('Документ, кг');
  let tinted = false;
  return report.rows.map((row) => {
    if (subtotal >= 0 && row.cells[subtotal] !== '—') tinted = !tinted;
    return row.cells.map((v, i) => ({
      text: show(report.columns[i]!, v).replace(/(\S{12})(?=\S)/gu, '$1\u200b'),
      bold: i === subtotal,
      fillColor: tinted ? '#F7F6F2' : '#FFFFFF',
      alignment: report.columns[i]!.endsWith(', кг')
        ? ('right' as const)
        : ('left' as const),
    }));
  });
}
async function pdf(reports: Report[], combined?: Combined) {
  const require = createRequire(import.meta.url);
  const fonts = require('pdfmake/build/vfs_fonts.js') as Record<string, string>;
  const { default: PdfPrinter } = await import('pdfmake');
  const printer = new PdfPrinter({
    Roboto: {
      normal: Buffer.from(fonts['Roboto-Regular.ttf']!, 'base64'),
      bold: Buffer.from(fonts['Roboto-Medium.ttf']!, 'base64'),
    },
  });
  const document = printer.createPdfKitDocument({
    pageSize: reports.some((r) => r.columns.length > 10) ? 'A3' : 'A4',
    pageOrientation: 'landscape',
    pageMargins: [28, 30, 28, 36],
    defaultStyle: { font: 'Roboto', fontSize: 8 },
    footer: (page, count) => ({
      text: `${page} / ${count}`,
      alignment: 'center',
    }),
    content: [
      ...(combined
        ? [
            { text: 'Сводный отчёт', bold: true, fontSize: 20 },
            ...(combined.productDefects
              ? [
                  {
                    text: 'Брак продукции · ' + kg(combined.productDefects),
                    bold: true,
                  },
                ]
              : []),
            {
              text: `${combined.dateFrom} — ${combined.dateTo}`,
              margin: [0, 6, 0, 16] as [number, number, number, number],
            },
          ]
        : []),
      ...reports.flatMap((report, index): Content[] => [
        {
          text: report.title,
          bold: true,
          fontSize: 18,
          ...(index ? { pageBreak: 'before' as const } : {}),
        },
        {
          text: summary(report).replaceAll('\u202f', ' '),
          margin: [0, 6, 0, 12],
        },
        ...(!report.total
          ? ['Нет записей по выбранным условиям']
          : [
              {
                table: {
                  headerRows: 1,
                  dontBreakRows: report.columns.length > 10,
                  widths: report.columns.includes('Документ, кг')
                    ? [58, 68, 95, 78, '*', 76, 57, 47, 62, 74, 70, 85, 72]
                    : report.columns.map(() => '*'),
                  body: [
                    report.columns.map((text) => ({
                      text,
                      bold: true,
                      fillColor: '#F7F6F2',
                    })),
                    ...pdfRows(report),
                  ],
                },
                layout: 'lightHorizontalLines',
              },
            ]),
        ...(report.dryingByProduct.length
          ? [
              { text: 'Усушка по продукции', bold: true },
              {
                table: {
                  headerRows: 1,
                  widths: dryingColumns(report).map(() => '*'),
                  body: [
                    dryingColumns(report),
                    ...dryingRows(report).map((row) =>
                      row.map((v, i) =>
                        i ? show(dryingColumns(report)[i]!, v) : v,
                      ),
                    ),
                  ],
                },
              },
            ]
          : []),
        ...(report.groups.length
          ? [
              {
                text: 'Итоги по получателям',
                bold: true,
                margin: [0, 12, 0, 4] as [number, number, number, number],
              },
              {
                table: {
                  headerRows: 1,
                  widths: ['*', 100],
                  body: groupRows(report).map(([name, v], i) => [
                    name!,
                    i ? show('Вес, кг', v!) : v!,
                  ]),
                },
              },
            ]
          : []),
      ]),
    ],
  });
  const chunks: Buffer[] = [];
  return new Promise<Buffer>((resolve, reject) => {
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
    document.end();
  });
}

type Job = {
  format: 'pdf' | 'xlsx';
  reports: Report[];
  combined: Combined | undefined;
};
function render({ format, reports, combined }: Job) {
  return (format === 'xlsx' ? excel : pdf)(reports, combined);
}
// Only large exports pay startup cost. Serialize them to bound simultaneous document heaps.
let previous = Promise.resolve();
export async function renderReport(
  format: Job['format'],
  reports: Report[],
  combined?: Combined,
) {
  const job = { format, reports, combined };
  if (
    !import.meta.url.endsWith('.js') ||
    reports.reduce((n, r) => n + r.total, 0) < 1000
  )
    return render(job);
  const task = previous.then(
    () =>
      new Promise<Buffer>((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), {
          workerData: job,
        });
        let result: Buffer | undefined;
        worker.once('message', (bytes: Uint8Array) => {
          result = Buffer.from(bytes);
        });
        worker.once('error', reject);
        worker.once('exit', (code) => {
          if (!code && result) resolve(result);
          else reject(new Error('Report worker failed'));
        });
      }),
  );
  previous = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}
if (!isMainThread && parentPort && workerData?.reports) {
  parentPort.postMessage(await render(workerData as Job));
}

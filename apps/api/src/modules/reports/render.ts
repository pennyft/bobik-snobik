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

function summary(report: Report) {
  const period = report.dateFrom
    ? `${report.dateFrom} — ${report.dateTo}`
    : `По ${report.dateTo}`;
  const totals = report.metrics
    ?.map((metric) => `${metric.name} ${metric.weight} кг`)
    .join(' | ');
  return `${period} | Строк: ${report.total}${totals ? ` | ${totals}` : report.weight === undefined ? '' : ` | Вес: ${report.weight} кг`}`;
}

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
      [`${combined.dateFrom} — ${combined.dateTo}`],
      ['Раздел', 'Показатель', 'Вес, кг', 'Строк в разделе'],
      ...combined.sections.flatMap((section) =>
        (section.metrics ?? []).map((metric, index) => [
          section.title,
          metric.name,
          metric.weight,
          index === 0 ? section.total : undefined,
        ]),
      ),
    ]);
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
    const weightIndex = report.columns.indexOf('Вес, кг');
    if (weightIndex >= 0) sheet.getColumn(weightIndex + 1).numFmt = '#,##0.000';
    sheet.addRows(
      report.rows.map((row) =>
        row.cells.map((value, index) =>
          index === weightIndex && /^-?\d{1,12}\.\d{3}$/.test(value)
            ? Number(value)
            : value,
        ),
      ),
    );
    if (!report.total) sheet.addRow(['Нет записей по выбранным условиям']);
    if (report.groups.length && combined) {
      sheet.addRow([]);
      sheet.addRow(['Итоги по получателям']).font = { bold: true };
      sheet.addRows(groupRows(report));
    } else if (report.groups.length) {
      const groups = workbook.addWorksheet('По получателям');
      groups.columns = [{ width: 46 }, { width: 18 }];
      groups.addRows(groupRows(report));
      groups.getRow(1).font = { bold: true };
    }
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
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
    pageOrientation: 'landscape',
    defaultStyle: { font: 'Roboto', fontSize: 8 },
    footer: (page, count) => ({
      text: `${page} / ${count}`,
      alignment: 'center',
    }),
    content: [
      ...(combined
        ? [
            { text: 'Сводный отчёт', bold: true, fontSize: 20 },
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
        { text: summary(report), margin: [0, 6, 0, 12] },
        ...(!report.total
          ? ['Нет записей по выбранным условиям']
          : [
              {
                table: {
                  headerRows: 1,
                  widths: report.columns.map(() => '*'),
                  body: [
                    report.columns.map((text) => ({
                      text,
                      bold: true,
                      fillColor: '#F7F6F2',
                    })),
                    ...report.rows.map((row) => row.cells),
                  ],
                },
                layout: 'lightHorizontalLines',
              },
            ]),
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
                  body: groupRows(report),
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

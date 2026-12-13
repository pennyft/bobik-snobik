import { createRequire } from 'node:module';
import ExcelJS from 'exceljs';
import PdfPrinter from 'pdfmake';
import type { Content } from 'pdfmake/interfaces.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { contract, pageSchema } from '../../app/openapi.js';
import { ApiError, forbidden, pagination } from '../../lib/http.js';
import { audit, rolesOf, type Auth } from '../auth/session.js';
import { canReadAudit } from '../inventory/document-queries.js';
import {
  combinedQuery,
  combinedSections,
  loadCombinedReport,
  loadReport,
  reportQuery,
  reportType,
} from './data.js';

const params = z.strictObject({ type: reportType });
const formatSchema = z.enum(['xlsx', 'pdf']);
const exportQuery = reportQuery.safeExtend({ format: formatSchema });
const combinedExportQuery = combinedQuery.safeExtend({ format: formatSchema });
const formats = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};
const reportResponse = z.object({
  title: z.string(),
  dateFrom: z.iso.date().optional(),
  dateTo: z.iso.date(),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
  columns: z.array(z.string()),
  rows: z.array(z.object({ id: z.uuid(), cells: z.array(z.string()) })),
  weight: z.string().optional(),
  groups: z.array(z.object({ name: z.string(), weight: z.string() })),
});
const exportsInProgress = new Set<string>();
type Report = Awaited<ReturnType<typeof loadReport>>;
type Combined = Awaited<ReturnType<typeof loadCombinedReport>>;
const combinedResponse = z.object({
  dateFrom: z.iso.date(),
  dateTo: z.iso.date(),
  sections: z.array(
    reportResponse.extend({
      type: z.enum(combinedSections),
      metrics: reportResponse.shape.groups,
    }),
  ),
});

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

async function limitedExport<T>(user: string, work: () => Promise<T>) {
  if (exportsInProgress.has(user) || exportsInProgress.size >= 2)
    throw new ApiError(
      429,
      'EXPORT_BUSY',
      'Сейчас формируются другие отчёты. Повторите позже.',
    );
  exportsInProgress.add(user);
  try {
    return await work();
  } finally {
    exportsInProgress.delete(user);
  }
}

export function registerReports(
  app: FastifyInstance,
  db: PrismaClient,
  auth: Auth,
) {
  async function reader(request: FastifyRequest) {
    const { user } = await auth.session(request);
    if (!canReadAudit(rolesOf(user))) throw forbidden();
    return user.id;
  }
  app.get(
    '/reports/combined',
    contract({ query: combinedQuery, response: combinedResponse }),
    async (request) => {
      await reader(request);
      return loadCombinedReport(db, combinedQuery.parse(request.query));
    },
  );
  app.get(
    '/reports/combined/export',
    contract({ query: combinedExportQuery, downloads: Object.values(formats) }),
    async (request, reply) => {
      const user = await reader(request);
      const { format, ...filters } = combinedExportQuery.parse(request.query);
      return limitedExport(user, async () => {
        const report = await loadCombinedReport(db, filters, true);
        const buffer = await (format === 'xlsx' ? excel : pdf)(
          report.sections,
          report,
        );
        await audit(db, request, 'REPORT_EXPORTED', user, 'report', null, {
          type: 'combined',
          format,
          filters,
          rows: report.sections.reduce(
            (sum, section) => sum + section.total,
            0,
          ),
        });
        return reply
          .type(formats[format])
          .header(
            'Content-Disposition',
            `attachment; filename="combined-${report.dateTo}.${format}"`,
          )
          .send(buffer);
      });
    },
  );
  app.get(
    '/audit/actors',
    contract({
      query: pagination,
      response: pageSchema(z.object({ id: z.uuid(), displayName: z.string() })),
    }),
    async (request) => {
      await reader(request);
      const { page, pageSize, search } = pagination.parse(request.query);
      const where = {
        displayName: { contains: search ?? '', mode: 'insensitive' as const },
      };
      const [items, total] = await db.$transaction([
        db.user.findMany({
          where,
          orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
          select: { id: true, displayName: true },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        db.user.count({ where }),
      ]);
      return { items, total, page, pageSize };
    },
  );
  app.get(
    '/reports/:type',
    contract({ params, query: reportQuery, response: reportResponse }),
    async (request) => {
      await reader(request);
      const { type } = params.parse(request.params);
      return loadReport(db, type, reportQuery.parse(request.query));
    },
  );
  app.get(
    '/reports/:type/export',
    contract({ params, query: exportQuery, downloads: Object.values(formats) }),
    async (request, reply) => {
      const user = await reader(request);
      const { type } = params.parse(request.params);
      const { format, ...filters } = exportQuery.parse(request.query);
      return limitedExport(user, async () => {
        const report = await loadReport(db, type, filters, true);
        const buffer =
          format === 'xlsx' ? await excel([report]) : await pdf([report]);
        await audit(db, request, 'REPORT_EXPORTED', user, 'report', null, {
          type,
          format,
          filters,
          rows: report.total,
        });
        return reply
          .type(formats[format])
          .header(
            'Content-Disposition',
            `attachment; filename="${type}-${report.dateTo}.${format}"`,
          )
          .send(buffer);
      });
    },
  );
}

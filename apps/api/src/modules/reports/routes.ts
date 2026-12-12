import { createRequire } from 'node:module';
import ExcelJS from 'exceljs';
import PdfPrinter from 'pdfmake';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { contract, pageSchema } from '../../app/openapi.js';
import { ApiError, forbidden, pagination } from '../../lib/http.js';
import { audit, rolesOf, type Auth } from '../auth/session.js';
import { canReadAudit } from '../inventory/document-queries.js';
import { loadReport, reportQuery, reportType } from './data.js';

const params = z.strictObject({ type: reportType });
const exportQuery = reportQuery.safeExtend({ format: z.enum(['xlsx', 'pdf']) });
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

function summary(report: Report) {
  const period = report.dateFrom
    ? `${report.dateFrom} — ${report.dateTo}`
    : `По ${report.dateTo}`;
  return `${period} | Строк: ${report.total}${report.weight === undefined ? '' : ` | Вес: ${report.weight} кг`}`;
}

async function excel(report: Report) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Отчёт');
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
  if (report.groups.length) {
    const groups = workbook.addWorksheet('По получателям');
    groups.columns = [{ width: 46 }, { width: 18 }];
    groups.addRows([
      ['Получатель', 'Вес, кг'],
      ...report.groups.map((row) => [row.name, row.weight]),
    ]);
    groups.getRow(1).font = { bold: true };
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function pdf(report: Report) {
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
      { text: report.title, bold: true, fontSize: 18 },
      { text: summary(report), margin: [0, 6, 0, 12] },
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
                body: [
                  ['Получатель', 'Вес, кг'],
                  ...report.groups.map((row) => [row.name, row.weight]),
                ],
              },
            },
          ]
        : []),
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
      if (exportsInProgress.has(user) || exportsInProgress.size >= 2)
        throw new ApiError(
          429,
          'EXPORT_BUSY',
          'Сейчас формируются другие отчёты. Повторите позже.',
        );
      exportsInProgress.add(user);
      try {
        const report = await loadReport(db, type, filters, true);
        const buffer =
          format === 'xlsx' ? await excel(report) : await pdf(report);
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
      } finally {
        exportsInProgress.delete(user);
      }
    },
  );
}

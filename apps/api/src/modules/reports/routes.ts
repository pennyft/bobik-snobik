import { renderReport } from './render.js';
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
  metrics: z
    .array(z.object({ name: z.string(), weight: z.string() }))
    .optional(),
  dryingByProduct: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      input: z.string(),
      output: z.string(),
      loss: z.string(),
      values: z.array(z.string()),
    }),
  ),
  dryingMetrics: z.array(z.object({ name: z.string(), value: z.string() })),
  groups: z.array(z.object({ name: z.string(), weight: z.string() })),
});
const exportsInProgress = new Set<string>();
const combinedResponse = z.object({
  productDefects: z.string().optional(),
  dateFrom: z.iso.date(),
  dateTo: z.iso.date(),
  sections: z.array(
    reportResponse.extend({
      type: z.enum(combinedSections),
      metrics: reportResponse.shape.groups,
    }),
  ),
});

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
        const buffer = await renderReport(format, report.sections, report);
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
        const buffer = await renderReport(format, [report]);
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

import type { FastifyContextConfig, FastifyInstance } from 'fastify';
import { z } from 'zod';

type Contract = {
  body?: z.ZodType;
  query?: z.ZodObject;
  params?: z.ZodObject;
  status?: number;
  idempotent?: boolean;
  public?: boolean;
  response?: z.ZodType;
  downloads?: readonly string[];
};

declare module 'fastify' {
  interface FastifyContextConfig {
    m1Contract?: Contract;
  }
}

export const contract = (
  m1Contract: Contract = {},
): { config: FastifyContextConfig } => ({ config: { m1Contract } });
const json = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' });
export const accountSchema = z.object({
  id: z.uuid(),
  login: z.string(),
  displayName: z.string(),
  active: z.boolean(),
  mustChangePassword: z.boolean(),
  roles: z.array(z.enum(['A', 'P', 'S', 'M'])),
});
export const accountResponse = z.object({
  user: accountSchema,
  roles: accountSchema.shape.roles,
});
export const pageSchema = (item: z.ZodType) =>
  z.object({
    items: z.array(item),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  });
const problem = {
  description: 'Ошибка запроса',
  content: {
    'application/json': {
      schema: json(
        z.object({
          error: z.object({
            code: z.string(),
            message: z.string(),
            requestId: z.string(),
            fieldErrors: z.record(z.string(), z.array(z.string())).optional(),
          }),
        }),
      ),
    },
  },
};

export function registerOpenApi(app: FastifyInstance, secureCookies: boolean) {
  const paths: Record<string, Record<string, unknown>> = {};
  app.addHook('onRoute', (route) => {
    const info = route.config?.m1Contract;
    if (!info || typeof route.method !== 'string' || route.method === 'HEAD')
      return;
    const path = route.url.replace(/:([A-Za-z]+)/g, '{$1}');
    const method = route.method.toLowerCase();
    const mutation = method !== 'get';
    const parameters: {
      name: string;
      in: 'path' | 'query' | 'header';
      required: boolean;
      schema: ReturnType<typeof json>;
    }[] = (
      [
        ['path', info.params],
        ['query', info.query],
      ] as const
    ).flatMap(([location, schema]) =>
      schema
        ? Object.entries(schema.shape).map(([name, value]) => ({
            name,
            in: location,
            required:
              location === 'path' || !value.safeParse(undefined).success,
            schema: json(value),
          }))
        : [],
    );
    if (mutation && !info.public)
      parameters.push({
        name: 'X-CSRF-Token',
        in: 'header',
        required: true,
        schema: json(z.string()),
      });
    if (mutation)
      parameters.push({
        name: 'Origin',
        in: 'header',
        required: true,
        schema: json(z.url()),
      });
    if (info.idempotent)
      parameters.push({
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
        schema: json(z.uuid()),
      });
    const status = info.status ?? 200;
    (paths[path] ??= {})[method] = {
      parameters,
      security: info.public ? [] : [{ session: [] }],
      ...(info.body
        ? {
            requestBody: {
              required: true,
              content: { 'application/json': { schema: json(info.body) } },
            },
          }
        : {}),
      responses: {
        [status]: {
          description: 'Успешный ответ',
          ...(info.response
            ? {
                content: {
                  'application/json': { schema: json(info.response) },
                },
              }
            : {}),
          ...(info.downloads
            ? {
                content: Object.fromEntries(
                  info.downloads.map((type) => [
                    type,
                    { schema: { type: 'string', format: 'binary' } },
                  ]),
                ),
              }
            : {}),
        },
        400: problem,
        401: problem,
        403: problem,
        404: problem,
        409: problem,
        429: problem,
        503: problem,
      },
    };
  });
  if (process.env.NODE_ENV !== 'production') {
    app.get('/openapi.json', async () => ({
      openapi: '3.1.0',
      info: { title: 'Бобик Снобик API', version: '1.0.0' },
      paths,
      components: {
        securitySchemes: {
          session: {
            type: 'apiKey',
            in: 'cookie',
            name: secureCookies ? '__Host-bobik_session' : 'bobik_session',
          },
        },
      },
    }));
  }
}

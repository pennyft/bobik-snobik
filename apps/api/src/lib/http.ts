import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { z } from 'zod';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export const forbidden = () =>
  new ApiError(403, 'FORBIDDEN', 'Доступ запрещён');
export const unauthorized = () =>
  new ApiError(401, 'UNAUTHENTICATED', 'Войдите в систему');
export const missing = () =>
  new ApiError(404, 'NOT_FOUND', 'Запись не найдена');
export const normalize = (value: string) =>
  value.normalize('NFKC').trim().toLowerCase();
export const pagination = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  sort: z.enum(['asc', 'desc']).default('asc'),
  search: z.string().trim().max(120).optional(),
});
export const idParams = z.strictObject({ id: z.uuid() });

export function registerErrors(app: FastifyInstance) {
  app.setErrorHandler((error, request, reply) => {
    let failure: ApiError;
    let fieldErrors: Record<string, string[]> | undefined;
    if (error instanceof ApiError) failure = error;
    else if (error instanceof z.ZodError) {
      failure = new ApiError(400, 'VALIDATION', 'Проверьте введённые данные');
      fieldErrors = Object.fromEntries(
        error.issues.map((issue) => [
          issue.path.join('.'),
          ['Недопустимое значение'],
        ]),
      );
    } else if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      failure = new ApiError(409, 'CONFLICT', 'Такая запись уже существует');
    } else if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2025'
    ) {
      failure = missing();
    } else if (
      typeof error === 'object' &&
      error !== null &&
      'statusCode' in error &&
      typeof error.statusCode === 'number' &&
      error.statusCode >= 400 &&
      error.statusCode < 500
    ) {
      failure = new ApiError(
        error.statusCode,
        'INVALID_REQUEST',
        'Некорректный запрос',
      );
    } else {
      request.log.error('Ошибка обработки запроса');
      failure = new ApiError(503, 'UNAVAILABLE', 'Сервис временно недоступен');
    }
    void reply.code(failure.status).send({
      error: {
        code: failure.code,
        message: failure.message,
        requestId: request.id,
        fieldErrors,
      },
    });
  });
  app.setNotFoundHandler((request, reply) => {
    void reply
      .code(404)
      .send({
        error: {
          code: 'NOT_FOUND',
          message: 'Страница не найдена',
          requestId: request.id,
        },
      });
  });
}

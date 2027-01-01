import type { FastifyReply } from 'fastify';
import type { ApiErrorBody } from '@kinsopa/shared';
import { ZodError } from 'zod';
import { describeDatabaseError, isSchemaProblem } from '../db/errors.js';

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly fields?: { field: string; message: string }[];

  constructor(
    statusCode: number,
    code: string,
    message: string,
    fields?: { field: string; message: string }[],
    /** `cause` keeps the underlying error for the logs; it is never sent. */
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.fields = fields;
  }
}

export const badRequest = (message: string, fields?: ApiErrorBody['error']['fields']) =>
  new ApiError(400, 'bad_request', message, fields);

export const unauthorized = (message = 'Sign in to continue.') =>
  new ApiError(401, 'unauthorized', message);

export const paymentRequired = (message = 'Choose a plan to continue.') =>
  new ApiError(402, 'subscription_required', message);

export const forbidden = (message = 'You do not have access to this.') =>
  new ApiError(403, 'forbidden', message);

export const notFound = (message = 'Not found.') => new ApiError(404, 'not_found', message);

export const conflict = (message: string) => new ApiError(409, 'conflict', message);

export const tooManyRequests = (message = 'Too many requests. Try again shortly.') =>
  new ApiError(429, 'rate_limited', message);

export const unavailable = (message: string) => new ApiError(503, 'unavailable', message);

/** The answer a client gets for any error: what went wrong inside is never in it. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof ZodError) {
    return new ApiError(
      400,
      'bad_request',
      'Some fields need attention.',
      error.issues.map((issue) => ({
        field: issue.path.join('.') || '(root)',
        message: issue.message,
      })),
    );
  }
  const { statusCode, message } = (error ?? {}) as { statusCode?: unknown; message?: string };
  if (typeof statusCode === 'number' && statusCode < 500) {
    return new ApiError(statusCode, 'bad_request', message ?? 'Bad request.');
  }
  if (isSchemaProblem(describeDatabaseError(error))) {
    return new ApiError(
      503,
      'database_unavailable',
      'The server cannot read its database right now. Please try again in a moment.',
    );
  }
  return new ApiError(500, 'internal_error', 'Something went wrong.');
}

export function sendError(reply: FastifyReply, error: ApiError): FastifyReply {
  const body: ApiErrorBody = {
    error: {
      code: error.code,
      message: error.message,
      ...(error.fields ? { fields: error.fields } : {}),
    },
  };
  return reply.code(error.statusCode).send(body);
}

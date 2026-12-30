import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Request, Response } from 'express';

const ERROR_CODES: Record<number, string> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE',
};

const FALLBACK_MESSAGES: Record<number, string> = {
  413: 'Request body is too large',
  429: 'Too many requests; retry later',
};

function statusFromError(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const raw =
    (error as { status?: unknown }).status ?? (error as { statusCode?: unknown }).statusCode;
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 400 && raw <= 599
    ? raw
    : undefined;
}

@Catch()
export class ApiErrorHandler implements ExceptionFilter {
  private readonly logger = new Logger(ApiErrorHandler.name);
  catch(error: unknown, host: ArgumentsHost) {
    const context = host.switchToHttp();
    const req = context.getRequest<Request>();
    const res = context.getResponse<Response>();
    const status =
      error instanceof HttpException ? error.getStatus() : (statusFromError(error) ?? 500);
    const body = error instanceof HttpException ? error.getResponse() : null;
    const detail = typeof body === 'object' && body ? (body as Record<string, unknown>) : {};
    const requestId = res.getHeader('x-request-id')?.toString() ?? randomUUID();
    const code =
      typeof detail.code === 'string'
        ? detail.code
        : (ERROR_CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'INVALID_REQUEST'));
    this.logger.error(
      JSON.stringify({ event: 'request_failed', requestId, method: req.method, status, code }),
    );
    res.status(status).json({
      success: false,
      error: {
        code,
        message:
          typeof detail.message === 'string'
            ? detail.message
            : (FALLBACK_MESSAGES[status] ??
              (status >= 500 ? 'Unable to complete request' : 'Invalid request')),
        details: status === 400 && Array.isArray(detail.message) ? detail.message : null,
        requestId,
      },
    });
  }
}

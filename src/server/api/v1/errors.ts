import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    request_id: string;
    details?: Record<string, unknown>;
  };
}

export interface ApiSuccessBody<T> {
  data: T;
  meta: {
    api_version: 'v1';
    request_id: string;
    timestamp: string;
  };
}

export function attachRequestContext(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const incomingId = req.header('x-request-id');
  const safeId =
    incomingId && /^[a-zA-Z0-9_-]{8,64}$/.test(incomingId)
      ? incomingId
      : crypto.randomUUID();

  res.locals.requestId = safeId;
  res.setHeader('X-Request-Id', safeId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
}

export function sendApiSuccess<T>(
  res: Response,
  data: T,
  statusCode = 200
): Response<ApiSuccessBody<T>> {
  const requestId = String(res.locals.requestId || crypto.randomUUID());
  return res.status(statusCode).json({
    data,
    meta: {
      api_version: 'v1',
      request_id: requestId,
      timestamp: new Date().toISOString(),
    },
  });
}

export function sendApiError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  details?: Record<string, unknown>
): Response<ApiErrorBody> {
  const requestId = String(res.locals.requestId || crypto.randomUUID());
  const payload: ApiErrorBody = {
    error: {
      code,
      message,
      request_id: requestId,
      ...(details ? { details } : {}),
    },
  };
  return res.status(statusCode).json(payload);
}

import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CapacityError, type CapacityErrorCode } from '../../../domain/errors';
import {
  INTERNAL_DETAIL,
  UNAUTHENTICATED_DETAIL,
  problemDetails,
  type ProblemDetails,
} from './problem-details';

type HeaderValue = string | string[] | undefined;

type HttpRequest = {
  url?: string;
  id?: unknown;
  headers: Record<string, HeaderValue>;
};

type HttpResponse = {
  status(code: number): HttpResponse;
  type(contentType: string): HttpResponse;
  json(body: ProblemDetails): void;
};

const HTTP_PROBLEMS: Record<
  number,
  { code: string; title: string; detail: string }
> = {
  [HttpStatus.BAD_REQUEST]: {
    code: 'VALIDATION_ERROR',
    title: 'Validation error',
    detail: 'Request validation failed.',
  },
  [HttpStatus.UNAUTHORIZED]: {
    code: 'UNAUTHENTICATED',
    title: 'Unauthenticated',
    detail: UNAUTHENTICATED_DETAIL,
  },
  [HttpStatus.NOT_FOUND]: {
    code: 'NOT_FOUND',
    title: 'Not found',
    detail: 'The requested resource was not found.',
  },
};

// Which HTTP status each business code becomes. The domain does not know.
const STATUS_BY_CODE: Record<CapacityErrorCode, number> = {
  VALIDATION_ERROR: HttpStatus.BAD_REQUEST,
  NOT_FOUND: HttpStatus.NOT_FOUND,
  PROGRAM_NOT_ACTIVE: HttpStatus.CONFLICT,
  INVOICE_ALREADY_RESERVED: HttpStatus.CONFLICT,
  INSUFFICIENT_CAPACITY: HttpStatus.CONFLICT,
  IDEMPOTENCY_CONFLICT: HttpStatus.CONFLICT,
  FX_RATE_UNAVAILABLE: HttpStatus.UNPROCESSABLE_ENTITY,
  INTERNAL: HttpStatus.INTERNAL_SERVER_ERROR,
};

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<HttpRequest>();
    const response = http.getResponse<HttpResponse>();
    const problem = this.toProblem(exception, request);
    response
      .status(problem.status)
      .type('application/problem+json')
      .json(problem);
  }

  private toProblem(exception: unknown, request: HttpRequest): ProblemDetails {
    const instance = requestPath(request.url);
    const requestId = requestIdFrom(request);

    if (exception instanceof CapacityError) {
      return problemDetails({
        status: STATUS_BY_CODE[exception.code],
        code: exception.code,
        title: exception.title,
        detail: exception.detail,
        instance,
        requestId,
      });
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status >= 500) {
        this.logger.error(exception);
        return problemDetails({
          status,
          code: 'INTERNAL',
          title: 'Internal server error',
          detail: INTERNAL_DETAIL,
          instance,
          requestId,
        });
      }
      const known = HTTP_PROBLEMS[status] ?? {
        code: 'REQUEST_FAILED',
        title: 'Request failed',
        detail: 'The request could not be completed.',
      };
      return problemDetails({
        status,
        code: known.code,
        title: known.title,
        detail:
          status === 401 ? known.detail : messageFrom(exception, known.detail),
        instance,
        requestId,
      });
    }

    this.logger.error(exception);
    return problemDetails({
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      code: 'INTERNAL',
      title: 'Internal server error',
      detail: INTERNAL_DETAIL,
      instance,
      requestId,
    });
  }
}

function requestPath(url: string | undefined): string {
  if (!url) {
    return '';
  }
  const query = url.indexOf('?');
  return query === -1 ? url : url.slice(0, query);
}

function requestIdFrom(request: HttpRequest): string {
  if (typeof request.id === 'string' && request.id.length > 0) {
    return request.id;
  }
  const header = request.headers['x-request-id'];
  const value = Array.isArray(header) ? header[0] : header;
  if (value && value.trim().length > 0) {
    return value.trim();
  }
  return randomUUID();
}

function messageFrom(exception: HttpException, fallback: string): string {
  const body: unknown = exception.getResponse();
  if (typeof body === 'string' && body.length > 0) {
    return body;
  }
  if (typeof body === 'object' && body && 'message' in body) {
    const message = body.message;
    if (typeof message === 'string' && message.length > 0) {
      return message;
    }
    if (Array.isArray(message)) {
      const lines = message.filter(
        (item): item is string => typeof item === 'string',
      );
      if (lines.length > 0) {
        return lines.join('; ');
      }
    }
  }
  return fallback;
}

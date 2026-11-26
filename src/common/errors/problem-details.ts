export type ProblemDetails = {
  type: string;
  title: string;
  status: number;
  code: string;
  detail: string;
  instance: string;
  requestId: string;
};

const TYPE_BASE = 'https://capacity-service.local/problems';

export const INTERNAL_DETAIL = 'The server could not complete the request.';
export const UNAUTHENTICATED_DETAIL = 'Missing or invalid access token.';

export function problemType(code: string): string {
  return `${TYPE_BASE}/${code.toLowerCase().replaceAll('_', '-')}`;
}

export function problemDetails(input: {
  status: number;
  code: string;
  title: string;
  detail: string;
  instance: string;
  requestId: string;
}): ProblemDetails {
  return {
    type: problemType(input.code),
    title: input.title,
    status: input.status,
    code: input.code,
    detail: input.detail,
    instance: input.instance,
    requestId: input.requestId,
  };
}

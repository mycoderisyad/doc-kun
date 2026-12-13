import { DocKunError, type ErrorCode, type StructuredError } from '@doc-kun/contracts';

export function httpStatusForError(code: ErrorCode): number {
  switch (code) {
    case 'invalid_input':
    case 'invalid_config':
    case 'unsupported':
      return 400;
    case 'approval_required':
    case 'conflict':
    case 'cancelled':
      return 409;
    case 'not_found':
      return 404;
    case 'verification_failed':
      return 422;
    case 'budget_exceeded':
      return 429;
    case 'provider_missing_key':
    case 'provider_unavailable':
      return 503;
    case 'provider_failure':
    case 'execution_failed':
      return 502;
    case 'internal':
      return 500;
  }
}

export function toStructuredError(err: unknown): { status: number; body: StructuredError } {
  if (err instanceof DocKunError) {
    return { status: httpStatusForError(err.code), body: err.toJSON() };
  }
  if (typeof err === 'object' && err !== null && 'statusCode' in err) {
    const statusCode = Number((err as { statusCode: unknown }).statusCode);
    const message = err instanceof Error ? err.message : 'Request error';
    if (statusCode === 400) {
      return { status: 400, body: new DocKunError('invalid_input', message.slice(0, 300)).toJSON() };
    }
    if (statusCode === 404) {
      return { status: 404, body: new DocKunError('not_found', message.slice(0, 300)).toJSON() };
    }
    if (statusCode === 413) {
      return { status: 413, body: new DocKunError('invalid_input', 'Request payload too large').toJSON() };
    }
  }
  return { status: 500, body: new DocKunError('internal', 'Internal server error').toJSON() };
}

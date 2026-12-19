export const ERROR_CODES = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  INTERNAL: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly status: number;
  public readonly subcode?: string | undefined;

  public constructor(code: ErrorCode, message: string, subcode?: string) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = ERROR_CODES[code];
    this.subcode = subcode;
  }
}

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    requestId: string;
    subcode?: string | undefined;
  };
}

export function formatApiError(
  code: ErrorCode,
  message: string,
  requestId: string,
  subcode?: string,
): ApiErrorBody {
  const error: ApiErrorBody['error'] = { code, message, requestId };
  if (subcode !== undefined) {
    error.subcode = subcode;
  }
  return { error };
}

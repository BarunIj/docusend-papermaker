const statusCodes = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  method_not_allowed: 405,
  conflict: 409,
  unprocessable_entity: 422,
  too_many_requests: 429,
  internal_server_error: 500,
  service_unavailable: 503,
} as const;

export type ErrorCode = keyof typeof statusCodes;

/** An expected API failure with a message that can be returned to the caller. */
export class PapermarkApiError extends Error {
  readonly statusCode: (typeof statusCodes)[ErrorCode];

  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PapermarkApiError";
    this.statusCode = statusCodes[code];
  }
}

import { MongoNetworkError, MongoNotConnectedError, MongoServerSelectionError, MongoTopologyClosedError } from "mongodb";
import type { List, Todo } from "./model.ts";

/** Problem codes of the OpenAPI contract with the HTTP status each one gets. */
export const statusByCode = {
  VALIDATION: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 412,
  IDEMPOTENCY_MISMATCH: 422,
  VERSION_REQUIRED: 428,
  INTERNAL: 500,
  UNAVAILABLE: 503,
} as const;

export type ErrorCode = keyof typeof statusByCode;
export interface FieldError {
  field: string;
  message: string;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly fields: FieldError[];
  /** On CONFLICT: what is stored now. */
  readonly current: { list?: List; todo?: Todo };

  constructor(code: ErrorCode, message: string, fields: FieldError[] = [], current: { list?: List; todo?: Todo } = {}) {
    super(message);
    this.code = code;
    this.fields = fields;
    this.current = current;
  }
}

export function invalid(field: string, message: string): AppError {
  return new AppError("VALIDATION", "The request is not valid", [{ field, message }]);
}

export function notFound(what: string): AppError {
  return new AppError("NOT_FOUND", `${what} not found`);
}

/** Turns anything thrown into an AppError that is safe to show. */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (
    error instanceof MongoServerSelectionError ||
    error instanceof MongoNetworkError ||
    error instanceof MongoNotConnectedError ||
    error instanceof MongoTopologyClosedError
  ) {
    return new AppError("UNAVAILABLE", "The database is not available");
  }
  return new AppError("INTERNAL", "Something went wrong");
}

export class DomainError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.status = status;
  }
}

export class UnauthorizedError extends DomainError {
  constructor(message = "Unauthorized", code = "UNAUTHORIZED") {
    super(code, message, 401);
    this.name = "UnauthorizedError";
  }
}

export class ConflictError extends DomainError {
  constructor(message: string, code = "CONFLICT") {
    super(code, message, 409);
    this.name = "ConflictError";
  }
}

export class NotFoundError extends DomainError {
  constructor(message: string, code = "NOT_FOUND") {
    super(code, message, 404);
    this.name = "NotFoundError";
  }
}

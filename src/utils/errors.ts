export type FlashErrorCode =
  | 'CONFIG_ERROR'
  | 'BROWSER_NOT_FOUND'
  | 'BROWSER_LAUNCH_FAILED'
  | 'BROWSER_DISCONNECTED'
  | 'CDP_ERROR'
  | 'CDP_TIMEOUT'
  | 'TAB_NOT_FOUND'
  | 'ELEMENT_NOT_FOUND'
  | 'ELEMENT_STALE'
  | 'ACTION_FAILED'
  | 'WAIT_TIMEOUT'
  | 'ASSERTION_FAILED'
  | 'SECURITY_BLOCKED'
  | 'READ_ONLY_MODE'
  | 'RATE_LIMITED'
  | 'PLUGIN_ERROR'
  | 'MACRO_ERROR'
  | 'INVALID_INPUT'
  | 'NETWORK_ERROR'
  | 'STORAGE_ERROR'
  | 'INTERNAL_ERROR';

export class FlashError extends Error {
  readonly code: FlashErrorCode;
  readonly details?: Record<string, unknown>;
  readonly recoverable: boolean;
  readonly hint?: string;

  constructor(
    code: FlashErrorCode,
    message: string,
    options?: {
      details?: Record<string, unknown>;
      recoverable?: boolean;
      hint?: string;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'FlashError';
    this.code = code;
    this.details = options?.details;
    this.recoverable = options?.recoverable ?? false;
    this.hint = options?.hint;
  }

  toJSON(): Record<string, unknown> {
    return {
      code: this.code,
      message: this.message,
      recoverable: this.recoverable,
      ...(this.hint ? { hint: this.hint } : {}),
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export function asFlashError(err: unknown, fallbackCode: FlashErrorCode = 'INTERNAL_ERROR'): FlashError {
  if (err instanceof FlashError) return err;
  if (err instanceof Error) {
    return new FlashError(fallbackCode, err.message, { cause: err });
  }
  return new FlashError(fallbackCode, String(err));
}

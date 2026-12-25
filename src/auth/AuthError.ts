import { SyzygyErrorCode, SyzygyErrorSeverity } from 'syzygy-foundation-rn';
import type { SyzygyError } from 'syzygy-foundation-rn';

/** Errors raised by `JWTAuthProvider`. */
export class AuthError extends Error implements SyzygyError {
  readonly code: SyzygyErrorCode;
  readonly severity: SyzygyErrorSeverity = SyzygyErrorSeverity.Error;
  readonly underlyingError?: Error;

  private constructor(message: string, code: SyzygyErrorCode, underlyingError?: Error) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.underlyingError = underlyingError;
  }

  static refreshFailed(
    reason: string,
    code: SyzygyErrorCode = SyzygyErrorCode.unauthenticated,
    underlyingError?: Error,
  ): AuthError {
    return new AuthError(`Token refresh failed: ${reason}`, code, underlyingError);
  }

  /** No refresh configuration or no refresh token. Code `refresh_not_configured`. */
  static refreshNotConfigured(): AuthError {
    return new AuthError(
      'Token refresh is not configured',
      new SyzygyErrorCode('refresh_not_configured'),
    );
  }

  /** The user signed out while the refresh was in flight. Code `cancelled`. */
  static cancelled(): AuthError {
    return new AuthError('Token refresh cancelled', SyzygyErrorCode.cancelled);
  }
}

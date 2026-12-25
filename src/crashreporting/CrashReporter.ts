/** User context attached to crash reports. */
export interface CrashUserContext {
  readonly userId?: string;
  readonly email?: string;
}

/** An event left before a crash. */
export interface Breadcrumb {
  readonly message: string;
  readonly metadata: Record<string, string>;
  /** Unix time in ms. */
  readonly timestamp: number;
}

/**
 * Crash and non-fatal error reporting. Implementations should pass metadata
 * through `redactProperties` before sending it anywhere.
 */
export interface CrashReporter {
  reportCrash(message: string, metadata?: Record<string, string>): void;
  recordError(error: Error, metadata?: Record<string, string>): void;
  /** Pass `undefined` to clear. */
  setUserContext(context: CrashUserContext | undefined): void;
  /** Included in all later reports. */
  setMetadata(key: string, value: string): void;
  /** Only the last 20 breadcrumbs are kept. */
  leaveBreadcrumb(message: string, metadata?: Record<string, string>): void;
  clearBreadcrumbs(): void;
}

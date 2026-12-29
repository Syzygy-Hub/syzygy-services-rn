import { SystemTimeProvider } from 'syzygy-foundation-rn';
import type { TimeProvider } from 'syzygy-foundation-rn';

import type { Breadcrumb, CrashReporter, CrashUserContext } from '../crashreporting/CrashReporter';
import { redactProperties, redactStack, redactText } from '../redaction/Redaction';

/**
 * `error` itself when nothing in it needs hiding, else a copy of the same class
 * with its message, stack and causes redacted.
 */
function redactError(error: Error, seen: Set<Error> = new Set()): Error {
  seen.add(error);
  const changes: Record<string, unknown> = {};
  for (const key of ['message', 'stack', 'cause', 'underlyingError']) {
    const value = (error as unknown as Record<string, unknown>)[key];
    if (typeof value === 'string') {
      const safe = key === 'stack' ? redactStack(value, error.message) : redactText(value);
      if (safe !== value) changes[key] = safe;
    } else if (value instanceof Error && !seen.has(value)) {
      const safe = redactError(value, seen);
      if (safe !== value) changes[key] = safe;
    }
  }
  if (Object.keys(changes).length === 0) return error;
  const copy = Object.create(
    Object.getPrototypeOf(error) as object,
    Object.getOwnPropertyDescriptors(error),
  ) as Error;
  // V8 makes `stack` an accessor that only works on the original.
  changes.stack ??= error.stack;
  for (const [key, value] of Object.entries(changes)) {
    Object.defineProperty(copy, key, { value, configurable: true, writable: true });
  }
  return copy;
}

abstract class BaseCrashReporter implements CrashReporter {
  private _userContext: CrashUserContext | undefined;
  private _metadata: Record<string, string> = {};

  abstract reportCrash(message: string, metadata?: Record<string, string>): void;
  abstract recordError(error: Error, metadata?: Record<string, string>): void;
  abstract leaveBreadcrumb(message: string, metadata?: Record<string, string>): void;
  abstract clearBreadcrumbs(): void;

  protected merged(metadata: Record<string, string>): Record<string, string> {
    return redactProperties({ ...this._metadata, ...metadata });
  }

  setUserContext(context: CrashUserContext | undefined): void {
    this._userContext = context;
  }

  setMetadata(key: string, value: string): void {
    this._metadata = { ...this._metadata, [key]: value };
  }

  get userContext(): CrashUserContext | undefined {
    return this._userContext;
  }

  /** The current metadata, redacted. */
  get metadata(): Record<string, string> {
    return redactProperties(this._metadata);
  }
}

/** Writes redacted reports to `console.error`. */
export class ConsoleCrashReporter extends BaseCrashReporter {
  reportCrash(message: string, metadata: Record<string, string> = {}): void {
    this._print('CRASH:', redactText(message), metadata);
  }

  recordError(error: Error, metadata: Record<string, string> = {}): void {
    this._print('ERROR:', redactText(error.message), metadata);
  }

  leaveBreadcrumb(message: string, metadata: Record<string, string> = {}): void {
    // eslint-disable-next-line no-console
    console.error('[CrashReporter] BREADCRUMB:', redactText(message), redactProperties(metadata));
  }

  clearBreadcrumbs(): void {
    // Nothing is buffered.
  }

  private _print(kind: string, message: string, metadata: Record<string, string>): void {
    const context = this.userContext && redactProperties(this.userContext);
    // eslint-disable-next-line no-console
    console.error(`[CrashReporter] ${kind}`, message, this.merged(metadata), context);
  }
}

export interface CrashRecord {
  readonly kind: 'crash';
  readonly message: string;
  readonly metadata: Record<string, string>;
  readonly breadcrumbs: readonly Breadcrumb[];
}

export interface ErrorRecord {
  readonly kind: 'error';
  readonly error: Error;
  readonly metadata: Record<string, string>;
}

/** Records redacted reports for tests. */
export class InMemoryCrashReporter extends BaseCrashReporter {
  readonly crashes: CrashRecord[] = [];
  readonly errors: ErrorRecord[] = [];
  private _breadcrumbs: Breadcrumb[] = [];
  private static readonly MAX_BREADCRUMBS = 20;
  private readonly timeProvider: TimeProvider;

  /** `timeProvider` stamps the breadcrumbs. Default: the system clock. */
  constructor(timeProvider: TimeProvider = new SystemTimeProvider()) {
    super();
    this.timeProvider = timeProvider;
  }

  reportCrash(message: string, metadata: Record<string, string> = {}): void {
    this.crashes.push({
      kind: 'crash',
      message: redactText(message),
      metadata: this.merged(metadata),
      breadcrumbs: [...this._breadcrumbs],
    });
  }

  recordError(error: Error, metadata: Record<string, string> = {}): void {
    this.errors.push({
      kind: 'error',
      error: redactError(error),
      metadata: this.merged(metadata),
    });
  }

  leaveBreadcrumb(message: string, metadata: Record<string, string> = {}): void {
    if (this._breadcrumbs.length >= InMemoryCrashReporter.MAX_BREADCRUMBS) {
      this._breadcrumbs.shift();
    }
    this._breadcrumbs.push({
      message: redactText(message),
      metadata: redactProperties(metadata),
      timestamp: this.timeProvider.now().millisecondsSinceEpoch,
    });
  }

  clearBreadcrumbs(): void {
    this._breadcrumbs = [];
  }

  get breadcrumbs(): readonly Breadcrumb[] {
    return [...this._breadcrumbs];
  }
}

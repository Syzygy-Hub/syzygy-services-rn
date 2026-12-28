import { SystemTimeProvider } from 'syzygy-foundation-rn';
import type { TimeProvider } from 'syzygy-foundation-rn';

import type { Breadcrumb, CrashReporter, CrashUserContext } from '../crashreporting/CrashReporter';
import { redactProperties } from '../redaction/Redaction';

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
    this._print('CRASH:', message, metadata);
  }

  recordError(error: Error, metadata: Record<string, string> = {}): void {
    this._print('ERROR:', error.message, metadata);
  }

  leaveBreadcrumb(message: string, metadata: Record<string, string> = {}): void {
    // eslint-disable-next-line no-console
    console.error('[CrashReporter] BREADCRUMB:', message, redactProperties(metadata));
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
      message,
      metadata: this.merged(metadata),
      breadcrumbs: [...this._breadcrumbs],
    });
  }

  recordError(error: Error, metadata: Record<string, string> = {}): void {
    this.errors.push({ kind: 'error', error, metadata: this.merged(metadata) });
  }

  leaveBreadcrumb(message: string, metadata: Record<string, string> = {}): void {
    if (this._breadcrumbs.length >= InMemoryCrashReporter.MAX_BREADCRUMBS) {
      this._breadcrumbs.shift();
    }
    this._breadcrumbs.push({
      message,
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

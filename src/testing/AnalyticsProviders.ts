import { createAnalyticsEvent, SystemTimeProvider, SyzygyID } from 'syzygy-foundation-rn';
import type { AnalyticsEvent, AnalyticsProperties, TimeProvider } from 'syzygy-foundation-rn';

import type { ExtendedAnalyticsProvider } from '../analytics/AnalyticsProvider';
import { REDACTED, redactProperties, redactText } from '../redaction/Redaction';

declare const __DEV__: boolean | undefined;

function log(...args: unknown[]): void {
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    // eslint-disable-next-line no-console
    console.log(...args);
  }
}

abstract class BaseAnalyticsProvider implements ExtendedAnalyticsProvider {
  private _userProperties: AnalyticsProperties = {};
  private _sessionId: string = SyzygyID.generate().rawValue;
  private readonly timeProvider: TimeProvider;

  /** `timeProvider` stamps the screen view events. Default: the system clock. */
  constructor(timeProvider: TimeProvider = new SystemTimeProvider()) {
    this.timeProvider = timeProvider;
  }

  abstract track(event: AnalyticsEvent): void;

  /** The event with sensitive values redacted and the session ID added. */
  protected prepare(event: AnalyticsEvent): AnalyticsEvent {
    return {
      ...event,
      name: redactText(event.name),
      properties: { ...redactProperties(event.properties), sessionId: this._sessionId },
    };
  }

  identify(userId: string, traits: AnalyticsProperties): void {
    this._userProperties = { ...this._userProperties, ...traits, userId };
  }

  reset(): void {
    this._userProperties = {};
    this._sessionId = SyzygyID.generate().rawValue;
  }

  trackScreen(screenName: string, properties: AnalyticsProperties = {}): void {
    const event = createAnalyticsEvent('screen_view', { screenName, ...properties });
    this.track({ ...event, timestamp: this.timeProvider.now() });
  }

  setUserProperties(properties: AnalyticsProperties): void {
    this._userProperties = { ...this._userProperties, ...properties };
  }

  get userProperties(): AnalyticsProperties {
    return { ...this._userProperties };
  }

  get sessionId(): string {
    return this._sessionId;
  }
}

/** Logs redacted events to the console, only when `__DEV__` is true. */
export class ConsoleAnalyticsProvider extends BaseAnalyticsProvider {
  track(event: AnalyticsEvent): void {
    const prepared = this.prepare(event);
    log(
      '[Analytics] track',
      prepared.name,
      redactProperties(prepared.properties),
      prepared.timestamp,
    );
  }

  identify(userId: string, traits: AnalyticsProperties): void {
    super.identify(userId, traits);
    log('[Analytics] identify', REDACTED, redactProperties(traits));
  }

  reset(): void {
    super.reset();
    log('[Analytics] reset');
  }
}

/** Records events (redacted) and screen views for tests. */
export class InMemoryAnalyticsProvider extends BaseAnalyticsProvider {
  readonly events: AnalyticsEvent[] = [];
  readonly screenViews: string[] = [];

  track(event: AnalyticsEvent): void {
    this.events.push(this.prepare(event));
  }

  trackScreen(screenName: string, properties: AnalyticsProperties = {}): void {
    this.screenViews.push(redactText(screenName));
    super.trackScreen(screenName, properties);
  }
}

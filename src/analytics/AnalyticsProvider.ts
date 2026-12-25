import type { AnalyticsProperties, AnalyticsProvider } from 'syzygy-foundation-rn';

/**
 * Adds screen views, user properties and sessions to the Foundation
 * {@link AnalyticsProvider}.
 */
export interface ExtendedAnalyticsProvider extends AnalyticsProvider {
  trackScreen(screenName: string, properties?: AnalyticsProperties): void;
  /** Merged into the existing user properties. */
  setUserProperties(properties: AnalyticsProperties): void;
  readonly userProperties: AnalyticsProperties;
  /** Replaced by `reset()`. */
  readonly sessionId: string;
}

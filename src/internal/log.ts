import type { LoggerProtocol } from 'syzygy-foundation-rn';

/** Warns through the injected logger, or the console when there is none. */
export function warn(logger: LoggerProtocol | undefined, message: string): void {
  if (logger) {
    logger.warning(message);
    return;
  }
  // eslint-disable-next-line no-console
  console.warn(message);
}

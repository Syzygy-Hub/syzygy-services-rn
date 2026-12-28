import type { FetchFunction } from '../networking/NetworkClient';

const TIMEOUT_MS = 5000;

/**
 * A check for `PollingConnectivityProvider`: sends `HEAD` to `url`. Any HTTP
 * status means online; a transport failure, or no answer within 5 s, means
 * offline. There is no default URL: use one you control.
 */
export function urlConnectivityCheck(
  url: string,
  fetchFunction?: FetchFunction,
): () => Promise<boolean> {
  return async (): Promise<boolean> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
        controller.abort();
      }, TIMEOUT_MS);
    });
    try {
      const send = fetchFunction ?? (fetch as unknown as FetchFunction);
      const request = send(url, { method: 'HEAD', headers: {}, signal: controller.signal });
      return await Promise.race([
        request.then(
          (response) => response.status !== 0,
          () => false,
        ),
        timeout,
      ]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
}

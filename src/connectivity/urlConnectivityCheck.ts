import type { FetchFunction } from '../networking/NetworkClient';

const TIMEOUT_MS = 5000;

/**
 * A check for `PollingConnectivityProvider`: sends `HEAD` to `url`. Any HTTP
 * status means online, 3xx included; a transport failure, or no answer within
 * 5 s, means offline. There is no default URL: use one you control.
 *
 * The request asks for redirects not to be followed. React Native's `fetch`
 * follows them anyway, so there the answer is the redirect target's.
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
      const request = send(url, {
        method: 'HEAD',
        headers: {},
        signal: controller.signal,
        redirect: 'manual',
      });
      return await Promise.race([
        request.then(
          // A browser hides an unfollowed redirect behind status 0.
          (response) =>
            response.status !== 0 || (response as { type?: string }).type === 'opaqueredirect',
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

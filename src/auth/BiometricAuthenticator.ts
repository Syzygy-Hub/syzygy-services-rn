/**
 * Biometric prompt supplied by the app and injected into `JWTAuthProvider`.
 *
 * Limits: it is a yes/no check inside the app. It does not encrypt or bind the
 * stored token, and a rooted, jailbroken or modified app can bypass it, so the
 * server must verify anything sensitive. Which biometrics count (face,
 * fingerprint, weak or strong class) is decided by your adapter.
 */
export interface BiometricAuthenticator {
  isAvailable(): boolean;
  /** Resolves to `false` on cancel or failure. */
  authenticate(reason: string): Promise<boolean>;
}

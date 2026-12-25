/** Biometric prompt supplied by the app and injected into `JWTAuthProvider`. */
export interface BiometricAuthenticator {
  isAvailable(): boolean;
  /** Resolves to `false` on cancel or failure. */
  authenticate(reason: string): Promise<boolean>;
}

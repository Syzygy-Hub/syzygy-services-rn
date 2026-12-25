/**
 * File I/O contract. Implement it over your React Native file library, or use
 * `NodeFileProvider` from `syzygy-services-rn/node` under Node.js.
 */
export interface FileProvider {
  read(filePath: string): Promise<Uint8Array>;
  write(filePath: string, data: Uint8Array): Promise<void>;
  /** Resolves to `false` if the file does not exist. */
  delete(filePath: string): Promise<boolean>;
  exists(filePath: string): boolean;
  /** Creates missing ancestors too. */
  mkdir(dirPath: string): Promise<void>;
  rmdir(dirPath: string, options?: { recursive?: boolean }): Promise<void>;
  move(src: string, dest: string): Promise<void>;
  copy(src: string, dest: string): Promise<void>;
  tempDir(): string;
}

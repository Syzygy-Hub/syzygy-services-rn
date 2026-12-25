import fs from 'fs';
import os from 'os';
import path from 'path';

import type { FileProvider } from './FileProvider';

/** {@link FileProvider} over Node.js `fs`. */
export class NodeFileProvider implements FileProvider {
  async read(filePath: string): Promise<Buffer> {
    return fs.promises.readFile(filePath);
  }

  async write(filePath: string, data: Uint8Array): Promise<void> {
    await fs.promises.writeFile(filePath, data);
  }

  async delete(filePath: string): Promise<boolean> {
    try {
      await fs.promises.unlink(filePath);
      return true;
    } catch {
      return false;
    }
  }

  exists(filePath: string): boolean {
    return fs.existsSync(filePath);
  }

  async mkdir(dirPath: string): Promise<void> {
    await fs.promises.mkdir(dirPath, { recursive: true });
  }

  async rmdir(dirPath: string, options: { recursive?: boolean } = {}): Promise<void> {
    if (options.recursive) {
      await fs.promises.rm(dirPath, { recursive: true, force: true });
    } else {
      await fs.promises.rmdir(dirPath);
    }
  }

  async move(src: string, dest: string): Promise<void> {
    await fs.promises.rename(src, dest);
  }

  async copy(src: string, dest: string): Promise<void> {
    await fs.promises.copyFile(src, dest, 0);
  }

  tempDir(): string {
    return os.tmpdir();
  }
}

/** `path.join`. */
export const joinPath = (...segments: string[]): string => path.join(...segments);

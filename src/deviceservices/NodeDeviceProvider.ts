import os from 'os';

import { DefaultDeviceProvider } from './DeviceProvider';
import type { DefaultDeviceProviderOptions } from './DeviceProvider';

/** Options for {@link NodeDeviceProvider}. */
export type NodeDeviceProviderOptions = DefaultDeviceProviderOptions;

/** {@link DefaultDeviceProvider} for Node.js, reporting the OS release. */
export class NodeDeviceProvider extends DefaultDeviceProvider {
  constructor(options: NodeDeviceProviderOptions) {
    super({ osVersion: os.release(), ...options });
  }
}

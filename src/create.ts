import type { CoreOptions, DeviceNetworkRuntime, NetworkLimits } from './contracts/index.js'
import { NetworkRuntime } from './internal/runtime.js'

export const DEFAULT_NETWORK_LIMITS: NetworkLimits = {
  maxConnections: 64,
  maxConnectionsPerDevice: 4,
  maxPendingAdmissions: 16,
  maxConcurrentDials: 8,
  maxChannelsPerConnection: 32,
  maxChannels: 256,
  maxGroupsPerDevice: 8,
  maxPendingWriteBytesPerChannel: 1_048_576,
  maxPendingWriteBytesTotal: 8_388_608,
  maxReadBufferBytesPerChannel: 1_048_576,
  maxReadBufferBytesTotal: 8_388_608,
  maxDirectoryEntries: 1024,
  maxEndpointsPerDevice: 8,
  maxProtocolLength: 64,
  maxGroupLength: 64,
  dialTimeoutMs: 10_000,
  admissionTimeoutMs: 10_000,
  openStreamTimeoutMs: 10_000,
  closeTimeoutMs: 5_000,
  trustTimeoutMs: 5_000,
}

export function createDeviceNetwork(options: CoreOptions): DeviceNetworkRuntime {
  const limits: NetworkLimits = { ...DEFAULT_NETWORK_LIMITS, ...(options.limits ?? {}) }
  return new NetworkRuntime(options, limits)
}

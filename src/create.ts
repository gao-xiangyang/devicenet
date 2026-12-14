import type { DNCoreOptions, DNRuntime, DNNetworkLimits } from './contracts/index.js'
import { DNRuntimeImpl } from './internal/runtime.js'

export const DEFAULT_NETWORK_LIMITS: DNNetworkLimits = {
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
  openChannelTimeoutMs: 10_000,
  closeTimeoutMs: 5_000,
  trustTimeoutMs: 5_000,
}

export function createDeviceNetwork(options: DNCoreOptions): DNRuntime {
  const limits: DNNetworkLimits = { ...DEFAULT_NETWORK_LIMITS, ...(options.limits ?? {}) }
  return new DNRuntimeImpl(options, limits)
}

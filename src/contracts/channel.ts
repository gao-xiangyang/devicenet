import type { DeviceId, ProtocolId, Direction, DialOptions, ConnectionPolicy, CloseInfo } from './common.js'
import type { DNDeviceIdentity } from './device.js'

export interface DNChannelOptions extends DialOptions {
  readonly connection?: ConnectionPolicy
  readonly group?: string
  readonly transport?: string // strict local Provider name
}
export type DNChannelState = 'opening' | 'open' | 'half-closed' | 'closed' | 'aborted'
export interface DNChannel {
  readonly id: string
  readonly deviceId: DeviceId
  readonly protocol: ProtocolId
  readonly group: string
  readonly connectionId?: string
  readonly state: DNChannelState
  readonly closed: Promise<CloseInfo>
  read(): Promise<Uint8Array | null>
  write(data: Uint8Array): Promise<void>
  closeWrite(): Promise<void>
  close(): Promise<void>
  abort(error?: Error): void
}
export interface DNChannelContext {
  readonly peer: DNDeviceIdentity
  readonly signal: AbortSignal
}
export type DNChannelHandler = (channel: DNChannel, context: DNChannelContext) => void | Promise<void>
export interface DNChannelInfo {
  readonly id: string
  readonly deviceId: DeviceId
  readonly protocol: ProtocolId
  readonly group: string
  readonly connectionId?: string
  readonly state: DNChannelState
  readonly direction: Direction
  readonly openedAt: number
}

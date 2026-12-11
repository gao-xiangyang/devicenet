import type { DeviceId, ProtocolId, Direction, DialOptions, ConnectionPolicy, CloseInfo } from './common.js'
import type { DeviceIdentity } from './device.js'

export interface ChannelOptions extends DialOptions {
  readonly connection?: ConnectionPolicy
  readonly group?: string
  readonly transport?: string // strict local Provider name
}
export type ChannelState = 'opening' | 'open' | 'half-closed' | 'closed' | 'aborted'
export interface Channel {
  readonly id: string
  readonly deviceId: DeviceId
  readonly protocol: ProtocolId
  readonly group: string
  readonly connectionId?: string
  readonly state: ChannelState
  readonly closed: Promise<CloseInfo>
  read(): Promise<Uint8Array | null>
  write(data: Uint8Array): Promise<void>
  closeWrite(): Promise<void>
  close(): Promise<void>
  abort(error?: Error): void
}
export interface ChannelContext {
  readonly peer: DeviceIdentity
  readonly signal: AbortSignal
}
export type ChannelHandler = (channel: Channel, context: ChannelContext) => void | Promise<void>
export interface ChannelInfo {
  readonly id: string
  readonly deviceId: DeviceId
  readonly protocol: ProtocolId
  readonly group: string
  readonly connectionId?: string
  readonly state: ChannelState
  readonly direction: Direction
  readonly openedAt: number
}

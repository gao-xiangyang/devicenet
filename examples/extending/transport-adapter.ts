import type { DeviceEndpoint, TransportCapabilities, TransportConnection, TransportContext,
  TransportDialContext, TransportProvider } from '../../src/index.js'
import { NetworkError } from '../../src/index.js'

// A contract skeleton, not a secure driver implementation. A mature authenticated
// network library must implement every invariant described in the Transport guide.
export interface SecureTransportDriver {
  matches(endpoint: DeviceEndpoint): boolean
  start(context: TransportContext): Promise<void>
  // Creates a fresh carrier, authenticates expectedPeer and binding on the actual
  // secure session, waits for remote accept(), then returns owned connection.
  dialFresh(endpoint: DeviceEndpoint, context: TransportDialContext): Promise<TransportConnection>
  stop(): Promise<void>
}
export class AdapterTransport implements TransportProvider {
  private started = false
  constructor(readonly name: string, readonly type: string,
    readonly capabilities: TransportCapabilities, private readonly driver: SecureTransportDriver) {}
  canDial(endpoint: DeviceEndpoint): boolean {
    return endpoint.transport === this.type && this.driver.matches(endpoint)
  }
  async start(context: TransportContext): Promise<void> {
    try { await this.driver.start(context); this.started = true }
    catch (error) { await this.driver.stop(); throw error }
  }
  async dial(endpoint: DeviceEndpoint, context: TransportDialContext): Promise<TransportConnection> {
    if (!this.started) throw new NetworkError('PROVIDER_UNAVAILABLE', 'Transport stopped')
    if (!this.canDial(endpoint)) throw new NetworkError('ENDPOINT_INVALID', 'Endpoint rejected')
    // Do not infer identity from the directory or fabricate an accept response here.
    return this.driver.dialFresh(endpoint, context)
  }
  async stop(): Promise<void> {
    this.started = false
    await this.driver.stop()
  }
}

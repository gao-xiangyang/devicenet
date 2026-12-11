import type * as C from '../../../contracts/index.js'
import { NetworkError } from '../../../errors.js'
import type { Multiaddr } from '@multiformats/multiaddr'
import { multiaddr } from '@multiformats/multiaddr'
import { circuitRelayTransport } from '@libp2p/circuit-relay-v2'
import { tcp } from '@libp2p/tcp'
import { TcpTransportProvider } from './tcp.js'

export interface RelayProviderOptions<T = unknown> {
  readonly name: string
  readonly type: C.TransportType
  readonly capabilities: C.TransportCapabilities
  readonly config: T
  readonly relayAddresses?: readonly string[]
}

export class RelayTransportProvider<T = unknown> implements C.TransportProvider {
  readonly name: string
  readonly type: C.TransportType
  readonly capabilities: C.TransportCapabilities
  private readonly delegate: TcpTransportProvider

  constructor(options: RelayProviderOptions<T>) {
    this.name = options.name
    this.type = options.type
    this.capabilities = options.capabilities
    const allowed = (options.relayAddresses ?? []).map((address) => multiaddr(address))
    const isAllowed = (address: unknown): boolean => {
      if (allowed.length === 0 || typeof address !== 'string') return false
      const marker = address.indexOf('/p2p-circuit/p2p/')
      if (marker < 0) return false
      try {
        const relay = multiaddr(address.slice(0, marker))
        return allowed.some((candidate) => candidate.equals(relay))
      } catch { return false }
    }
    this.delegate = new TcpTransportProvider({
      name: options.name,
      type: options.type,
      advertiseHosts: [],
      capabilities: options.capabilities,
      maxPending: 32,
      dialTimeoutMs: 10_000,
      closeTimeoutMs: 5_000,
      allowDial: () => true,
      transportFactories: [tcp(), circuitRelayTransport()],
      listenAddresses: allowed.map((address) => address.encapsulate('/p2p-circuit')),
      publishMultiaddrEndpoints: true,
      multiaddrEndpointType: options.type,
      allowEndpoint: isAllowed,
      endpointToMultiaddr: (address) => {
        if (!isAllowed(address)) throw new NetworkError('ENDPOINT_INVALID', 'Relay endpoint is not allowed')
        return multiaddr(String(address))
      },
      connectionPath: { kind: 'relay', mechanism: 'circuit-relay' },
    })
  }

  canDial(endpoint: C.DeviceEndpoint): boolean { return endpoint.transport === this.type && this.delegate.canDial(endpoint) }
  start(context: C.TransportContext): Promise<void> { return this.delegate.start(context) }
  dial(endpoint: C.DeviceEndpoint, context: C.TransportDialContext): Promise<C.TransportConnection> { return this.delegate.dial(endpoint, context) }
  stop(): Promise<void> { return this.delegate.stop() }
}

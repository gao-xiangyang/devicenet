<h1 align="center">DeviceNet</h1>
<p align="center"><strong>Connect devices, not sockets.</strong></p>
<p align="center">A composable device-networking SDK for Node.js and TypeScript.</p>
<p align="center">Built-in connectivity · Open provider contracts · One application API</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Node.js 22.18+" src="https://img.shields.io/badge/Node.js-22.18%2B-339933.svg">
  <img alt="TypeScript 5.x" src="https://img.shields.io/badge/TypeScript-5.x-3178C6.svg">
  <img alt="Development preview" src="https://img.shields.io/badge/status-0.1.0--alpha.1-lightgrey.svg">
</p>
<p align="center">
  <a href="https://gao-xiangyang.github.io/devicenet/">Documentation</a> ·
  <a href="docs/overview/introduction.md">Overview</a> ·
  <a href="docs/guide/getting-started.md">Getting started</a> ·
  <a href="docs/overview/architecture.md">Architecture</a> ·
  <a href="docs/guide/extending/index.md">Extend DeviceNet</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

DeviceNet gives applications a consistent way to discover, authorize and communicate with other devices. Address a peer by its cryptographic device identity, open a named application protocol, and exchange data through a bidirectional Channel—without coupling business code to a specific network stack or account platform.

Each participating device runs its own DeviceNet Runtime. Start with built-in providers, integrate an existing directory or authorization service, or add a transport that fits your environment. A central DeviceNet server is not required.

![Device-to-device communication with optional platform coordination and relay paths](docs/overview/images/topology.svg)

## Why DeviceNet?

A desktop app may need to continue an Agent session on another computer, transfer a file, expose a local tool, or coordinate several trusted devices. The business protocol is often straightforward; the surrounding device networking is not:

- How does an application find a device when its IP address changes?
- How does it distinguish a known device from an endpoint that merely appeared on the network?
- How can two devices communicate across different network environments?
- How can several independent business protocols share a connection without sharing application state?
- How can an existing account platform manage devices without becoming the data path for every byte?

DeviceNet puts these concerns behind a small set of contracts.

### One Core, three independent extension points

![Built-in and custom providers use the same DeviceNet Core and application API](docs/overview/images/providers.svg)

| Extension point | Built-in providers | Integrate your own |
| :--- | :--- | :--- |
| **Discovery** — exchange device descriptions and endpoints | Manual, mDNS | HTTP directory, MQTT, enterprise registry |
| **Trust** — authorize an authenticated device identity | Local public-key-bound trust | Account authorization, organization policy |
| **Transport** — establish a secure connection and carry Channels | TCP, WebRTC, Circuit Relay v2 | Secure tunnel, private network, another compatible transport |

These are independent extension points. You can replace only Discovery, add a platform Trust provider, or register another Transport while keeping the other components unchanged. Built-in and custom providers use the same public contracts.

The examples in the right-hand column are integration directions, not bundled implementations. STUN/TURN servers, relay infrastructure and platform APIs are supplied by the deployment.

### One Channel API, different transport bindings

![One logical Channel API can use dedicated, stream-backed or frame-backed bindings](docs/overview/images/channels.svg)

Applications use `handle(protocol, handler)` and `openChannel(deviceId, protocol)`. A Channel is a logical bidirectional byte stream. Depending on the Transport, it can bind directly to a dedicated connection, to a native Stream/DataChannel, or to a framed multiplexer. The business API stays the same.

Connection reuse is a separate decision:

- `auto` reuses a compatible healthy connection when possible.
- `shared` requires a multiplex-capable connection.
- `dedicated` creates an exclusive connection for the business Channel.
- `group` defines the connection-pool boundary; it is not a priority or QoS setting.

See the [Channel model](docs/overview/channel-model.md) for the distinction between Channel, Connection, Stream and frame multiplexing.

## Architecture at a glance

![DeviceNet application, Core, provider contracts and transport implementations](docs/overview/images/architecture.svg)

The Core owns device identity, the device directory, trust evaluation, connection selection and Channel lifecycle. Providers own the technology-specific work: discovery mechanisms, authorization integration, sockets, WebRTC negotiation and transport adapters.

DeviceNet is application-level networking. It does not expose a virtual network interface or transparently route every IP packet.

## The application API

Once the host has configured both devices, discovered the peer and established the required trust, business code works with the same Channel contract:

```ts
// On the receiving device
network.handle('/app/echo/1', async (channel) => {
  for (;;) {
    const bytes = await channel.read()
    if (bytes === null) break
    await channel.write(bytes)
  }
  await channel.closeWrite()
})
```

```ts
// On the initiating device
const channel = await network.openChannel(peerId, '/app/echo/1')
try {
  await channel.write(new TextEncoder().encode('Hello'))
  await channel.closeWrite()

  const chunks: Uint8Array[] = []
  for (;;) {
    const bytes = await channel.read()
    if (bytes === null) break
    chunks.push(bytes)
  }
} finally {
  await channel.close()
}
```

A Channel is a byte stream: one `write` does not correspond to one `read`. Use the optional `createMessageChannel` helpers or define your own framing when message boundaries are required.

## Try the Explorer

The repository includes a browser-based Explorer and a local test Hub. They are reference applications built on the public Runtime API.

```bash
git clone https://github.com/gao-xiangyang/devicenet.git
cd devicenet
npm ci

# Terminal 1 — start the Explorer
npm run clean:examples
npm run build:examples

# Terminal A
node .examples-dist/examples/device-network-explorer/index.js --state=./data/device-a --web-port=18001 --network-port=19001 --advertise-host=127.0.0.1 --no-mdns

# Terminal B
node .examples-dist/examples/device-network-explorer/index.js --state=./data/device-b --web-port=18002 --network-port=19002 --advertise-host=127.0.0.1 --no-mdns
```

Open both local URLs, exchange device descriptions, verify and trust each device on both sides, then try Messages, Files, Channels and Events. The two processes above run on the same computer; use reachable LAN addresses for a multi-machine TCP setup.

For automated device discovery and WebRTC signaling in the local lab, start the [test Hub](examples/device-network-hub/README.md) and pass `--hub=ws://127.0.0.1:18890` to both Explorer instances. The example Hub is intentionally loopback-only; use an SSH tunnel when a remote test device needs to reach it.

See the [Explorer guide](examples/device-network-explorer/README.md) for the complete workflow and network options.

## Build from source

Requirements: Node.js **22.18.0 or later**.

```bash
git clone https://github.com/gao-xiangyang/devicenet.git
cd devicenet
npm ci
npm run build
npm test
```

The repository is currently at **0.1.0-alpha.1**. Use the source repository and examples for integration. npm package publication is tracked separately from source development.

## Documentation

| I want to… | Start here |
| :--- | :--- |
| Understand the problem DeviceNet solves | [Introduction](docs/overview/introduction.md) |
| Choose a topology for my deployment | [Networking patterns](docs/overview/networking.md) |
| Understand the components and security model | [Architecture](docs/overview/architecture.md) |
| Understand Channel, Stream and multiplexing | [Channel model](docs/overview/channel-model.md) |
| See built-in capabilities and prerequisites | [Capabilities](docs/overview/capabilities.md) |
| Integrate DeviceNet into an application | [Getting started](docs/guide/getting-started.md) |
| Exchange device descriptions and manage trust | [Devices](docs/guide/basics/devices.md) |
| Send messages, bytes and files | [Communication](docs/guide/basics/communication.md) · [File transfer](docs/guide/basics/file-transfer.md) |
| Configure transports and connection reuse | [Transports](docs/guide/advanced/transports.md) · [Routing](docs/guide/advanced/routing.md) |
| Integrate my own platform or network | [Extension guide](docs/guide/extending/index.md) |

The hosted documentation is available at [gao-xiangyang.github.io/devicenet](https://gao-xiangyang.github.io/devicenet/). The Markdown guides in this repository remain the canonical source.

## What DeviceNet is—and is not

- **Not a replacement for libp2p or WebRTC.** DeviceNet reuses mature networking implementations where they fit and provides an application-level device and Channel model above them.
- **Not a VPN.** It does not create a virtual network interface or route arbitrary IP traffic.
- **Not an account or device-management backend.** It can integrate with an existing platform through Discovery and Trust providers.
- **Not an RPC framework.** Applications define their own protocols and message semantics on top of Channels.

## License

[MIT](LICENSE) · [Issues](https://github.com/gao-xiangyang/devicenet/issues) · [Security policy](SECURITY.md)

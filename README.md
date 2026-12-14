<h1 align="center">DeviceNet</h1>
<p align="center"><strong>Connect devices, not sockets.</strong></p>
<p align="center">A composable device networking SDK for Node.js and TypeScript.<br>Built-in connectivity. Open providers. One application API.</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Node.js 22.18+" src="https://img.shields.io/badge/Node.js-22.18%2B-339933.svg">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.x-3178C6.svg">
  <img alt="Development preview" src="https://img.shields.io/badge/status-development%20preview-lightgrey.svg">
</p>
<p align="center">
  <a href="docs/overview/introduction.md">Overview</a> ·
  <a href="docs/guide/getting-started.md">Getting started</a> ·
  <a href="docs/overview/architecture.md">Architecture</a> ·
  <a href="docs/guide/extending/index.md">Extend DeviceNet</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

DeviceNet is an application-level networking library for building software that runs across multiple devices. Address a device by its identity, open a channel to a named application protocol, and exchange data without coupling your business code to a particular network technology or account system.

Start with built-in providers, integrate your own infrastructure when needed, or combine both. Each participating device runs its own DeviceNet instance. No central DeviceNet server is required.

![Built-in and custom providers share one Core and application API](docs/overview/images/providers.svg)

## Why DeviceNet?

Imagine a desktop application that needs to access sessions, files, tools, or services on another computer. On a LAN, the devices can discover one another and connect directly. Across networks, they may need WebRTC negotiation or a relay. In an enterprise, an existing account platform may already control device discovery and access.

These requirements should not force you to rewrite every application protocol.

- **Start with built-ins.** Use manual device descriptions or mDNS, explicit local trust, and TCP, WebRTC or Circuit Relay v2 connectivity, subject to their network prerequisites.
- **Bring your own infrastructure.** Independently register a discovery provider, a trust provider or a transport provider. Built-in and custom implementations use the same contracts.
- **Keep business logic independent.** Applications use one logical Channel contract rather than libp2p streams, WebRTC DataChannels or socket addresses. A Channel may bind directly to a dedicated carrier, to a Stream/DataChannel, or to a framed packet multiplexer.
- **Choose how connections are used.** Reuse a multiplexed connection for multiple protocols, request a dedicated connection, or isolate connection reuse by group.
- **Keep control and data separate.** An account or directory service can coordinate discovery and authorization without having to forward every business byte.

## Built-in capabilities and extension points

| Capability | Built in | Bring your own |
| :--- | :--- | :--- |
| Discovery | Manual, mDNS; QR description utility | HTTP device directory, MQTT, enterprise registry |
| Trust | Local public-key-bound trust | Account authorization, organization policy |
| Transport | libp2p TCP / Circuit Relay v2, werift WebRTC with shared or dedicated channels | Compatible secure tunnel or third-party transport |
| Application data | Raw byte channels; optional text/JSON framing | Your own protocol, codec or RPC adaptation |

The right-hand column describes extension possibilities, not additional built-in implementations. External relays, STUN/TURN and platform services are supplied by the deployment.

## The application API

DeviceNet-owned primary classes and contracts use the `DN` prefix (`DNChannel`, `DNRuntime`, `DNTransportProvider`). The channel I/O contract is `DNChannelIO`, a Node.js `Duplex` type alias. Third-party networking types and the `createDeviceNetwork` factory retain their names. See the [naming and migration guide](docs/contributing/architecture.md#dn-命名与迁移).

After the host configures, starts and authorizes the two devices, application code uses the same channel interface regardless of the selected transport.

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

  for (;;) {
    const bytes = await channel.read()
    if (bytes === null) break
    // Consume the reply bytes.
  }
} finally {
  await channel.close()
}
```

These are API illustrations, not a standalone, tested example. The host still needs to configure providers, discover the peer and verify trust. A channel is a byte stream: a single read is not a message boundary.

See [Getting started](docs/guide/getting-started.md) for the device setup and [Connection policies](docs/guide/advanced/routing.md) for optional routing controls.

## Build from source

Requires Node.js 22.18.0 or later.

```sh
git clone https://github.com/gao-xiangyang/devicenet.git
cd devicenet
npm ci
npm run build
```

DeviceNet is currently a **0.1.0-alpha.1 development preview**. The npm package configuration and independent-consumer verification are merged, but the package is not yet published. Runnable examples are available under `examples/`, including the browser Explorer and local test Hub.

## Documentation

| Read this if you want to… | Start here |
| :--- | :--- |
| Understand what DeviceNet solves | [Overview](docs/overview/introduction.md) |
| Choose a networking setup | [Deployment patterns](docs/overview/networking.md) |
| Understand the technical model | [Architecture](docs/overview/architecture.md) |
| Understand Channel, Stream and multiplexing | [Channel model](docs/overview/channel-model.md) |
| Integrate the SDK | [User guide](docs/guide/getting-started.md) |
| Add your own providers | [Extension guide](docs/guide/extending/index.md) |
| Work on DeviceNet itself | [Contributing](CONTRIBUTING.md) |

The [documentation website](https://gao-xiangyang.github.io/devicenet/) is the intended hosted entry point; the Markdown links above remain available when Pages deployment is unavailable.

## Project status

The core, built-in providers and public contracts exist in the repository. Real multi-machine, NAT traversal, relay lifecycle, platform compatibility and security regression tests are still required before a production-readiness claim. See [capabilities and limitations](docs/overview/capabilities.md) and [testing](docs/contributing/testing.md).

DeviceNet is not a VPN, a remote-desktop product, a device-management server or a business RPC framework. It is the networking foundation on which such application-level services can be built.

## License

[MIT](LICENSE) · [Issues](https://github.com/gao-xiangyang/devicenet/issues) · [Security policy](SECURITY.md)

# Changelog

All notable changes to DeviceNet are documented here. Versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Breaking changes (TypeScript/JavaScript API)

- DeviceNet-owned primary classes and core contracts use the `DN` prefix; e.g. `DNChannel`, `DNRuntime`, `DNTransportProvider`, `DNWebRTCTransportProvider`, `DNError`.
- `ByteChannel` becomes `DNChannelIO` (still Node.js `Duplex`); transport connection methods `openStream` / `onStream` become `openChannel` / `onChannel`, and `openStreamTimeoutMs` becomes `openChannelTimeoutMs`. No legacy aliases.
- Factories, business method names, error codes, wire protocol identifiers and provider names remain unchanged. This is an API naming change, not an implementation of WebRTC multiplexing.

## [0.1.0-alpha.1] — planned first preview

### Added
- Independent device identity, multi-source device directory and configurable trust policies.
- Optional shared-connection recovery that retries the configured route after a carrier disconnects.
- Built-in manual discovery, mDNS and local trust.
- TCP, Circuit Relay v2 client and WebRTC transport implementations.
- Unified bidirectional byte channels, optional message framing, and connection policies.
- Public Discovery, Trust and Transport provider contracts.
- ESM distribution with TypeScript declarations and three public package entry points.

### Limitations
- Development preview; the public API and wire compatibility are not yet stable.
- Full real multi-machine, relay lifecycle, NAT traversal, concurrency and security validation remains in progress.
- Platform adapters, Web Explorer and independently validated application examples are separate work.
- This heading describes the planned preview. It is not a claim that npm publication or all acceptance tests have completed.

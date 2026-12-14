# Device Network Hub

`device-network-hub` is a local test service for device registration, discovery broadcasts, and end-to-end signaling relay. It does not carry business channels and does not make trust decisions. Devices continue to sign and verify signaling messages at the endpoints.

Start the service with:

```powershell
npm run example:hub -- --host=127.0.0.1 --port=18890
```

The service exposes a read-only status endpoint at `http://127.0.0.1:18890/devices` and accepts WebSocket clients at `ws://127.0.0.1:18890`.

The migrated `HubClient` is available from `examples/device-network-hub/lib/client.ts` for local integration tests. It registers the current device with a signed advertisement, reports online devices, forwards signed signaling envelopes, sends heartbeats, and reconnects with bounded backoff. The Hub is intentionally kept independent from the Explorer application. Explorer currently uses manual discovery and mDNS, so starting the Hub alone does not add Hub discovery to its page.

The implementation uses only Node.js built-ins and the DN contracts from `src/contracts`. It is an example and test service, not a production registry or signaling security boundary.

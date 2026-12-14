# Device Network Explorer

This is the runnable browser workbench for the DN Core. Each Node.js process is one device. The page uses the public `DNRuntime` API for discovery, trust, connection reuse, message channels, file channels, and WebRTC signaling.

Start two local devices with separate state and ports.

```powershell
npm run example:web -- --state=./data/explorer-a --web-port=18001 --network-port=19001 --advertise-host=127.0.0.1 --no-mdns
npm run example:web -- --state=./data/explorer-b --web-port=18002 --network-port=19002 --advertise-host=127.0.0.1 --no-mdns
```

Open both pages. Share the device description from one page, add it on the other page, and repeat in the opposite direction. Both devices must trust each other before opening a channel. Then use the Messages, Files, and Connections tabs.

`--no-mdns` means the device list only contains manually imported or persisted Manual Discovery records. Remove it to enable local mDNS discovery. `127.0.0.1` is only suitable for two processes on the same computer. Use a reachable LAN address in `--advertise-host` for two computers.

WebRTC is enabled by default. Select it in the advanced connection settings to use the manual Offer/Answer handoff. STUN and TURN can be supplied with `--ice-server` and `--turn`. Relay client addresses can be supplied with `--relay`.

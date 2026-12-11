# devicenet

独立的设备发现、信任、连接和 Channel 通信 Core。Core 不依赖 DSH、Cordis 或 Electron。

## 能力

- TCP Provider，使用 libp2p TCP、Noise、Yamux 和 Identify
- Circuit Relay v2 客户端 Provider
- WebRTC Provider，使用 werift 和手工签名信令
- Manual、mDNS 和 QR 设备描述交换
- LocalTrustProvider、本地持久身份和信任撤销
- `upgradeDuplex`，将已建立的安全 Duplex 绑定到 Core DeviceIdentity

## 本地验证

```sh
npm install
npm run typecheck
npm run build
```

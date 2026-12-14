# 选择和配置 Transport

普通业务直接调用 `openChannel` 即可。只有需要控制网络路径或连接复用时，才需要显式配置 Transport。

## 1. 内置 Provider

| Provider | 底层实现 | 适用场景 |
| --- | --- | --- |
| DNTcpTransportProvider | libp2p TCP、Noise、Yamux | 同机、局域网、可达 TCP 网络 |
| DNWebRTCTransportProvider | werift、ICE、DTLS、DataChannel | 跨网络协商数据路径 |
| DNRelayTransportProvider | libp2p Circuit Relay v2 | 通过指定 Relay 服务建立连接 |

三个 Provider 都实现同一个 DNTransportProvider 契约。业务层不需要针对不同 Transport 编写不同 Channel API。

## 2. TCP

`DNTcpTransportProvider` 的主要配置：

| 字段 | 作用 |
| --- | --- |
| name | 本机 Provider 实例名称，供 route 和 Channel options 引用 |
| type | 远端 Endpoint 使用的 wire compatibility ID |
| listen | 本机监听地址和端口 |
| advertiseHosts | 发布给远端拨号的主机地址 |
| capabilities | 声明是否支持 shared / dedicated |
| maxPending | Provider 允许的待处理连接上限 |
| dialTimeoutMs | 拨号超时 |
| closeTimeoutMs | 关闭等待期限 |
| allowDial | 本地出站地址白名单 |

```ts
const tcp = new DNTcpTransportProvider({
  name: 'tcp',
  type: 'tcp',
  listen: { host: '0.0.0.0', port: 18888 },
  advertiseHosts: ['192.168.1.20'],
  capabilities: { multiplex: true, dedicated: true },
  maxPending: 32,
  dialTimeoutMs: 10_000,
  closeTimeoutMs: 5_000,
  allowDial: address => address.host.startsWith('192.168.1.')
})

network.registerTransport(tcp)
```

`listen.host` 是本机绑定地址；`advertiseHosts` 是远端使用的可达地址。绑定 `0.0.0.0` 时不要公告 `0.0.0.0`。同机联调可公告 `127.0.0.1`；跨机器应公告真实 LAN 或公网地址。allowDial 应按应用策略限制可访问的目标。

## 3. mDNS Discovery

mDNS 是 Discovery，不是 Transport。它会读取 Transport 发布的 TCP Endpoint，并在局域网公告设备描述。

```ts
const mdns = new DNMdnsDiscoveryProvider({
  serviceName: 'office-pc',
  deviceName: 'Office PC',
  ttlMs: 15_000,
  transport: 'tcp'
})
network.registerDiscovery(mdns)
```

网络必须允许 mDNS 组播。多个网卡、多个服务实例和防火墙规则会影响可见性。mDNS 只帮助发现设备，不授予信任。

## 4. WebRTC

`DNWebRTCTransportProvider` 使用独立的信令交换依赖：

```ts
const signaling = new DNManualSignalingExchange()
const webrtc = new DNWebRTCTransportProvider({
  name: 'webrtc',
  type: 'webrtc',
  signaling,
  signalingName: 'manual',
  dialTimeoutMs: 20_000,
  iceServers: [
    { urls: 'stun:stun.example.net:3478' }
  ]
})
network.registerTransport(webrtc)
```

`signalingName` 会写入 WebRTC Endpoint，用于匹配双方使用的信令通道。双方必须能通过该通道交换兼容的 Offer、Answer 和 ICE 信息。

使用 ManualSignalingExchange 时，宿主负责展示或传递签名信令：

```ts
const stopListening = signaling.onOutgoing(text => {
  showForManualTransfer(text)
})

// On the receiving device:
await signaling.importMessage(textFromPeer)
```

内置 ManualSignalingExchange 会验证信令签名、目标设备、期限、消息大小和重放。不要把独立信令签名当作 WebRTC DTLS 身份绑定的替代品。

### ICE、STUN 与 TURN

- STUN 用于发现可用的公网候选地址。
- TURN 在无法直连时转发 WebRTC 数据。
- 是否需要 TURN 取决于双方 NAT、防火墙和网络策略。
- TURN 凭据应由可信后端按需签发短期凭据，不要写入源码或公开设备描述。

当前 Provider 声明 `multiplex: true` 和 `dedicated: true`。一个 PeerConnection 使用连接级 Control DataChannel 完成设备身份认证，每个业务 Channel 使用独立 Business DataChannel。共享连接上的后续业务 Channel 不重新执行初始 Offer/Answer、ICE 和 DTLS。

## 5. Circuit Relay v2

```ts
const relay = new DNRelayTransportProvider({
  name: 'relay',
  type: 'relay',
  capabilities: { multiplex: true, dedicated: true },
  config: {},
  relayAddresses: [
    '/ip4/203.0.113.10/tcp/4001/p2p/<relay-peer-id>'
  ]
})
network.registerTransport(relay)
```

`relayAddresses` 是部署方允许使用的 Relay multiaddr 白名单。远端设备需要通过相应的预约机制发布可用 Relay Endpoint。SDK 提供客户端 Transport，不部署 Relay 服务端。

Relay 只改变网络承载路径，不改变业务 Protocol 或 Channel API。连接是否建立仍取决于 Relay 可达性、预约状态和双方授权。

## 6. 严格选择 Transport

`DNChannelOptions.transport` 使用本机 Provider 的 `name`，不是 Endpoint 的 `type`：

```ts
const channel = await network.openChannel(peerId, '/app/control/1', {
  transport: 'tcp',
  connection: 'shared',
  group: 'control',
  timeoutMs: 5_000
})
```

显式指定 Transport 时，Core 不应静默回退到另一种 Provider。若希望 Core 在允许范围内选择路径，请使用 Group route 配置，见[连接策略](routing.md)。

## 7. 选型建议

- 同机、局域网和可达 TCP：优先 TCP。
- NAT 环境且双方能协商：使用 WebRTC，按需配置 STUN/TURN。
- 需要经指定基础设施中继：使用 Circuit Relay v2。
- 需要企业目录或账户授权：增加 Discovery / Trust，不必因此替换 Transport。
- 需要专有网络：实现自定义 Transport，保持 DNChannelIO 契约。

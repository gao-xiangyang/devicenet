# 选择网络连接方式

普通应用使用 openChannel 即可。只有需要特定网络条件时才选择内置 Provider。

## 内置能力

| Provider | 适用场景 | 注意 |
| --- | --- | --- |
| DNTcpTransportProvider | 同机、局域网或公网可达 TCP | 监听和公告真实地址；限制 allowDial |
| DNRelayTransportProvider | 经指定 Circuit Relay v2 中继 | 需要已配置的外部 Relay 与真实预约 |
| DNWebRTCTransportProvider | 通过 ICE 协商网络路径 | 当前单通道独占；需可互通的信令 |
| DNMdnsDiscoveryProvider | 局域网自动发现 | 仅交换已发布 Endpoint；不授信 |
| DNManualDiscoveryProvider | 手工交换设备描述 | 可持久化；不授信 |
| DNLocalTrustProvider | 用户明确确认远端身份 | 宿主先 init，注册后使用 |

TCP 的装配流程见 [创建设备](../basics/devices.md)。构造参数有 name、type、listen、advertiseHosts、capabilities、maxPending、dialTimeoutMs、closeTimeoutMs、allowDial。`name` 是本地 Provider 实例名称；`type` 是双方兼容的 Endpoint 类型。`allowDial` 应明确限制允许的地址范围，不要对来自未知设备的任意目标开放访问。

## mDNS

```js
const mdns = new DNMdnsDiscoveryProvider({
  serviceName: 'office-pc', deviceName: 'Office PC', ttlMs: 30_000,
  transport: 'tcp'
})
network.registerDiscovery(mdns)
```

宿主须注册能发布可达 TCP 地址的 Transport。不同网络、防火墙、网卡及组播限制影响发现。mDNS 实际双机测试仍需要验收。不要通过 mDNS 自动授权。

## Relay

```js
const relay = new DNRelayTransportProvider({
  name: 'relay', type: 'relay/1',
  capabilities: {multiplex: true, dedicated: true},
  config: {},
  relayAddresses: [configuredRelayMultiaddr]
})
network.registerTransport(relay)
```

configuredRelayMultiaddr 是部署者提供的真实、受信中继 multiaddr，包含中继 PeerId。没有配置中继白名单时不得假设可以拨号。远端设备需要实际发布对应预约地址。SDK 不部署 Relay 服务端；预约续期、失效与恢复尚需实际服务验收。

## WebRTC

```js
const signaling = new DNManualSignalingExchange()
const rtc = new DNWebRTCTransportProvider({
  name: 'webrtc', type: 'webrtc/1', signaling,
  signalingName: 'manual',
  dialTimeoutMs: 120_000,
  iceServers: configuredIceServers
})
network.registerTransport(rtc)
const dispose = signaling.onOutgoing(text => displayForManualCopy(text))
// 由另一端在其本机 signaling.importMessage(text) 导入。
```

装配的 DNManualSignalingExchange 必须在发送前有 onOutgoing 接收者。两端使用兼容 type 与 signalingName，交换器由宿主决定。Offer/Answer 属于一次协商，不是长期设备目录数据。手工交互必须同时设置 Core 请求 timeoutMs/limits 与 Provider 期限，不能只延长 UI 倒计时。

configuredIceServers 来自真实 STUN/TURN 配置，不在公开文档中写入凭据。WebRTC 可能直连或 TURN 中继；不能只因使用 WebRTC 就认定打洞成功。实际路径未被底层确认时显示 unknown。

当前 WebRTC 实现为一个 PeerConnection 配一个 DataChannel，并在该 DataChannel 上承载内部控制帧和唯一一条业务字节流；能力声明为 `multiplex:false, dedicated:true`。因此当前应使用 openChannel 按需建立独占通道，不要假设 connect(shared) 可以预建 WebRTC 共享连接。

这属于当前 Provider 的实现限制，不是 WebRTC 协议限制。目标架构是在同一 PeerConnection/SCTP 关联上创建多个独立 DataChannel，每个 DataChannel 适配成统一 Channel；后续通道不应重新执行初始 Offer/Answer、ICE 和 DTLS。该能力尚未实现和 PoC 验证。DataChannel 本身是消息接口，Adapter 必须处理分片/重组、缓冲背压、关闭和错误，不能直接把 send() 等同于字节流 write()。详见[Channel 模型](../../overview/channel-model.md)。

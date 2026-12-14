# DeviceNet：让应用跨设备通信

**DeviceNet 把设备发现、身份授权、连接选择和业务通道整合成一套可组合的应用层网络能力。**

它面向 Node.js / TypeScript 应用开发者。你可以在桌面软件、Agent、开发工具、文件协作服务或企业系统中使用它，让一台设备上的业务能力被另一台可信设备访问。

DeviceNet 不要求你先建设一套完整的网络平台。常见能力已经有内置实现；当应用需要接入企业账户、设备目录或专有网络时，再单独替换对应 Provider。

![Device-to-device communication with optional platform coordination and relay paths](images/topology.svg)

## 1. 从应用问题出发

设想一个桌面应用运行在多台电脑上：

- 用户希望在另一台电脑继续查看原设备上的 Agent 会话。
- 文件需要在两台设备之间传输，不希望先上传到第三方云盘。
- 本机工具或服务需要被另一台已授权设备调用。
- 多个业务通道需要并行工作，但不希望每个业务自己维护一套网络连接。
- 产品已有账号和设备管理后台，希望继续使用原有身份体系。

这些场景都涉及设备身份、地址发现、授权和连接生命周期。若每个业务模块自己实现，通常会出现多套设备列表、多套信任判断和彼此不兼容的传输接口。

DeviceNet 把这些能力从业务中抽离出来。应用仍然定义自己的业务协议，DeviceNet 负责将协议通道建立在目标设备上。

## 2. DeviceNet 负责什么？

| 问题 | DeviceNet 概念 | 解决的事情 |
| --- | --- | --- |
| 目标设备是谁？ | Device Identity | 使用持久公钥身份标识设备，不依赖 IP 或显示名称 |
| 怎样知道设备在哪里？ | Discovery | 获取设备描述和当前可用的 Endpoint |
| 是否允许与它通信？ | Trust | 对实际认证的设备身份执行授权判断 |
| 怎样建立网络连接？ | Transport | 使用 TCP、WebRTC、Relay 或自定义网络实现 |
| 如何承载不同业务？ | Channel | 为每个业务协议提供独立双向字节通道 |
| 哪些业务共享连接？ | Connection Policy / Group | 控制共享、独占及连接池隔离 |

![Built-in and custom providers use the same DeviceNet Core and application API](images/providers.svg)

DeviceNet 内置 Manual、mDNS、Local Trust、TCP、WebRTC 和 Circuit Relay v2 客户端。Discovery、Trust、Transport 是三个独立扩展点，外部实现与内置实现遵循相同契约。

## 3. 它与 Socket、WebRTC、libp2p、VPN 有什么区别？

| 技术 | 主要解决 | DeviceNet 与它的关系 |
| --- | --- | --- |
| Node.js Socket | 两个进程之间传输字节 | DeviceNet 可复用 Socket/网络承载，但额外管理设备身份、发现、授权、连接复用和业务 Channel |
| WebRTC | 跨网络协商实时数据连接 | DeviceNet 将 WebRTC 作为一种 Transport，统一信令依赖、身份验证和业务通道 |
| libp2p | 可组合的 P2P 网络协议栈 | DeviceNet 的 TCP 与 Relay 内置实现复用 libp2p；Core 的业务 API 不依赖 libp2p 类型 |
| VPN / Overlay Network | 提供系统级 IP 网络或虚拟路由 | DeviceNet 是应用层 SDK，只让应用协议访问已授权设备，不创建虚拟网卡 |

如果你的程序只需要一条简单 TCP 连接，直接使用 Socket 可能更轻量。如果你需要任意应用透明访问对端 IP 网络，应选择 VPN 或系统级组网方案。DeviceNet 适合需要设备级身份、多个业务协议和可替换网络能力的应用。

## 4. 内置能力与自定义能力

| 类别 | 当前内置 | 典型自定义方向 |
| --- | --- | --- |
| Discovery | Manual、mDNS、QR 描述工具 | HTTP 目录、MQTT、企业设备平台 |
| Trust | DNLocalTrustProvider | 账户授权、组织策略、设备合规策略 |
| Transport | DNTcpTransportProvider、DNWebRTCTransportProvider、DNRelayTransportProvider | SSH 隧道、私有网络、其他安全传输 |

内置 Relay 是客户端 Provider，不包含生产 Relay 服务端。WebRTC 需要信令交换；内置 ManualSignalingExchange 支持手工交换签名信令，宿主也可以接入自己的信令系统。STUN/TURN 和平台服务由部署者提供。

## 5. 一套 Channel，承载多种业务

![One logical Channel API can use dedicated, stream-backed or frame-backed bindings](images/channels.svg)

应用通过协议名注册处理器，再向远端设备打开对应协议：

```ts
network.handle('/app/session/1', async (channel) => {
  // Read and write bytes for this application protocol.
})

const channel = await network.openChannel(peerId, '/app/session/1')
```

Channel 是统一的业务层字节流抽象，不等于 Stream、DataChannel 或 Socket。不同 Transport 可以使用独占连接、底层 Stream/DataChannel 或帧复用来承载 Channel。连接复用策略和业务协议彼此独立。

## 6. 可以构建什么？

| 应用方向 | 典型业务 |
| --- | --- |
| 多设备办公 | 远程会话、工作区访问、设备间文件交换 |
| Agent 协作 | 工具调用、任务委托、流式结果、Agent 节点通信 |
| 远程开发 | 远端终端、文件操作、开发环境访问 |
| 企业设备协作 | 设备间业务服务、内部工具和安全数据交换 |
| 边缘节点应用 | 节点状态、控制指令、传感数据与本地服务访问 |

这些是建立在 DeviceNet 上的应用方向，不是 SDK 内置的成品功能。

## 7. 下一步

- [组网方案](networking.md)：了解局域网、跨网络和自有平台如何组合。
- [架构设计](architecture.md)：了解 Provider、身份、Connection 和 Channel 的职责边界。
- [内置能力](capabilities.md)：查看各项能力的配置要求。
- [快速开始](../guide/getting-started.md)：运行 Explorer 并在应用中使用 Runtime。

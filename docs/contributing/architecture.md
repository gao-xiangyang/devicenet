# 内部架构与设计不变量

本文面向 Core 源码维护者，而非普通应用开发者。公共契约以 `src/contracts` 和正式导出入口为准；内部类可在不改变契约的前提下演进。

## DN 命名与迁移

DeviceNet 自有的主要类（包括 Core 内部类、内置 Provider、存储、信令、传输适配类）和核心公共契约使用 `DN` 前缀。领域概念仍然称为 Transport、Connection、Channel；前缀只是代码命名规则，不增加领域层级。

| 原名称 | 当前名称 |
| --- | --- |
| DeviceNetwork / DeviceNetworkRuntime / NetworkRuntime | DNDeviceNetwork / DNRuntime / DNRuntimeImpl |
| Channel / ByteChannel / DuplexChannel | DNChannel / DNChannelIO / DNManagedChannel |
| TransportConnection / InboundStream / InboundStreamHandler | DNTransportConnection / DNInboundChannel / DNInboundChannelHandler |
| DiscoveryProvider / TrustProvider / TransportProvider | DNDiscoveryProvider / DNTrustProvider / DNTransportProvider |
| ConnectionManager / ManagedConnection | DNConnectionManager / DNManagedConnection |
| TcpTransportProvider / TcpTransportConnection | DNTcpTransportProvider / DNTcpConnection |
| RelayTransportProvider | DNRelayTransportProvider |
| WebRtcTransportProvider / WebRtcConnection / DataChannelDuplex | DNWebRTCTransportProvider / DNWebRTCConnection / DNWebRTCChannelIO |
| NetworkError / NetworkErrorCode | DNError / DNErrorCode |
| TransportConnection.openStream / onStream | DNTransportConnection.openChannel / onChannel |
| NetworkLimits.openStreamTimeoutMs | DNNetworkLimits.openChannelTimeoutMs |

其他自有 Provider、Store、上下文、Options、Info、消息及信令契约也遵循相同前缀规则。所有底层原生类（Node.js Duplex、werift RTCPeerConnection / RTCDataChannel、libp2p Connection / Stream）保留原名。DeviceId、ProtocolId、Dispose、Direction、DialOptions、Codec 等通用基础类型及 createDeviceNetwork、createMessageChannel 等函数、业务方法、包入口不改名。既有协议版本、错误 code、字段及 wire format 不随本次命名变更而改变。

DNChannelIO 仍是 Duplex 类型别名，不代表另一种业务 Channel，也不要求底层使用真实网络 Stream。DNManagedChannel 将 I/O 契约包装为业务 DNChannel。DNWebRTCTransportProvider 管理信令与建连；DNWebRTCConnection 持有 werift 的 RTCPeerConnection，使用一个 Control DataChannel 完成连接级身份绑定，并管理多个独立 Business DataChannel；DNWebRTCChannelIO 逐条适配业务 RTCDataChannel。

当前为未正式发布的 alpha，直接采用新命名，不保留旧导出别名。旧代码及本地尚未提交的改动需同步迁移；不应为了重命名而改变握手、加密或复用行为。

## 模块职责

| 模块 | 责任 |
| --- | --- |
| DNRuntimeImpl | 生命周期、业务 facade、模块装配与事件 |
| DNIdentityService | 加载/持久化 Ed25519 身份与受控签名 |
| DNDeviceDirectory | 设备来源合并、候选地址及过期 |
| DNProviderRegistry | 注册、启动/停止、代际、Endpoint 发布 |
| DNTrustManager | 评估聚合、授权修订与诊断摘要 |
| DNConnectionManager | 候选、连接策略、池、拨号和准入 |
| DNManagedConnection | 单个连接的状态、通道与资源所有权 |
| DNProtocolRegistry | 注册业务处理器、跟踪入站通道 |
| DNManagedChannel / DNFramedMessageChannel | 原始读写、生命周期及可选消息分帧 |

```mermaid
flowchart TB
    R[DNRuntimeImpl] --> I[DNIdentityService]
    R --> P[DNProviderRegistry]
    R --> D[DNDeviceDirectory]
    R --> T[DNTrustManager]
    R --> C[DNConnectionManager]
    R --> B[DNProtocolRegistry]
    C --> P
    C --> D
    C --> T
    C --> M[DNManagedConnection]
    M --> H[DNManagedChannel]
    B --> H
```

## 运行链路

Runtime 初始化身份，然后 Registry 并发启动已注册 Provider。Transport 发布 Endpoint；Discovery 从 Context 读取快照、监听变化并 announce 远端设备。Discovery 和 Trust 都不主动拨号。

`openChannel` 查目录并选择已启用且符合约束的 Transport/连接。新建安全连接时，Transport 完成密码学认证和 group/usage 绑定；接收端通过 context.accept 进行本地准入，发送确认后拨号端才能返回连接；拨号端 Core 再执行本地授权。开流请求必须独立进行协议准入。DNProtocolRegistry 执行业务 handler，处理完成后清理通道。

## 必须保持的不变量

1. **依赖方向。** Core contracts/internal 不导入具体网络库。内置实现与外部 Provider 使用同一契约。Core 不承载 DSH、Cordis、Electron、账户服务或业务协议。
2. **真实身份绑定。** DeviceId 由原始 32 字节 Ed25519 公钥 SHA-256 派生。Transport 认证的是实际安全会话对端，不只是独立签名消息。具体密钥适配不进入通用契约。
3. **发现与授权分离。** Discovery 只交换数据；Endpoint 由 Transport 产生、撤回；同一设备可有多来源。授权依据已认证身份而不是来源标签或在线状态。
4. **最小暴露。** 私钥、账户令牌、信令凭据不进入业务接口、日志或公共诊断。当前 signer 是受控能力；内置适配必须留在可信边界。
5. **失败关闭。** 强制策略不可用或未知时不得降级放行；身份、授权和绑定失败不能通过另一个 Transport 绕过。
6. **连接选择。** Provider name 与 wire type 分开。组允许范围同时约束拨号、复用与入站。auto/shared 可复用，dedicated 必须新建；同一安全连接不能跨 Group 共享。新建候选先按配置排序，再按实际能力选择承载模式。multiplex 与 dedicated 是独立能力，不是两种互斥的 Channel 类型。
7. **资源所有权。** Registry 管 Provider 代际；DNConnectionManager 管候选与连接任务；DNManagedConnection 管单条连接及其通道。唯一底层承载不能被多个逻辑连接重复拥有。所有异步操作应处理取消、截止时间和迟到结果。
8. **字节流正确性。** 统一 Channel 契约要求有界背压、可靠顺序、全双工、独立半关闭、正常 EOF/异常终止区分。底层 Binding 可以是独占承载、Stream/DataChannel 适配或帧复用；消息边界只属于可选业务分帧。
9. **清晰的扩展。** 信令是具体 Transport 的依赖，不增加第四类 Provider；STUN/ICE/TURN 由具体实现按需复用成熟库，不统一重造。
10. **诊断诚实。** path 取实际选中路径，未知就是 unknown；在线、发现、信任、连接与通道是不同状态。
11. **Channel 统一。** Channel 是业务层逻辑通信对象，不等同于 Socket、Stream、DataChannel 或 Packet。不同 Transport 通过内部 Binding/Adapter 提供相同的 Channel 契约，不向业务层泄露底层类型。
12. **复用机制可替换。** 多路复用可以使用底层 Stream，也可以使用带 Channel ID 的帧协议。帧复用必须处理分帧、解复用、缓冲、背压、关闭和错误；底层不可靠或无序时，还必须补齐 DNChannelIO 所要求的可靠、有序语义。
13. **策略分离。** Group 决定连接复用隔离，route 决定 Transport/Connection 选择，priority/QoS 决定发送调度。三者不可混用；当前公共 API 不承诺通道优先级调度。
14. **认证与准入分层。** Connection 认证真实设备身份并绑定安全上下文；在同一有效安全上下文中创建新 Channel 时可复用认证结果，但每条 Channel 仍需执行 protocol admission 和相应业务授权。不得在认证完成前交付业务数据。
15. **方向与生命周期分离。** Connection 的建立方向不决定 Channel 的创建方向。目标架构允许双方在共享连接上创建 Channel；关闭单条 Channel 不得误关共享 Connection，Connection 失效则必须终止其所有 Channel。

正常授权续期与失效/撤销不能混成一种操作；待拨号、待准入和业务通道都应参与安全清理。当前剩余边界及验收见 [测试规范](testing.md)。

## 远期架构研究（暂缓）

[Connection、Channel 与通信协议演进研究](future/protocol-evolution.md)记录了对 Guacamole 和 RDP 的借鉴、候选协议设计及重新评估条件。该文档仅作远期技术储备，不是当前规范、开发任务或发布阻塞项。近期以真实业务接入及已出现的问题修复为主，保持现有公共契约与 Transport 架构，不依据研究稿自动启动重构。

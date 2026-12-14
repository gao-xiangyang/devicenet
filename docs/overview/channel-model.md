# Channel 模型：统一抽象，不统一底层实现

> Channel 是 DeviceNet 面向应用的统一通信对象。Stream、DataChannel、Socket 和数据帧只是它可能使用的底层承载方式。

## 核心结论

公共业务接口是 `DNChannel`，Core 实现为 `DNManagedChannel`。传输侧 I/O 契约 `DNChannelIO` 是 Node.js `Duplex` 类型别名。Transport 通过 `DNTransportConnection.openChannel()` / `onChannel()` 提供底层承载，Core 将其包装成业务 Channel。

**业务层始终只使用同一种 Channel 契约。** 不需要知道底层是 Socket、Yamux Stream、WebRTC DataChannel，还是带 Channel ID 的帧复用器。

## 1. 概念边界

| 概念 | 定义 | 例子 |
| --- | --- | --- |
| Transport | 一种设备间连接技术及其 Provider 实现 | TCP、WebRTC、QUIC、SSH |
| Connection | 两个设备之间经身份认证、由 Core 管理的逻辑连接资源 | TCP Socket、PeerConnection、QUIC Connection |
| Channel | 上层业务使用的独立双向通信对象 | 会话、文件、RPC、事件通道 |
| Binding / Adapter | 将底层承载适配成统一 Channel 契约的内部实现 | Socket Adapter、Stream Adapter、DataChannel Adapter、Frame Mux |
| Stream | 在某个 Connection 上承载独立数据序列的底层抽象 | Yamux Stream、QUIC Stream、SSH Channel |
| Packet / Frame | 一次传输的数据单元，可携带通道标识和负载 | UDP Datagram、WebSocket Binary Message、自定义帧 |
| Message | 业务协议定义的完整消息 | JSON 请求、文件元数据、事件 |

Channel 与 Stream 不是同义词。一个 Stream 可以承载一个 Channel；一个 Channel 也可以直接绑定独占连接，或由多帧共同承载。

## 2. 三种常见 Binding

### 2.1 Dedicated carrier

一个业务 Channel 独占一个 Connection 的数据承载。

```text
DNChannel A ─── Connection A
DNChannel B ─── Connection B
DNChannel C ─── Connection C
```

适用于底层不提供多路复用、或业务明确要求连接隔离的情况。它仍然是同一个 DNChannel 类型。

### 2.2 Native Stream / DataChannel

一个 Connection 上创建多个独立的底层子通道，每个 Channel 绑定其中一个。

```text
Connection
  ├── Yamux Stream / QUIC Stream / SSH Channel ─── DNChannel A
  ├── WebRTC DataChannel                       ─── DNChannel B
  └── Yamux Stream / DataChannel               ─── DNChannel C
```

`multiplex: true` 表示同一个逻辑 Connection 能承载多个独立业务 Channel，不要求必须采用某一种 Stream 实现。

### 2.3 Framed multiplexing

底层只有一个双向数据承载时，也可以定义帧格式并为每条 Channel 分配 ID：

```text
Connection
  ├── Frame { channelId: A, payload: ... }
  ├── Frame { channelId: B, payload: ... }
  ├── Frame { channelId: A, payload: ... }
  └── Frame { channelId: C, payload: ... }

Receiver
  ├── channelId A → DNChannel A
  ├── channelId B → DNChannel B
  └── channelId C → DNChannel C
```

虚拟通道不必一定由 Stream 实现。只要两端共同实现帧编码、解码、分发、每通道缓冲、关闭和错误语义，就可以在一个承载上实现多个逻辑 Channel。

但“能够分流”不等于“自动具备可靠字节流”。当前 DNChannelIO 契约要求可靠、有序、全双工、有界缓冲并支持半关闭。原始 UDP 等不保证可靠和有序的底层协议，必须由 Adapter 补齐分片重组、序号、重传、去重、流量控制和关闭语义。

## 3. 对外 Channel 契约

当前公共 `DNChannel` 提供：

- 身份和诊断：`id`、`deviceId`、`protocol`、`group`、`connectionId`、`state`。
- 双向字节读写：`read()`、`write(data)`。
- 半关闭本端写方向：`closeWrite()`。
- 正常关闭：`close()`。
- 异常终止：`abort(error)`。
- 生命周期结果：`closed`。

一次 `write` 不对应一次 `read`。底层 DataChannel 的消息边界也不等于业务消息边界。需要消息边界时，可以使用可选的 `createMessageChannel` / Codec，或自行定义 framing。

## 4. 连接策略与 Group

| 维度 | 解决的问题 | 说明 |
| --- | --- | --- |
| `multiplex` | 一个 Connection 能否承载多个 Channel | Transport 能力 |
| `dedicated` | 能否为一个 Channel 新建独占 Connection | Transport 能力 |
| `auto/shared/dedicated` | Core 如何选择和使用 Connection | 连接策略 |
| `group` | 哪些 Channel 可以共享同一连接池边界 | 连接复用隔离 |
| `route` | 选择哪个 Transport / Connection 路径 | 路由策略 |
| `priority / QoS` | 不同 Channel 的数据如何排队、限速和调度 | 独立调度策略 |

`multiplex` 与 `dedicated` 是正交能力。一个 Transport 可以同时支持两者。支持共享时，Core 可以复用同组健康连接；dedicated 则为当前业务 Channel 新建独占连接。

Group 不是优先级、带宽保障、租户隔离或业务授权。当前公共 API 不承诺 Channel priority / QoS。

## 5. Connection 认证与 Channel 准入

1. 建立 Connection 时，Transport 验证实际对端身份，并将身份绑定到真实安全会话。
2. 在同一个有效安全上下文中创建更多 Channel，可以复用连接级身份认证。
3. 每条 Channel 仍须检查 Protocol 是否被对端注册，并执行相应业务准入。
4. 身份信任撤销、认证上下文失效或 Connection 关闭时，绑定的 Channel 必须失效。

原则是：**连接级身份认证，通道级协议准入。** 不得在认证和准入完成前向业务层交付数据。

## 6. 方向与生命周期

Connection 的建立方向与 Channel 的创建方向不是同一个概念。目标架构允许任一设备在已认证的共享 Connection 上创建新 Channel；具体 Transport 必须支持相应的入站和出站子通道操作。

关闭共享 Connection 上的一条 Channel，不得误关闭其他 Channel。Connection 关闭或安全上下文失效时，所有绑定的 Channel 都必须得到明确的关闭或错误通知。

Channel 在 Connection 之间迁移是独立的恢复能力，不属于当前基础契约。没有恢复协议和业务幂等设计时，不应宣称无损迁移或自动重放。

## 7. 当前内置实现

| Transport | Channel Binding | 说明 |
| --- | --- | --- |
| TCP | Yamux Stream | 一个安全连接上创建多个独立 Stream |
| Circuit Relay v2 | libp2p 安全连接及 Yamux Stream | Relay 提供承载，业务仍使用同一 Channel API |
| WebRTC | 独立 Business DataChannel | 一个 PeerConnection 使用 Control DataChannel 完成连接级身份绑定；每个业务 Channel 使用独立 DataChannel |

WebRTC Provider 声明 `multiplex: true, dedicated: true`。共享 PeerConnection 上创建后续业务 Channel 不重新执行初始 Offer/Answer、ICE 和 DTLS。每条 DataChannel 由 DNWebRTCChannelIO 适配为相同的 DNChannelIO。

## 8. 实现规则

- 不公开 `PhysicalChannel` / `VirtualChannel` 等不同业务类型。
- 不把 Channel 与 Stream、DataChannel、Socket 或 Packet 画等号。
- 优先复用成熟的底层 Stream / DataChannel；只有底层没有合适子通道时才考虑 Frame Mux。
- Adapter 必须通过统一 Channel 契约测试，不能只证明底层 API 能发送数据。
- `multiplex: true` 必须意味着多条 Channel 可以独立打开、读写、关闭和隔离。
- Group、路由、优先级、可靠性和业务授权分别建模，不把它们塞进同一个配置项。

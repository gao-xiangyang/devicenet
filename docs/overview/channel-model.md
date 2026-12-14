# Channel 模型：统一抽象，不统一底层实现

> 本文定义 DeviceNet 的 Channel 架构原则。它描述统一的目标模型，并明确区分当前已实现能力与后续建设目标。

## 核心结论

代码中的公共业务接口命名为 `DNChannel`，Core 实现为 `DNManagedChannel`，传输侧 I/O 契约为 `DNChannelIO`（Node.js `Duplex` 类型别名）。`DNTransportConnection` 通过 `openChannel()` / `onChannel()` 提供该 I/O 契约。本文仍使用 Channel、Connection、Transport 表达领域概念，不将代码前缀视为额外架构层。自有类命名与旧 API 迁移见[内部架构](../contributing/architecture.md#dn-命名与迁移)。

**Channel 是面向业务的统一逻辑通信对象；Stream、DataChannel、Socket 和数据帧只是它可能使用的底层承载方式。**

业务层只使用同一种 Channel API。不同 Transport 可以用不同机制实现 Channel，但必须满足相同的公共契约。实体连接独占和虚拟通道复用是不同的绑定方式，不是两种不同的业务类型。

## 1. 概念边界

| 概念 | 定义 | 例子 |
| --- | --- | --- |
| Transport | 一种设备间连接技术及其 Provider 实现 | TCP、WebRTC、QUIC、SSH、WebSocket |
| Connection | 两个设备之间经身份认证、由 Core 管理的逻辑连接资源 | TCP Socket、PeerConnection、QUIC Connection |
| Channel | 上层业务使用的独立双向通信对象 | 会话、文件、RPC、事件通道 |
| Binding / Adapter | 将某种底层承载适配成统一 Channel 契约的内部实现 | Socket Adapter、Stream Adapter、DataChannel Adapter、Frame Mux |
| Stream | 在某个 Connection 上承载一段独立数据序列的底层抽象 | Yamux Stream、QUIC Stream、SSH Channel |
| Packet / Frame | 一次传输的数据单元，可携带通道标识和负载 | UDP Datagram、WebSocket Binary Message、自定义帧 |
| Message | 业务协议定义的完整消息 | JSON 请求、文件元数据、事件 |

Channel 与 Stream 不是同义词。Stream 是一种底层承载；Channel 是业务层抽象。一个 Stream 可以被一个 Channel 适配器独占使用，但 Channel 也可以直接绑定连接，或由多个数据帧共同承载。

## 2. Channel 的三种常见绑定方式

### 2.1 独占连接直接绑定

一个业务 Channel 使用一个独占 Connection 的数据承载。

```text
DNChannel A ─── Connection A
DNChannel B ─── Connection B
DNChannel C ─── Connection C
```

这适用于底层不提供多路复用、或业务明确要求连接隔离的 Transport。Channel 仍然是统一的 Channel 类型，只是与 Connection 一对一绑定。

能力通常表现为 `multiplex: false`、`dedicated: true`。

### 2.2 Stream / 原生子通道绑定

一个 Connection 上创建多个独立的底层 Stream 或 DataChannel，每个 Channel 绑定其中一个。

```text
Connection
  ├── Stream / DataChannel A ─── DNChannel A
  ├── Stream / DataChannel B ─── DNChannel B
  └── Stream / DataChannel C ─── DNChannel C
```

典型实现：

| 技术 | 底层子通道 |
| --- | --- |
| TCP + Yamux | Yamux Stream（由软件复用协议提供） |
| QUIC | QUIC Stream（协议原生） |
| WebRTC | SCTP 关联上的 DataChannel |
| SSH | SSH Channel |

`multiplex: true` 表示同一个逻辑 Connection 可以承载多个独立业务 Channel，不代表必须使用某一种 Stream 实现。

### 2.3 数据帧 / Packet 复用

底层只有一个双向数据承载，也可以在应用层定义帧格式，为每个 Channel 分配标识：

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

Frame Mux 负责编码、解码、通道分发、每通道缓冲与关闭语义。Scheduler 可以在写入底层承载之前按通道队列调度数据。它可以建立在 TCP、WebSocket、单条 WebRTC DataChannel 或其他双向消息/数据承载之上。

因此，虚拟通道不必一定通过 Stream 实现。只要两端共同实现相同的帧协议和生命周期语义，底层就可以承载多个逻辑 Channel。

但“可以分流”不等于“自动具备可靠字节流”。当前 DeviceNet Channel 契约要求可靠、有序、全双工、有界缓冲并支持半关闭。若底层是原始 UDP 等不保证可靠、有序的协议，适配层必须补齐必要的分片、重组、序号、重传、去重、流量控制和关闭语义；否则它不符合当前 DNChannelIO 契约。

## 3. 对外 Channel 契约

当前公共 `DNChannel` 提供：

- `id / deviceId / protocol / group / connectionId / state` 等身份与诊断信息；
- `read()` / `write()` 双向字节读写；
- `closeWrite()` 半关闭本端写方向；
- `close()` 正常关闭；
- `abort()` 异常终止；
- `closed` 生命周期结果。

当前契约是可靠、有序、全双工、有界缓冲的字节流。一次 `write` 不对应一次 `read`；底层 DataChannel 的消息边界也不等同于业务消息边界。需要消息边界时，使用可选的 DNMessageChannel/Codec 或业务自己的 framing。

不同 Adapter 必须把底层差异收敛到上述契约：

- Socket / Stream Adapter：映射字节读写、背压、半关闭和异常 EOF。
- DataChannel Adapter：将消息分片/重组为连续字节流，管理 bufferedAmount、背压、关闭和错误。
- Frame Mux Adapter：增加 Channel ID 与必要的帧控制信息，独立管理每条 Channel 的缓冲、分发和生命周期。

## 4. 连接策略、Group、Route 与 Priority

这些概念解决不同问题，不能互相代替。

| 维度 | 解决的问题 | 说明 |
| --- | --- | --- |
| `multiplex` | 一个 Connection 能否承载多个 Channel | Transport 能力 |
| `dedicated` | 能否为一个 Channel 新建独占 Connection | Transport 能力 |
| `auto/shared/dedicated` | Core 如何选择和使用 Connection | 连接策略 |
| `group` | 哪些 Channel 可以共享同一连接池边界 | 连接复用隔离；一个 Connection 只属于一个 group |
| `route` | 选择哪个 Transport / Connection 路径 | 路由策略 |
| `priority / QoS` | 不同 Channel 的数据如何排队、限速和调度 | 独立调度策略；当前不属于公共 Channel API 保证 |

`multiplex` 与 `dedicated` 是正交能力。一个 Transport 可以同时支持两者。支持共享时，Core 可以复用同组健康连接；dedicated 则为当前 Channel 新建独占连接。

Group 不是优先级、带宽保障、租户隔离或业务授权。未来如果增加 Channel priority，应由独立 Scheduler 管理每通道队列，并将可支持的优先级映射到具体 Transport。底层已经排入 TCP 发送缓冲区的数据无法被后到的高优先级数据越过，因此优先级不能承诺绝对抢占。

## 5. Connection 认证与 Channel 准入

设备身份认证属于 Connection 安全上下文：

1. 建立 Connection 时，验证实际对端身份，并将身份绑定到真实安全会话。
2. 在同一个、仍然有效的安全上下文中创建更多 Channel，可以复用 Connection 的认证结果，不需要对每个子通道重新做设备身份握手。
3. 每条 Channel 仍须检查 protocol 是否被对端注册、group/usage 绑定是否符合约束，以及该业务是否获得准入。
4. 身份信任撤销、认证上下文失效或 Connection 关闭时，相关 Channel 必须失效。

因此，原则是：**连接级身份认证一次，通道级协议准入和业务授权逐条执行。** 不得在 Connection 认证和准入完成前向业务层交付数据。

## 6. 方向与生命周期

Connection 的建立方向与 Channel 的创建方向不是同一概念。目标架构允许任一设备在已认证的共享 Connection 上创建新的 Channel；接收端通过对应 Transport 的 inbound 子通道机制接受或拒绝。某些 Transport 当前仍可能只允许连接拨号方创建业务通道，这属于具体实现限制，不应成为 Channel 抽象的定义。

关闭一条共享 Connection 上的 Channel，不得误关闭同一 Connection 上的其他 Channel。Connection 关闭或认证失效时，所有绑定的 Channel 都必须得到明确的关闭/错误通知。Stream ID、DataChannel ID 等底层标识只在对应 Connection 内有意义；Core 的 Channel ID 由 Core 自己管理。

Channel 未来能否在 Connection 之间迁移，是独立的恢复/迁移能力，不是当前基础契约。当前 Channel 仍依附于其 Connection 生命周期；不能在没有恢复协议和业务幂等设计时宣称无损迁移。

## 7. 当前实现状态与后续目标

| 项目 | 当前状态 |
| --- | --- |
| 公共 Channel | 已提供统一的双向字节流接口 |
| TCP | libp2p TCP + Noise + Yamux；通过 Stream 提供共享 Channel |
| Circuit Relay v2 | 复用 libp2p 安全连接与多路复用承载 |
| WebRTC | 一个 PeerConnection 使用连接级 Control DataChannel 完成身份认证，每个业务 Channel 绑定独立 DataChannel；能力声明为 `multiplex: true, dedicated: true` |
| WebRTC 多 DataChannel | 已实现并通过同机多通道集成测试。后续业务 Channel 不重新执行初始 SDP/ICE/DTLS，双方均可在共享连接上主动创建业务 Channel |
| Packet Mux | 统一 Channel 抽象允许此实现方式，但当前没有独立通用 Packet Mux Provider |
| Channel 优先级调度 | 当前公共 API 未提供 QoS/priority 保证 |

后续实现 WebRTC 多通道时，应在连接级身份认证完成后复用同一个 PeerConnection，为每条业务 Channel 创建独立 DataChannel，并将每条 DataChannel 适配成同一种 DNChannelIO。新通道不应重新执行初始 Offer/Answer、ICE 和 DTLS 握手。每条通道仍需独立完成 protocol admission。

## 8. 实现与评审规则

- 不公开 `PhysicalChannel` / `VirtualChannel` 等不同业务类型；对外始终是同一个 Channel 契约。
- 不把 Channel 与 Stream、DataChannel、Socket 或 Packet 画等号。
- 优先复用底层成熟的 Stream/DataChannel 能力；只有底层不提供合适的独立子通道时，才考虑 Frame Mux。
- 任何 Adapter 都必须通过统一 Channel 契约测试，不能只证明底层 API 能发送数据。
- `multiplex: true` 必须意味着多个 Channel 可以独立打开、读写、关闭和隔离；不能只因为底层能发多个消息就声明支持。
- 设计优先级、路由、分组、可靠性时分别建模，不把所有策略塞进 Channel 或 Group。
- 新增 Transport 时，业务层不应感知它内部使用 Stream 还是数据帧。

# DeviceNet 远期架构演进研究：Connection、Channel 与通信协议

> **状态：DEFERRED / 远期技术储备（非当前开发计划）**
>
> 记录日期：2026-12-15。依据 2026-12-15 对 DeviceNet 主分支（`cceb19d7`）的静态代码评审，以及 Apache Guacamole、Microsoft RDP 公开协议文档形成。
>
> 本文保存的是设计研究、候选方案和待验证问题，不是已批准的 wire specification，不代表已实现能力，也不是发布阻塞项。当前优先级：打通真实业务、验证跨设备通信、完成宿主集成。没有新的业务证据和明确架构决策，不得据本文启动系统性重构。

## 1. 背景与当前基线

DeviceNet 是应用层设备通信 SDK，而非远程桌面协议、VPN 或 RPC 框架。已确定的设计应继续保持：

- Discovery、Trust、Transport 是三个独立扩展点；内置与自定义实现使用相同契约。
- 业务通过 `openChannel(deviceId, protocol, options)` 与 `handle(protocol, handler)` 收发数据。
- `DNChannel` 是唯一的可靠、有序、全双工业务字节流抽象；`DNChannelIO = Duplex` 是 Transport 的 I/O 适配契约。
- 独占实体承载、原生 Stream/DataChannel、软件帧复用均可作为 Channel 的底层绑定，不能据此增加多套业务接口。
- Core 管理连接池、Group、shared/dedicated、身份授权、通道准入和资源生命周期；Transport 管理实际安全承载。
- TCP / Circuit Relay v2 使用 libp2p、Noise 与 Yamux；WebRTC 使用 werift、ICE、DTLS 和 SCTP，一个 PeerConnection 上有连接级 Control DataChannel 与独立业务 DataChannel。
- 连接级认证可在同一有效安全上下文内复用；每条业务通道仍需准入；Trust 不等于业务权限。
- Hub、SignalingExchange、STUN/TURN、Relay 服务的职责不同，不将信令服务变成业务数据中继。

基线来源：[内部架构](../architecture.md)、[Channel 模型](../../overview/channel-model.md)、[Transport 契约](https://github.com/gao-xiangyang/devicenet/blob/cceb19d7cfb58b1d9042c5a11ce555512da43491/src/contracts/transport.ts)。

### 当前与远期分开

| 领域 | 当前基础能力 | 远期候选（均未承诺） |
| --- | --- | --- |
| 连接 | 安全承载、身份绑定、双端 Trust、连接池 | 版本及能力协商、明确的控制状态机、保活与排空 |
| 通道 | 业务协议准入、独立读写、半关闭、共享/独占 | 统一终止语义、请求关联、显式错误传递 |
| 数据 | 底层可靠传输、分片适配、缓冲上限 | 接收窗口、聚合预算、可选公平调度 |
| 路由 | Provider、Group 和策略 | 路径质量诊断、恢复、受控迁移 |
| 业务 | 应用自己定义消息、文件及其他协议 | 应用 ACK、幂等、断点恢复，按业务需求设计 |

## 2. 外部协议研究

### 2.1 Apache Guacamole

Guacamole 使用长度前缀元素组成的指令协议，以 opcode 和参数定义交互；其逻辑数据流通过索引关联创建、数据块和终止操作。连接初始化涉及 select、args、connect、ready 等指令。不同版本还有能力参数及版本协商。

| 机制 | 启发 |
| --- | --- |
| 指令与参数长度 | 严格分帧、增量解析、明确最大尺寸，不假设一次网络读取等于一条消息 |
| file / pipe / audio / video 等流指令 | 将业务语义与传输载体分离；流可以拥有独立元数据 |
| blob / ack / end | 区分数据块、流处理确认与正常结束 |
| sync / nop | 区分处理同步、保活与底层可靠传输 |

Guacamole 的 blob ACK 属于其自身流协议，不能等同于 TCP ACK，也不能直接推导为 DeviceNet 必须对所有数据块逐一确认。其文本/ Base64 编码和远程桌面指令体系不应直接移植。

### 2.2 Microsoft RDP

RDP 基础连接序列将连接初始化、安全、参数与能力交换、通道连接和最终进入可用状态组织成多个阶段。DeviceNet 不需要照搬 RDP 的 MCS、许可、图形或 Windows 登录阶段；应借鉴其协议状态、兼容性和失败行为的定义方法。

| 机制 | 启发 |
| --- | --- |
| Capability Exchange | 本地声明不等于双端协商结果；版本及可选能力需要可验证的一致性 |
| Static Virtual Channel | 建立连接时配置逻辑通道的设计参考，不要求 DeviceNet 引入静态业务通道 |
| Dynamic Virtual Channel (DVC) | 连接后创建、传输和关闭逻辑通道，与现有 openChannel 模型相近 |
| DVC DataFirst / Data | 分片、总长度和重组的参考；不必在已有字节流上重复分片 |
| Priority classes | 带宽竞争时的调度参考；不是 Group，也不是绝对延迟保证 |
| Multitransport / Soft-Sync | 新路径准备、同步屏障、切换确认；不是现有连接的自动无损迁移承诺 |

RDP 的不同安全模式不能直接作为 DeviceNet 的安全设计依据。DeviceNet 必须保持真实对端身份绑定和授权失败关闭原则。

## 3. 远期逻辑协议分层

以下是候选职责划分，不是新增公共类或运行时分层的要求。

```mermaid
flowchart TB
    APP["Application protocols: sessions / files / tools / events"]
    API["DNRuntime / DNChannel"]
    CORE["Core: directory / trust / connection pool / protocol admission"]
    CP["Connection protocol: identity / capabilities / lifecycle"]
    CH["Channel protocol: open / data / flow control / termination"]
    B["Transport binding: TCP / WebRTC / Relay / custom"]
    N["Native network stack: Noise / Yamux / ICE / DTLS / SCTP"]
    APP --> API --> CORE
    CORE --> CP
    CORE --> CH
    CP --> B
    CH --> B
    B --> N
```

Discovery、信令和账户授权是控制面协作能力，不必位于业务数据的串行收发路径。Connection Protocol 和 Channel Protocol 应统一语义，但不强制 TCP 与 WebRTC 使用同一物理编码。

## 4. 链路与连接协议

### 4.1 分阶段握手与状态

候选连接过程：

1. 通过 Discovery 获取 Endpoint；按 Group 与 Transport 策略选择或复用连接。
2. 建立底层安全承载，例如 Noise 或 DTLS。WebRTC 信令和 ICE 属于此阶段。
3. 执行 DeviceNet 身份及连接绑定握手；必要时协商版本、能力和资源限制。
4. 接收端 Core 验证真实对端身份、group/usage 和 Trust，并返回接受或拒绝。
5. 拨号端 Core 完成本地授权，再将连接标记为可供业务使用。
6. 在有效连接上独立执行业务通道 OPEN 准入。

```mermaid
sequenceDiagram
    participant A as Dialer Core
    participant TA as Transport A
    participant TB as Transport B
    participant B as Acceptor Core
    A->>TA: Dial expected peer and binding
    TA->>TB: Establish secure carrier
    TB-->>TA: Secure carrier ready
    TA->>TB: HELLO
    TB-->>TA: HELLO_ACK
    TA->>TB: CONFIRM
    TB->>B: Accept authenticated connection
    B-->>TB: Trust and binding decision
    TB-->>TA: ACCEPTED or REJECTED
    TA-->>A: Authenticated carrier or failure
    Note over A: Evaluate local Trust before use
    A->>TA: Open application channel
    TA->>TB: OPEN
    TB->>B: Protocol admission
    B-->>TB: Accept or reject
    TB-->>TA: OPEN_OK or OPEN_REJECT
```

此时序是语义示意，不承诺新增的握手往返次数。接收端不得等待拨号端 Core 本地授权后才返回入站接受结果，以免死锁。若存在双端最终就绪确认的需求，应另外设计状态迁移、竞态与超时，不能在身份认证期间提前交付业务数据。

### 4.2 版本与能力协商

现有 `multiplex/dedicated` 是 Provider 能力声明，不代表双端已经协商。远期可以研究：

- 独立于 npm SDK 版本的 wire version；区分 Transport wire type、Provider name、DeviceNet 连接协议版本和业务 Protocol 版本。
- 支持的可选能力、必须满足的能力及选择结果。
- 双向接收限制（通道数、最大帧、待准入数、接收窗口等），不要将双方的方向性限制错误地合并成单个本地值。
- 强制安全能力不可降级；不兼容时返回结构化拒绝。
- 对需要签名的握手数据定义确定性编码、域分离、角色、双方身份和随机数、实际安全会话绑定、group/usage、版本和选择结果的完整 transcript。
- 不从 Discovery 声明或对端自报能力直接推导实际安全保证。

候选控制消息：

| 逻辑消息 | 语义 |
| --- | --- |
| HELLO / HELLO_ACK / CONFIRM | 身份、随机数、连接绑定和选定能力的认证 |
| ACCEPTED / REJECTED | 连接准入及失败原因 |
| PING / PONG | 可选连接级健康探测和 RTT 观测 |
| GOAWAY | 不再接受新业务通道，已存在通道按约定排空 |
| CONNECTION_CLOSE | 必要时表达连接级正常终止 |

这些名字仅为讨论用。已有 TCP 握手行协议与 WebRTC Control DataChannel 可继续采用各自实现；没有保活或排空业务需求时，不必为 TCP 额外常驻一个控制流。

### 4.3 状态恢复

WebRTC 的 disconnected 可能暂时恢复，与 failed/closed 应区分。远期可评估恢复宽限期、状态观测、ICE restart 和重拨。已有通道是否能继续使用取决于安全会话、SCTP 关联以及实际库行为。信令在线状态与业务连接存活状态相互独立。

健康探测不能把业务空闲等同于故障；不要重复实现底层已经具备的保活能力。网络或授权发生变化时，恢复必须重新满足身份和权限约束。

## 5. Channel 协议、状态与收发

### 5.1 统一逻辑语义

| 逻辑消息 | 含义 | 是否需要额外 wire 帧 |
| --- | --- | --- |
| OPEN / OPEN_OK / OPEN_REJECT | 业务协议请求及准入结果 | 已有机制优先复用 |
| DATA | 业务负载 | 原生字节流不需要再加 DATA 帧 |
| WINDOW_UPDATE | 接收信用/窗口更新 | 原生流控足够时不叠加 |
| FIN | 本方向正常写结束，另一方向仍可发送 | TCP/Yamux 复用半关闭；WebRTC 可使用显式 END/FIN |
| CLOSE / CLOSE_ACK | 有明确业务需求时协商完整关闭 | 不强制额外往返 |
| RESET | 异常终止并尽可能传递受限的错误原因 | 映射原生 reset 或设计必要的控制帧 |

正常结束与异常截断必须区分。两个方向的 FIN 已完成且数据按底层契约排空时，可以正常终止，不必为所有 Transport 强制 CLOSE/ACK。远端错误原因的交付是尽力而为；链路断开时不能保证收到 RESET。

```mermaid
stateDiagram-v2
    [*] --> Opening
    Opening --> Open: Admission accepted
    Opening --> Rejected: Admission rejected
    Opening --> Aborted: Timeout or cancel
    Open --> HalfClosedLocal: Local FIN
    Open --> HalfClosedRemote: Remote FIN
    HalfClosedLocal --> Closed: Remote FIN and drain
    HalfClosedRemote --> Closed: Local FIN and drain
    Open --> Closing: Graceful close request
    HalfClosedLocal --> Closing
    HalfClosedRemote --> Closing
    Closing --> Closed: Drained
    Open --> Aborted: Reset or loss
    HalfClosedLocal --> Aborted: Reset or loss
    HalfClosedRemote --> Aborted: Reset or loss
    Closing --> Aborted: Reset or timeout
    Rejected --> [*]
    Closed --> [*]
    Aborted --> [*]
```

候选内部状态要区分本端写结束、远端写结束、正在关闭、异常终止，以及 OPEN 的 pending/accepted/rejected。每个入站请求应有自己的取消域；连接终止传播到所有子通道，单条通道失败不应无故关闭共享连接。

### 5.2 OPEN、关联 ID 与元数据

可研究 OPEN 的可选参数：versioned protocol、requestId、receive limits、有界的不透明业务 metadata。只有实际业务需要准入前元数据时才增加；例如文件头目前完全可以留在应用协议。

注意：

- Native Stream/DataChannel 自身就可关联 OPEN 请求及响应，不一定需要额外全局 requestId。
- Core 的本地 Channel ID 不需要等于远端 ID 或原生 stream ID。跨链路关联另行定义。
- 自定义 Frame Mux 必须定义两端一致的通道标识、代际、分发和关闭规则。
- Protocol 注册、网络 Trust 与业务资源授权是不同检查。若需要在 OPEN_OK 前完成业务授权，必须明确增设准入钩子的契约；不能假定当前 handle 已提供此保证。
- 元数据的大小、编码、敏感信息和拒绝行为必须受限。

### 5.3 Transport Binding

| Binding | 建议 |
| --- | --- |
| TCP + Yamux | 复用独立 Stream 和原生流控；开通道时完成业务协议准入，之后直接字节读写 |
| WebRTC | 独立业务 DataChannel；在 Adapter 中处理消息边界、分片、背压、半关闭和必要控制帧 |
| Circuit Relay v2 | 保留端到端安全连接与 Yamux 通道；Relay 只是承载路径 |
| Direct | 独占承载适配成 DNChannelIO |
| 未来 Frame Mux | 仅在底层缺少合适原生子通道、且业务确有需求时设计；补齐有序可靠语义和资源隔离 |

不重新实现 TCP、Noise、Yamux、DTLS、SCTP；不在现有原生复用上无条件增加第二层通用复用。

## 6. 数据分片、流控与调度

### 6.1 三种确认

- Transport ACK：由底层协议处理可靠传输，不代表应用完成。
- Flow control credit：限制接收端还可承载多少数据，避免缓冲无限增长。
- Application ACK：业务真正完成接收、处理或持久化，由应用协议定义。

`DNChannel.write()` 完成不是远端业务完成确认。文件接收方计算 SHA-256 也不等于两端已比较校验值；要有明确的完成回执才能给发送方这一保证。

### 6.2 接收窗口候选

对于 WebRTC，当前本地发送缓冲和接收缓冲的上限并不必然体现远端业务读取能力。若实际压测出现慢速消费者、缓冲溢出或并发内存问题，可研究基于 credit 的流控：

1. OPEN/OPEN_OK 或专门协商帧声明双向初始接收信用。
2. 发送端只能在对端授予的额度内发送业务数据。
3. 接收端根据明确定义的实际消费点归还信用；必须避免 Adapter 与 Core 之间双重缓冲造成提前归还。
4. 使用累计消费/最大允许发送偏移或其他幂等更新方式，校验单调性、溢出、重放、窗口上限和在途数据。
5. 为控制帧预留有界资源，避免零窗口时无法发送更新或终止消息。
6. 超出信用属于协议违规，按通道终止并释放预算。

不要仅凭 `bufferedAmount` 判定远端业务已消费；也不需要为具备充分原生流控的 Yamux 再实现同一机制。具体 consumption hook、窗口值、批处理阈值、数据格式和死锁处理均需验证后确定。

### 6.3 资源预算与分片

在实际业务需要时评估 Runtime 总预算、Connection 聚合预算、Channel 独立预算，覆盖底层库、Adapter 和 Core 的真实所有权，避免重复记账或遗漏。

WebRTC DataChannel 的最大消息尺寸应结合双方协商及库实现确定，计算时包括帧头。底层消息与应用消息边界无关；字节流上不能假设 write/read 一一对应。控制消息可先保持有界 JSON，严格验证 Schema、UTF-8、长度、类型和状态；没有跨语言或性能需求时不急于引入新的二进制编码。

### 6.4 Priority / QoS

Group 是连接复用隔离，Route 是网络选择，Priority 是发送调度，Flow Control 是接收额度。四者独立。

若并发大文件显著影响交互延迟，可先用现有 Group/dedicated 隔离，通过压测判断是否需要 fair scheduling。未来可能支持 Control、Interactive、Bulk、Background 等类别，并采用加权公平队列等策略。只有实际调度机制和底层映射可以保证的能力才对外公布；不能以增加 priority 字段代替实现。不同连接也可能共享物理链路带宽，Group 不是带宽保证。

## 7. 多链路与通道迁移（更远期）

借鉴 RDP multitransport / Soft-Sync 的同步切换思想，而非复制协议。当前多个业务可以通过不同 Group 或 Transport 使用不同 Connection；这不等于同一逻辑 Channel 可以无损跨连接迁移。

```mermaid
flowchart LR
    A["Application channel"]
    O["Old authenticated path"]
    N["New authenticated path"]
    B["Remote channel"]
    A --> O --> B
    A -. "Prepare and confirm" .-> N
    N -. "Switch after barrier" .-> B
```

如果未来出现长连接无损恢复的强业务需求，需单独解决：

- 新路径认证及 Trust 复核。
- 双端稳定逻辑通道身份、绑定代际和切换屏障。
- 明确已发送、已接收、已消费与已持久化偏移的差异。
- 处理重复、乱序、在途数据、重放、故障回滚和幂等。
- 旧路径排空、新路径激活，以及异常情况下是否允许恢复。
- 安全与资源限制不得因为迁移而失效。

现阶段允许连接失效后由应用按业务语义重新打开 Channel。对于允许丢包或无序的音视频/实时事件，未来应单独评估 Datagram/Realtime 契约，而不是削弱现有 DNChannel 的可靠字节流保证。

## 8. 应用协议独立演进

远程会话、插件消息、工具调用、文件、桌面控制都属于应用层。不要将业务字段或业务专属重试机制放入 Core。

例如有文件完整性和断点续传需求时，可以定义 FILE_BEGIN / FILE_ACCEPT / FILE_CHUNK / FILE_ACK / FILE_FINISH / FILE_COMPLETE / FILE_ABORT 等逻辑消息，使用文件 ID、累计偏移、校验和、临时文件提交及业务确认。实现应由应用决定；简单流式传输不必立即引入完整文件协议。

消息类业务优先复用 createMessageChannel 与 Codec；应用自己定义请求 ID、事件、幂等和业务授权。远程会话优先验证真实调用、消息返回、取消、断开后重连等场景。

## 9. 静态评审线索（不是已复现缺陷或当前排期）

2026-12-15 评审时关注以下源码。将来重新开启方案时先审查最新版本并编写可复现测试，避免依据旧源码结论直接重构。

| 源码线索 | 值得验证的问题 |
| --- | --- |
| [WebRTC transport](https://github.com/gao-xiangyang/devicenet/blob/cceb19d7cfb58b1d9042c5a11ce555512da43491/src/builtins/transport/webrtc/transport.ts) | 控制帧严格状态与字段校验；重复 OPEN/握手；每通道取消域；Duplex 销毁与 DataChannel 资源清理；异常终止原因；暂时 disconnected；协商消息上限及慢消费者 |
| [TCP / libp2p transport](https://github.com/gao-xiangyang/devicenet/blob/cceb19d7cfb58b1d9042c5a11ce555512da43491/src/builtins/transport/libp2p/tcp.ts) | 握手及准入帧边界；错误帧发送后关闭时序；原生流控、半关闭和 reset 映射 |
| [Connection manager](https://github.com/gao-xiangyang/devicenet/blob/cceb19d7cfb58b1d9042c5a11ce555512da43491/src/internal/connection.ts) | 健康连接选择、并发拨号合并、最后一个通道槽位竞争、迟到结果、deadline 与取消传播 |
| [Managed connection](https://github.com/gao-xiangyang/devicenet/blob/cceb19d7cfb58b1d9042c5a11ce555512da43491/src/internal/managed-connection.ts) | 取消监听清理、连接关闭与子通道资源释放 |
| [WebRTC multiplex test](https://github.com/gao-xiangyang/devicenet/blob/cceb19d7cfb58b1d9042c5a11ce555512da43491/tests/webrtc-multiplex.test.mjs) | 并发收发、长期打开的 handler、慢消费者、拒绝与异常注入、不同方向独立验证 |

上表仅保存审查入口和假设。若真实业务或安全测试复现身份绕过、数据错误、资源泄漏或连接故障，应按普通缺陷及时修复；本文件的延期状态不意味着推迟安全和正确性修复。

## 10. 何时重新启动本方案

当前优先级不是升级 wire protocol，而是：

- 把 DeviceNet 接入真实客户端，打通现有账号/设备目录、授权和自动信令。
- 用现有 TCP、WebRTC 和 Relay 能力实现真实业务，例如远程会话、消息和文件。
- 验证跨机器、跨网络、STUN/TURN 或 Relay 部署中的实际可达性与故障处理。
- 依据实际连接失败、业务错误、内存、吞吐和交互延迟定位最小需要改动的层。

远期评估触发条件：

| 可复现业务现象 | 优先评估的方向 |
| --- | --- |
| 多版本或第三方 Provider 互操作失败 | Wire specification、版本/能力协商、一致性测试 |
| 通道关闭、拒绝或取消导致其他通道异常 | 状态机、独立取消、资源所有权和终止语义 |
| 慢接收端或多通道造成内存异常 | 接收信用、聚合预算、背压和分片 |
| 大文件明显影响交互延迟 | 现有 Group 隔离、实际性能测量、再评估公平调度 |
| 暂时网络变化造成大量不必要的断线 | liveness / recovery、ICE 宽限期与 restart |
| 应用重连无法满足明确的连续性要求 | 业务级恢复、幂等、必要时再研究通道迁移 |
| 实时业务确实需要无序或部分可靠交付 | 独立实时/数据报契约 |

若未来获批准启动升级，先冻结需求与基准测试，再决定最小兼容改造和版本边界；涉及 wire 变更时明确旧节点互操作、升级路径、安全审查及回归验收。没有批准之前，不创建对应的新实现、PR、任务或发布计划。

## 11. 未来协议规范与测试结构（候选）

在出现实际互操作需求后，可另建正式 `docs/protocol/`，而不是现在将本文转成规范：

- Overview：术语、边界、版本。
- Connection handshake / capability negotiation：状态、发送条件、字段、签名与错误。
- Channel lifecycle / data transfer / flow control：语义、限额与异常。
- Transport bindings：TCP、WebRTC、Relay、自定义承载的映射。
- Wire format / error codes / security：编码、兼容性和安全不变量。

正式规范应配合跨 Transport 契约测试、状态机负向用例、握手身份/降级/重放测试、分片与慢消费者测试、双向半关闭、并发槽位、连接故障及不同版本互操作测试。实际网络验收与本地自动化测试必须区分。

## 12. 参考资料

- [Apache Guacamole — Guacamole protocol](https://guacamole.apache.org/doc/gug/guacamole-protocol.html)：指令格式、连接握手、流和同步机制。
- [Apache Guacamole — Protocol reference](https://guacamole.apache.org/doc/gug/protocol-reference)：流创建、blob、ack、end 等指令。
- [Microsoft MS-RDPBCGR](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/)：RDP 基础连接序列、能力交换及静态虚拟通道。
- [Microsoft MS-RDPEDYC](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpedyc/)：动态虚拟通道、能力、分片与优先级。
- [Microsoft MS-RDPEMT](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpemt/)：RDP 多传输扩展与路径切换相关机制。
- [MDN — ICE connection state](https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/iceConnectionState)：WebRTC ICE 状态语义。
- [RFC 8831](https://www.rfc-editor.org/rfc/rfc8831)：WebRTC DataChannel 的 SCTP 承载与可靠性。
- [RFC 8832](https://www.rfc-editor.org/rfc/rfc8832)：DataChannel 带内建立协议。

**结论：保留演进空间，不预先建设复杂能力。DeviceNet 当前交付以业务可用为准，远期架构变化以真实需求和测量结果驱动。**

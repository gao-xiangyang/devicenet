# 架构设计

DeviceNet 统一的是应用使用设备网络的方式，而不是所有网络技术的内部实现。应用只依赖设备身份、业务协议和 Channel；宿主选择发现、授权和传输能力。

## 1. 分层架构

![DeviceNet application, Core, provider contracts and transport implementations](images/architecture.svg)

| 层次 | 核心职责 | 主要接口或组件 |
| --- | --- | --- |
| Application | 定义会话、文件、Agent、工具等业务协议 | `handle`、`openChannel`、`DNChannel` |
| Public API | 为宿主和业务模块提供稳定入口 | `DNRuntime`、`DNDeviceNetwork` |
| Core | 管理身份、目录、授权、连接和通道生命周期 | Identity、Directory、Trust Manager、Connection Manager、Protocol Registry |
| Provider | 将具体机制适配到统一契约 | Discovery、Trust、Transport |
| Network / Infrastructure | 提供实际网络承载和外部服务 | TCP、Noise、Yamux、WebRTC、Relay、STUN/TURN、企业平台 |

每台设备运行自己的 Runtime。Core 不依赖 DSH、Cordis、Electron 或特定应用框架。Core 的公开入口也不急切导入内置网络库；宿主可以按需装配内置和自定义 Provider。

## 2. 三类 Provider

### Discovery：交换设备描述

Discovery 负责交换公开设备描述、更新设备来源和移除过期记录。它不负责拨号，不产生真实 Transport Endpoint，也不授予通信权限。

Transport 启动后通过 `publishEndpoints` 发布实际连接信息。Discovery 通过 Context 读取当前 Endpoint，并订阅本机 Endpoint 变化；远端设备通过 `announce` / `remove` 更新目录。

### Trust：授权已认证的身份

Trust 只评估 Transport 已经认证的实际对端身份。它不负责密码学认证，也不能因为设备出现在目录里就自动放行。

当前决策包括 `allow`、`deny`、`unknown` 和 `not-applicable`。Core 聚合适用策略：明确拒绝或无法确定时拒绝；至少需要一个有效 allow；全部 not-applicable 不会自动放行。平台退出、授权过期和撤销应触发已有连接复核。

### Transport：建立安全连接

Transport 负责监听、拨号、连接级身份认证、连接绑定和底层数据承载。它通过统一的 `DNTransportConnection` 契约暴露连接，并通过 `openChannel` / `onChannel` 承载独立业务通道。

当前内置 TCP 与 Relay 复用 libp2p TCP、Noise 和 Yamux；WebRTC 使用 werift 的 ICE、DTLS 和 DataChannel。外部 Provider 不需要变成 libp2p Transport，只需满足 DeviceNet 的安全和 I/O 契约。

## 3. 设备身份与 Endpoint

DeviceId 是 Ed25519 原始公开密钥的 SHA-256 摘要，以 64 位小写十六进制表示。设备名称、账户 ID、平台记录、IP 地址和 DeviceId 是不同概念。

一个设备可以有多个 Endpoint，也可以被多个 Discovery 来源同时发现：

```text
DeviceId
  ├── TCP endpoint
  ├── Circuit Relay endpoint
  ├── WebRTC signaling endpoint
  └── Sources: manual · mDNS · enterprise directory
```

Endpoint 的 `transport` 是双方约定的 wire type，不是本机 Provider 的注册名称。Provider name 用于宿主路由；Transport type 用于匹配远端描述。两者分离后，同一种网络技术可以按不同配置注册多个实例。

## 4. 发现、认证、授权和业务准入

```mermaid
flowchart TD
    A[Discover device description] --> B[Select a compatible endpoint]
    B --> C[Establish secure transport]
    C --> D[Authenticate actual peer identity]
    D --> E[Evaluate local Trust policy]
    E -->|Allowed| F[Confirm connection binding]
    E -->|Denied / Unknown| X[Reject and close]
    F --> G[Request application protocol]
    G --> H[Remote protocol admission]
    H -->|Accepted| I[Deliver DNChannel]
    H -->|Rejected| X
    I --> J[Application reads and writes bytes]
```

必须区分四个阶段：

1. **Discovery** 获得候选设备和 Endpoint。
2. **Transport authentication** 验证真实安全会话的对端身份，并将其绑定到 DeviceId。
3. **Trust authorization** 双端分别评估本地授权规则。
4. **Protocol admission** 接收端确认是否注册并接受请求的业务协议。

扫码、账户登录、mDNS 或拿到一条设备记录都不能替代真实身份绑定和授权。网络 Trust 也不等同于业务权限；应用仍需判断远端能否读取某个文件或执行某个工具。

## 5. Connection、Channel 与 Binding

- **Connection**：两个设备之间经身份认证、由 Core 管理的逻辑连接资源。
- **Channel**：面向业务的独立双向通信对象。
- **Protocol**：两端约定的应用语义标识。
- **Group**：连接复用与隔离的边界。
- **Binding / Adapter**：将具体底层承载转换为统一 Channel I/O 的内部实现。

一个 Channel 可以采用三种常见绑定方式：

1. 直接绑定独占 Connection 的数据承载。
2. 绑定一个底层 Stream 或 DataChannel。
3. 通过带 Channel ID 的数据帧，在共享承载上分流。

Channel 不等同于 Stream、Socket、DataChannel 或 Packet。当前公共契约要求可靠、有序、全双工、有界缓冲，并支持半关闭。底层不具备这些语义时，Adapter 必须补齐后才能作为 DNChannelIO 使用。

## 6. 连接策略与路由

| 配置 | 解决的问题 |
| --- | --- |
| `multiplex` | 一个 Connection 能否承载多个独立 Channel |
| `dedicated` | 是否能为一个 Channel 新建独占 Connection |
| `auto/shared/dedicated` | Core 如何复用或新建 Connection |
| `group` | 哪些 Channel 可以共享同一连接池边界 |
| `transports` | 该 Group 允许使用哪些本地 Provider |
| `transportOrder` | 新建连接时的候选优先级 |

`multiplex` 和 `dedicated` 是正交能力。一个 Transport 可以同时支持共享复用与独占连接。Group 不是用户权限、带宽保证或 QoS；priority/QoS 是独立的调度问题，当前公共 API 不承诺通道优先级。

## 7. 连接与通道建立时序

```mermaid
sequenceDiagram
    participant AppA as Application A
    participant CoreA as DeviceNet Core A
    participant TA as Transport A
    participant TB as Transport B
    participant CoreB as DeviceNet Core B
    participant AppB as Application B

    AppB->>CoreB: handle(protocol, handler)
    AppA->>CoreA: openChannel(peer, protocol)
    CoreA->>CoreA: Reuse connection or select endpoint
    CoreA->>TA: dial(endpoint, expectedPeer, binding)
    TA->>TB: Secure transport handshake
    TB-->>TA: Authenticated peer and binding
    TB->>CoreB: accept(authenticated connection)
    CoreB->>CoreB: Evaluate local Trust and binding
    CoreB-->>TB: Accept or reject connection
    TB-->>TA: Connection admission result
    TA-->>CoreA: Authenticated connection
    CoreA->>TA: openChannel(protocol)
    TA->>TB: Open business channel
    TB->>CoreB: onChannel(protocol)
    CoreB-->>TB: Protocol admission
    TB-->>TA: Channel accepted
    TA-->>CoreA: DNChannelIO
    CoreA-->>AppA: DNChannel
    TB->>AppB: Invoke handler
    AppA<<->>AppB: Bidirectional bytes
```

图中省略了各 Transport 的具体握手和信令细节。入站连接准入不应等待拨号端 Core 完成本地授权，以免双端死锁；任何一端拒绝时都必须释放承载，未授权业务数据不能交付应用。

## 8. 设计原则

- 先复用成熟网络实现，不在 Core 中重新实现 TCP、ICE、DTLS 或 Relay。
- 发现、信任和传输独立组合，已有平台可以只接入所需扩展点。
- 设备身份与 Endpoint 分离，网络地址变化不改变设备身份。
- Connection 认证真实身份；每条 Channel 仍执行业务协议准入。
- 连接复用、Group、路由和调度分别建模，不混成一个概念。
- 不同 Transport 通过内部 Binding/Adapter 提供同一 Channel 契约，业务层不感知底层机制。

继续阅读：[组网方案](networking.md) · [Channel 模型](channel-model.md) · [扩展开发](../guide/extending/index.md)

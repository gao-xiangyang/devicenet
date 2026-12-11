# 架构概览

核心理念：统一应用使用网络的方式，而不是统一各个网络技术的内部实现。

```mermaid
flowchart TB
    A[应用业务] --> B[DeviceNetwork API]
    B --> C[Core 连接与通道管理]
    D[Discovery] --> C
    T[Trust] --> C
    C --> P[Transport]
    P --> P1[libp2p TCP / Relay]
    P --> P2[WebRTC]
    P --> P3[第三方网络]
    P -->|发布本机 Endpoint| D
```

Discovery 交换公开设备描述；Trust 对已经认证的设备给出授权决策；Transport 自行处理实际建连、安全承载、网络技术和资源释放。Core 聚合设备信息、管理 Provider、连接、通道与授权。

Connection 是已建立的安全通信承载；Channel 是承载应用协议的双向字节流。支持 multiplex 的 Transport 可以让多个 Channel 共享 Connection。不同 Group 不共享同一安全连接；dedicated 表示独占连接。WebRTC 当前实现为单通道 dedicated。

```mermaid
flowchart LR
    M[消息业务] --> A[Channel 1]
    F[文件业务] --> B[Channel 2]
    A --> C[共享 Connection]
    B --> C
    C <--> R[远端设备]
```

动态信令用于交换建连信息，例如 WebRTC 的 Offer/Answer；它不属于第四类 Provider。交换媒介由宿主注入，具体 Transport 负责协议。上层应用不需要使用同一个信令适配器或网络实现。

DeviceNet 不提供账户、生产 Relay/TURN 服务端、RPC 框架或完整应用。应用可以在 SDK 之上实现这些业务，或者集成成熟的外部基础设施。

内部类、调用顺序与维护者约束见 [内部架构](../contributing/architecture.md)。普通使用者可以直接进入 [快速开始](../guide/getting-started.md)。

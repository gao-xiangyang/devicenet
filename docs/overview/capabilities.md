# 内置能力与项目状态

DeviceNet 旨在让多数应用从常用网络能力开始，缺少某个能力时再通过 Provider 扩展。这里区分已经存在的源码、接入方向与尚待完成的验收。

## 内置能力

### Discovery：把设备描述交换起来

| 实现 | 适用情况 | 说明 |
| --- | --- | --- |
| DNManualDiscoveryProvider | 已知设备、人工配对、隔离环境 | 导入公开描述并持久保存 |
| DNMdnsDiscoveryProvider | 支持组播的局域网 | 自动交换已发布的设备连接信息 |
| QR 编码工具 | 手工描述交换 | 编码、解码和验证，不是独立 Discovery 或信任机制 |

同一设备允许有多个发现来源；地址变化不必改变设备身份。mDNS 的实际多机和组播行为仍需完整验收。

### Trust：决定是否允许通信

DNLocalTrustProvider 保存明确授权的设备身份和公钥。宿主通过可信渠道核对身份后建立信任。Core 在安全连接准入时评估适用的 Trust，并提供授权变更通知机制。

平台信任和企业授权可以接入，但不是当前的内置 Provider。短期授权到期、撤销与并发交互仍需要正式回归。

### Transport：连接方式按需选择

| 内置 Provider | 典型使用 | 支持共享 | 外部依赖及验证边界 |
| --- | --- | --- | --- |
| TCP | 同机、局域网或有可达公网地址 | 支持 | 可达地址；多机与安全回归 |
| Circuit Relay v2 | 经指定中继连通设备 | 支持 | 外部 Relay、有效预约；续期与恢复 |
| WebRTC | 协商跨网络数据路径 | 当前不支持 | 当前一个 PeerConnection 仅承载一条业务通道；目标为同一 PeerConnection 上建立多个 DataChannel。手工或自定义信令、按需 STUN/TURN；真实 NAT 与多通道验证仍待完成 |

WebRTC 可配置 ICE 服务，并可能通过直接或 TURN 路径连接；不能以网络技术名称替代实际路径观测。当前实现的 `multiplex:false, dedicated:true` 是 Provider 能力现状，不是 WebRTC 协议限制。后续应复用一个 PeerConnection 的 SCTP 关联，为多个业务 Channel 分别创建 DataChannel；该改造尚未实现和验收。Relay 服务端不由 SDK 提供。

### Core：共性的通信资源管理

持久设备身份、多来源设备目录、授权聚合、连接选择和复用、共享与独占连接、Group、业务协议注册，以及统一的原始双向字节 Channel。Channel 可以由独占连接、底层 Stream/DataChannel 或应用层帧复用承载；这些是内部绑定方式，不是不同的业务 Channel 类型。可选消息封装，以及设备、连接、通道的状态与事件也由 Core 提供。

Core 的公共入口独立于具体网络库，内置实现由宿主装配。实际安装包的按需依赖与 npm 发布仍需完成。

## 开放扩展

| 你已有的能力 | 接入方式 | 可以继续复用 |
| --- | --- | --- |
| 账户后台或设备目录 | 自定义 Discovery | DNLocalTrust、TCP、WebRTC、Relay |
| 企业授权服务 | 自定义 Trust | 现有 Discovery 与 Transport |
| 成熟安全网络 | 自定义 Transport | 设备目录、Trust、路由与业务接口 |
| 定向消息服务 | DNSignalingExchange | 使用该信令的具体 Transport |
| 自有存储或密钥管理 | 对应存储契约 | Core 与内置 Provider |

扩展方向不表示项目已经附带所有第三方适配器。外部实现必须满足相应接口和安全约束。

## 当前成熟度

0.1.0-alpha.1 为源码开发预览。公开仓库目前提供独立 TypeScript/Node.js Core、内置 Provider、文档及 npm 打包/验证配置；npm 包尚未正式发布。完整测试集和真实验证过的 Examples 将分阶段进入公开仓库。网站通过构建不等于网络库已完成生产验收。

重点验证范围包括真实多机、公网 NAT、Relay 预约、授权撤销、并发资源竞争、跨环境兼容与外部 Transport 安全边界；还需完成 WebRTC 单 PeerConnection 多 DataChannel、不同 Channel Binding 的契约一致性及跨通道隔离验证。详见[测试与验收](../contributing/testing.md)。

### 后续建设方向

优先完善统一 Channel Binding 适配、WebRTC 原生多 DataChannel、真实网络测试和 Web Explorer，随后补齐已验收的独立示例与 npm 工程。按实际应用需求扩展平台 Discovery、Trust 和信令，或接入更多成熟传输技术。保留统一业务接口及三类扩展边界，不在 Core 中提前建设上层业务框架。

[为什么选择 DeviceNet](introduction.md) · [组网方案](networking.md) · [架构设计](architecture.md)

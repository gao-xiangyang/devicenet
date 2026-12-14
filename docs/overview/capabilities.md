# 内置能力与部署要求

DeviceNet 的设计目标是让应用从常用能力开始，再按实际环境增加扩展。本文列出当前内置组件、它们的职责和运行前提。

## Discovery：发现设备

| Provider / 工具 | 用途 | 运行前提 |
| --- | --- | --- |
| DNManualDiscoveryProvider | 导入和持久保存已知设备描述 | 宿主提供 DNManualDeviceStore |
| DNMdnsDiscoveryProvider | 在支持组播的局域网交换设备公告 | 局域网允许 mDNS 组播；需发布可达 Endpoint |
| encodeDeviceQr / decodeDeviceQr | 编码和导入版本化设备描述 | 仅用于描述交换，不代表已授权 |

设备身份与 Endpoint 分开。设备更换 IP 或启用其他 Transport 时，DeviceId 不因此改变。一个设备可以同时通过多个 Discovery 来源被发现。

## Trust：授权设备

| Provider | 用途 | 运行前提 |
| --- | --- | --- |
| DNLocalTrustProvider | 在本机持久化设备公钥信任记录 | 宿主初始化 DNTrustStore，并在注册前调用 `init()` |

Local Trust 绑定 DeviceId 与公开密钥。导入描述、mDNS 发现、账号登录或网络可达都不能自动替代明确授权。对端也需要授权本机；通信权限由双端策略共同决定。

企业账户和组织策略可以通过 DNTrustProvider 接入。策略必须根据已认证的真实对端身份作出判断，而不是根据设备名称或发现来源放行。

## Transport：建立连接

| Provider | 底层实现 | 连接能力 | 部署要求 |
| --- | --- | --- | --- |
| DNTcpTransportProvider | libp2p TCP、Noise、Yamux | shared、dedicated | 双端 TCP Endpoint 可达；配置监听、公告地址及 allowDial |
| DNWebRTCTransportProvider | werift、ICE、DTLS、DataChannel | shared、dedicated | 两端有可用的信令交换方式；按网络环境配置 STUN/TURN |
| DNRelayTransportProvider | libp2p Circuit Relay v2 | shared、dedicated | 配置允许使用的 Relay multiaddr；中继服务和设备预约可用 |

### TCP

适合同机联调、局域网和具有可达地址的网络。监听地址是本地绑定地址，advertiseHosts 是发布给远端的地址，两者不能混为一谈。绑定 `0.0.0.0` 时，必须发布远端实际可访问的网卡地址，不能把 wildcard 地址当作远端拨号地址。

### WebRTC

一个 PeerConnection 使用连接级 Control DataChannel 完成身份绑定；每个业务 Channel 使用独立 Business DataChannel。共享连接上的后续业务 Channel 不重新执行初始 Offer/Answer、ICE 和 DTLS。是否能建立直接路径取决于双方网络、ICE 候选和防火墙；必要时可使用 TURN。

内置 DNManualSignalingExchange 支持手工交换签名信令。若需要自动化，可接入应用已有的定向消息或信令服务。

### Circuit Relay v2

SDK 提供 Relay 客户端 Transport。部署者需要提供可达的 Relay 服务，设备需要获得有效的 Relay 预约。Relay 只提供网络中继承载，不负责设备账户、应用授权或文件存储。

## Core：共性的设备与连接管理

Core 负责：

- 持久设备身份及公钥绑定。
- 多来源设备目录与 Endpoint 生命周期。
- Trust Provider 结果聚合。
- Transport 候选选择、连接复用和连接资源管理。
- Group、shared/dedicated 策略。
- Protocol 注册、Channel 准入及读写生命周期。
- 网络事件、连接和通道诊断快照。

Core 的公开入口与具体网络库解耦。内置 Provider 在 `devicenet/builtins` 子入口提供；QR、信令和其他工具在 `devicenet/utilities` 子入口提供（npm 包发布后按对应版本使用）。

## 扩展点速查

| 已有能力 | 扩展接口 | 仍可复用 |
| --- | --- | --- |
| 企业设备目录、HTTP API、MQTT | DNDiscoveryProvider | 内置 Trust 与 Transport |
| 企业账户或组织授权 | DNTrustProvider | 内置 Discovery 与 Transport |
| 安全隧道、专有网络 | DNTransportProvider | Core、目录、授权及业务 API |
| 定向信令服务 | DNSignalingExchange | 使用该交换器的 Transport |
| 自定义密钥或本地存储 | DNIdentityStore、DNTrustStore、DNManualDeviceStore | Core 和 Provider |

## 版本与项目定位

当前版本为 **0.1.0-alpha.1**，适合基于源码进行集成和反馈。DeviceNet 是应用层网络 SDK，不包含账户后台、生产 Relay 服务端、VPN 或上层业务系统。

下一步请阅读[架构设计](architecture.md)、[组网方案](networking.md)或[使用指南](../guide/getting-started.md)。

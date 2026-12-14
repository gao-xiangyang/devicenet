# 组网方案：从两台设备到企业平台

DeviceNet 不强制某一种拓扑。部署方决定设备如何发现、谁可以通信、连接如何建立；业务协议始终使用同一套 Channel API。

## 1. 已知设备：无中心平台

两台设备已知对方的公开描述，并且拥有可达 TCP 地址时，可以直接交换设备信息、核对指纹并建立本地信任。

```mermaid
flowchart LR
    A[Device A] <-->|Exchange device description| B[Device B]
    A <-->|Authenticated TCP connection| B
```

- Discovery：Manual / QR 描述工具。
- Trust：DNLocalTrust。
- Transport：TCP。
- 前提：Endpoint 对另一台设备真实可达；双方都明确授权对方。

QR 只是设备描述的编码格式，不会自动建立连接或信任。

## 2. 局域网：mDNS 自动发现

启用 mDNS 后，设备可以在支持组播的局域网交换设备公告。发现到的设备仍需信任；业务数据通过已配置的 Transport 直接通信。

```mermaid
flowchart TB
    subgraph LAN[Local network]
      A[Device A<br/>mDNS + TCP]
      B[Device B<br/>mDNS + TCP]
      C[Device C<br/>mDNS + TCP]
      A <-->|mDNS announcements| B
      B <-->|mDNS announcements| C
      A <-->|Direct Channels| C
    end
```

mDNS 只适用于能互相接收组播的网络，不是公网设备目录，也不是授权机制。

## 3. 自有账户平台：中心化控制面，按需直连数据面

如果产品已有账号登录和设备列表 API，不需要为了 DeviceNet 再建设一套账户系统。宿主可以实现 Discovery，将平台允许当前账户访问的设备描述同步到 Core；另一个 Trust Provider 对接真实授权规则。

![Existing platform coordinates devices while application data can flow directly or through an optional relay](images/topology.svg)

**控制面**可以管理账户、设备目录、授权和定向信令；**数据面**是设备之间的实际业务 Channel。平台负责设备管理，并不意味着每个文件或 Agent 输出都必须经过平台转发。

平台 Discovery 和 Trust 需要应用方实现。仅仅有一个设备列表 API 还不足以完成 WebRTC 动态协商；自动化 WebRTC 需要额外的设备定向信令交换能力。

## 4. 跨网络：WebRTC 或 Circuit Relay v2

### WebRTC

WebRTC 通过 Offer/Answer、ICE、DTLS 和 DataChannel 建立安全数据路径。DeviceNet 的 WebRTC Provider 使用连接级 Control DataChannel 绑定设备身份，并为每个业务 Channel 创建独立 DataChannel。

- 双方需要兼容的信令交换方式；可先使用内置 ManualSignalingExchange。
- STUN 帮助发现公网候选地址；网络条件不允许直连时可能需要 TURN。
- 一个 PeerConnection 可承载多个独立业务 Channel；关闭一个业务通道不应关闭其他通道。
- 实际路径由 ICE 选择，不能只凭“使用 WebRTC”推断直连成功。

### Circuit Relay v2

部署者配置可达的 Relay 服务地址，并确保被叫设备有有效预约。SDK 提供客户端 Provider，不包含生产 Relay 服务端。Relay 提供网络承载，不负责设备账户、业务授权或文件存储。

## 5. 如何选择？

| 部署场景 | Discovery | Trust | Transport | 外部依赖 |
| --- | --- | --- | --- | --- |
| 已知设备、同机联调 | Manual | DNLocalTrust | TCP | 无 |
| 局域网设备 | mDNS / Manual | DNLocalTrust | TCP | 允许组播 |
| 已有账户和设备平台 | 自定义平台目录 | 自定义平台策略 | TCP / WebRTC / Relay | 现有平台 API |
| 跨 NAT 设备 | Manual / 自定义目录 | DNLocalTrust / 自定义策略 | WebRTC | 信令；按需 STUN/TURN |
| 指定中继环境 | Manual / 自定义目录 | DNLocalTrust / 自定义策略 | Circuit Relay v2 | 可用 Relay 服务与预约 |
| 企业专用网络 | 自定义资产目录 | 企业 Trust | 内置或自定义 Transport | 企业网络设施 |

选择原则：**先复用内置能力，缺少哪一类再扩展哪一类。** 不同部署方案不需要维护不同的业务协议或不同的 Core。

## 继续阅读

[架构设计](architecture.md) · [能力与部署要求](capabilities.md) · [Transport 配置](../guide/advanced/transports.md)

# 认识 DeviceNet

**内置常用网络能力，开放每一个关键扩展点，让应用只面对一套设备通信接口。**

DeviceNet 是独立的 Node.js / TypeScript 设备组网与多通道通信 SDK。它面向需要在多台电脑、服务器或 Node.js 服务节点之间访问数据和能力的应用，而不是面向普通用户的现成远控软件。

## 从一个真实的开发需求开始

假设你在开发一个桌面办公工具。用户已经在办公室电脑上开启了 Agent 会话，回家后希望在另一台电脑上继续查看会话、发送指令或获取文件。实际的 Agent、文件和工作环境仍然位于办公室电脑。

如果只做会话同步，你可能会用 WebSocket；如果再加文件传输，就要考虑大文件、并发和流量；如果两台设备都在路由器后面，还要解决公网可达性、中继或打洞；如果产品已经有账号和设备后台，又需要处理可信设备、授权撤销和账号切换。

这些本来不是会话、文件或 Agent 业务自己的问题，却容易在每个模块重复实现。

DeviceNet 将这些共性能力抽离出来。用户的应用运行在每台设备上，各自装配 DeviceNet。应用负责会话、文件或工具的业务协议，DeviceNet 负责把业务协议送到正确的、获准通信的设备。

![Two DeviceNet peers may use an existing platform for discovery and authorization, with direct or relayed data paths](images/topology.svg)

图中的平台和中继都是按部署需要选择的设施，不是必经的中央 DeviceNet 服务。直接连接可用时，业务数据不需要经过账户平台。跨 NAT 或受限网络仍可能需要中继。

## 与其重新组网，不如组合现成能力

任何设备互联方案都绕不开三个问题：

| 问题 | DeviceNet 的能力 | 现有内置实现 |
| --- | --- | --- |
| 怎样找到另一台设备，并知道可用地址？ | Discovery（设备发现） | 手工描述、mDNS |
| 怎样决定这台设备能不能和本机通信？ | Trust（设备授权） | DNLocalTrust |
| 怎样实际建立可靠的数据连接？ | Transport（传输） | TCP、WebRTC、Circuit Relay v2 |

DeviceNet 的设计不是将它们绑定成一套固定方案。它们是三类平等、独立的 Provider，既可以使用内置实现，也可以分别替换或增加外部实现。

![Built-in providers and custom providers use the same extension contracts](images/providers.svg)

因此，如果你只是做局域网工具，可以先采用内置能力，不建设账户或公共目录服务器。如果你已经有自己的设备管理后台，只需要实现适配该后台的 Discovery 和 Trust，就可以继续复用现有 TCP、WebRTC 或 Relay。若组织已经部署了特殊的安全通信网络，也可以增加一个 Transport Provider，而保留原有发现、授权和业务层。

外部 Provider 必须满足实际契约；对于传输，特别需要正确实现安全会话身份绑定、连接生命周期和可靠字节流。开放扩展不等于任意 Socket 包装都安全可用。

**内置能力是项目降低接入成本的方式，标准扩展契约是项目长期保持开放的方式。**

## 业务只关心目标设备和协议

很多应用的功能可以抽象成：访问远端设备的某项服务，并持续发送、接收数据。

例如家庭电脑向办公室电脑请求会话数据，目标是办公室电脑的 DeviceId，协议可以由应用约定为 /app/session/1：

```ts
const channel = await network.openChannel(deviceId, '/app/session/1')
```

另一端通过 handle 注册对应协议。设备发现、实际传输和连接复用由宿主配置及 Core 管理。上层可选择发送消息、文件或持续字节流，不必理解具体网络技术内部的信令、握手或复用实现。

此处只是公共接口的调用说明，前提是宿主已完成设备装配及双方授权，并不是完整可运行示例。

![Independent application channels sharing a connection or using separate connections](images/channels.svg)

同一设备的会话、文件、事件等业务可以使用各自独立的 Channel。Channel 是业务层统一的逻辑通信对象，不等同于底层 Stream、Socket 或 WebRTC DataChannel。它可以直接绑定独占连接、绑定一个底层 Stream/DataChannel，也可以由带 Channel ID 的数据帧在共享连接上实现。支持多路复用的 Transport 可以共享连接，也可以按业务策略使用独占连接或不同连接分组。通道不是固定的消息格式，更不是只能用于聊天。详见[Channel 模型](channel-model.md)。

## 可以在 DeviceNet 上建设什么？

这些是应用方向，不是 SDK 已内置的成品。

| 应用 | DeviceNet 能帮助解决 | 应用仍需自己实现 |
| --- | --- | --- |
| 多设备办公 | 设备寻址、连接和多个业务通道 | 会话列表、历史和实时同步 |
| Agent 协作 | 在获准节点之间发送请求、流式输出 | 工具协议、任务调度与业务权限 |
| 远程开发 | 终端、文件及控制数据的可靠承载 | IDE、终端与工作区操作 |
| 文件与设备协作 | 双向二进制流、并发通道 | 文件协议、完整性确认与续传 |
| 企业设备应用 | 组合企业目录、授权及网络设施 | 账户、组织、业务合规与治理 |

共同点在于：**应用负责提供能力，DeviceNet 负责让这些能力能够跨设备访问。**

## 与已有技术的关系

DeviceNet 不试图发明另一套可靠传输、加密协议或 NAT 穿透算法。TCP、libp2p、WebRTC 和现有企业网络设施都是可以复用的技术。

直接使用这些技术时，开发者要自行设计设备目录、认证授权、连接策略和业务接入约定。DeviceNet 关注的是这些不同网络能力的统一应用模型，以及如何替换它们而不重写业务层。

若你只需要单一 TCP Socket，没有设备管理或多业务需求，直接使用 Socket 可能更简单。若应用需要虚拟网卡、IP 路由或任意应用透明访问，则应考虑 VPN 或系统级组网工具。DeviceNet 是应用层 SDK，不是 VPN，也不会自动暴露本机所有服务。

## 接下来

- [组网方案](networking.md)：从无中心局域网到自有平台和中继。
- [架构设计](architecture.md)：三类 Provider 如何配合，连接与 Channel 如何工作。
- [能力与状态](capabilities.md)：内置能力、扩展方向和当前验证边界。
- [快速开始](../guide/getting-started.md)：面向应用开发者的基本使用路径。

当前 0.1.0-alpha.1 为开发预览，源码已有实现不代表所有公网和安全场景已完成验收。

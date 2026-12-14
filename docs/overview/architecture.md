# 架构设计

DeviceNet 统一的是应用使用设备网络的方式，而不是所有网络技术的内部实现。理解这句话，可以解释整个项目为什么这样划分模块。

## 1. 先看应用与网络的边界

一个应用使用 DeviceNet 有两个主要角色：

**宿主应用**负责创建 Runtime、保存本机身份、注册 Provider、配置网络及连接策略。它知道运行环境、账户平台和企业策略。

**业务模块**负责注册本机能够提供的业务协议，或打开远端业务 Channel。它不应该知道当前使用的网络库，也不需要直接管理底层 Socket。

```text
Application protocols (sessions, files, tools, custom data)
                           |
                DeviceNetwork API
                           |
                    DeviceNet Core
                           |
            Discovery / Trust / Transport
                           |
           Built-in or third-party implementations
```

每个节点运行自己的 Runtime。Core 没有统一中心服务器，也不依赖 DSH、Cordis、Electron 或某个具体网络引擎。当前 npm 工程安装依赖包含内置网络库，公开 Core 入口本身不急切导入它们。

## 2. 三类 Provider：常用能力已内置，所有关键能力可替换

![One core, equal built-in and custom extension contracts](images/providers.svg)

Provider 是实现某一类能力的可注册组件。内置 Provider 与外部 Provider 使用相同的公开契约，不存在一条只允许内置实现使用的特殊业务路径。

| 类型 | 负责解决 | 不负责 |
| --- | --- | --- |
| Discovery | 交换设备描述，更新发现来源 | 拨号、授予通信权限 |
| Trust | 对实际认证的设备身份做授权判断 | 发现地址、底层密码学认证 |
| Transport | 产生连接入口、认证身份、建立安全网络承载 | 用户登录、目录管理、业务协议格式 |

这三类能力可以同时注册多个实现。例如宿主可以保留 mDNS 和 HTTP 目录两种 Discovery，继续使用本地 Trust 或接入企业授权策略，并注册 TCP、WebRTC 和 Relay 等多个 Transport。

新增设备发现方式，不需要重写已有网络传输；更换企业授权策略，不需要重写设备发现；新增网络技术，也不必重写 Core 的业务接口。

不过多个 Trust 不是任一允许就直接放行。Core 按授权规则聚合结果，具体见第 4 节。

## 3. 设备身份与连接信息为何分开

传统网络程序经常直接使用 IP 或 Host 作为通信目标。但同一台设备换了网络、监听端口或启用新的 Transport，它的网络地址就可能变化。

DeviceNet 使用持久 Ed25519 密钥标识设备。DeviceId 是原始 32 字节公开密钥的 SHA-256 摘要（64 位小写十六进制）。设备名称、账户 ID、平台设备记录、IP 和网络身份均不是同一个概念。

一个设备可以有多个 Endpoint，也可以被多个 Discovery 同时发现：

```text
DeviceId
  + TCP endpoint
  + Relay endpoint
  + WebRTC negotiation endpoint
  + Sources: manual, mDNS, custom directory
```

Endpoint 是一种与具体 Transport 匹配的连接描述。Core 不需要理解所有地址格式。

- Transport 启动监听、建立预约或准备协商入口后，通过 publishEndpoints 发布当前真实连接信息。
- Discovery 获取本机 Endpoint 快照，监听变化，将设备公开描述传递给远端。
- 接收端 Discovery 使用 announce/remove 更新本机目录中该来源的记录。

这一分工很重要。HTTP 平台可以帮助交换地址，但它不应该替 Transport 编造可达地址；WebRTC 动态信令属于一次协商，而不应成为长期有效的设备目录数据。

移除一个发现来源不等于移除所有来源，也不等于撤销信任。设备的 Presence（来源报告的在线状态）、Trust 摘要和实际 Connection 状态都应分别看待。

## 4. 发现、认证、授权与业务准入

能够知道一台设备的名字和地址，并不证明它就是你以为的那台设备，更不代表你允许它访问你的服务。

实际通信需要区分以下几个阶段：

1. **Discovery**：获得候选设备描述，知道有哪几种连接方式。
2. **Transport 身份认证**：建立安全会话，将实际对端公钥与目标 DeviceId 可信绑定。
3. **双端 Trust 授权**：接收端与拨号端分别对实际认证身份进行本地授权；两边均须通过。
4. **业务协议准入**：远端必须注册所请求的 Protocol；上层仍要执行具体业务权限判断。

Trust 支持 allow、deny、unknown 和 not-applicable。Core 至少需要一个有效 allow，任何适用的 deny 或无法确认的授权均不放行。not-applicable 表示某策略不适用，而非自动授权。

账户登录、同一网络、扫码导入设备信息均不能代替真实身份绑定与授权。平台退出或授权变化时，应触发相应复核和清理。当前短期授权及并发边界等仍有待进一步测试，不以设计目标替代验收。

安全会话内的实际对端身份由 Transport 负责，不能用独立签名消息冒充已绑定的安全连接。网络 Trust 只负责通信准入，不表示远端有权读取所有文件或执行所有命令。

## 5. Transport 是独立的实现，不是某个引擎的插件

DeviceNet 的关键取舍是把具体网络技术放在 Transport 内，而不让 libp2p 或 WebRTC 成为整个 Core 的架构中心。

当前内置方案：

| Transport | 内部实现 | 连接能力 |
| --- | --- | --- |
| TCP | libp2p TCP、Noise、Yamux | 共享多通道、独占 |
| Circuit Relay v2 | libp2p 中继客户端与安全连接适配 | 共享多通道、独占 |
| WebRTC | werift、ICE、DTLS、DataChannel | 当前独占单通道 |
| 外部实现 | 接入方选择兼容的成熟网络组件 | 按实际能力声明 |

每个 TransportProvider 通过同一契约返回 TransportConnection，并由后者开放独立业务流。Core 不要求第三方连接先转换成 libp2p Stream，也不为了形式统一额外建设 NAT 引擎。

具体网络库自己处理监听、拨号、打洞、信令、身份绑定以及多路复用等实现细节。外部安全网络的适配必须遵守真实身份绑定、双端准入、资源释放和可靠字节通道契约。当前实验性 upgradeDuplex 不提供可无条件使用的安全传输。

Transport 的本地注册名称 name 用于宿主路由；兼容类型 type 用于匹配远端 Endpoint。两者分开，才能允许同一种网络技术按不同配置注册多个实例。

## 6. Connection 与 Channel：让不同业务共用设备网络

Connection 是 Core 管理的一条实际逻辑安全连接。Channel 是该连接之上的一条独立双向业务字节流。Protocol 是两端约定的应用语义；Group 是连接复用和选路的逻辑边界。

![Shared and dedicated channels across two devices](images/channels.svg)

假设同一对设备同时交换会话事件、工具调用和文件。支持多路复用的 TCP 可以把会话与工具业务放在一条共享 Connection 上；文件可另建独占连接，也可以使用不同 Group 中的共享连接。

| 策略 | 选择行为 |
| --- | --- |
| auto | 优先复用符合约束的可用共享连接；需要新建时根据候选及能力选择 |
| shared | 只使用支持多通道的共享连接，不降级成独占 |
| dedicated | 新建独占逻辑连接，仅由拨号方打开一条业务 Channel；该通道仍为双向 |

不同 Group 不共享同一 Core 管理的逻辑安全连接。这不是物理链路、带宽、租户或业务权限隔离。不同逻辑连接仍可能经过同一个网卡或中继。

宿主可配置每组允许的 Transport 和新建候选优先级，业务也可严格指定已注册的 Provider。已有活跃连接不会因优先级变化而自动无损迁移。

普通业务只需要：

```ts
const channel = await network.openChannel(deviceId, protocol)
```

需要额外控制时：

```ts
const channel = await network.openChannel(deviceId, protocol, {
  group: 'control',
  connection: 'shared',
  transport: 'tcp'
})
```

此处假定本机确已注册名为 tcp 的 Provider，control 组允许它，并且双端策略和传输能力兼容。指定 Transport 不应静默回退到其他实现。

## 7. 从业务请求到双向通信

设备启动与业务通信不是一条强制顺序的全局流水线。Provider 可以并发启动，Discovery 不应假定 Transport 已经发布所有 Endpoint，设备发现结果也可能持续变化。

当应用真正调用 openChannel 时，Core 才根据目标设备、连接策略和候选 Endpoint，复用已有适当连接或发起新建连接。新建时必须完成实际安全会话身份认证与双端准入；随后远端才可接受具体业务协议并交付通道。

```mermaid
sequenceDiagram
    participant AppA as Application A
    participant NetA as DeviceNet A
    participant NetB as DeviceNet B
    participant AppB as Application B
    AppB->>NetB: handle(protocol, handler)
    AppA->>NetA: openChannel(peer, protocol)
    Note over NetA,NetB: Reuse a suitable connection or establish an authenticated one
    NetA->>NetB: Request application channel
    Note over NetA,NetB: Enforce current authorization and protocol admission
    NetB-->>NetA: Channel accepted
    NetB->>AppB: Invoke handler
    NetA-->>AppA: Channel
    AppA<<->>AppB: Bidirectional application bytes
```

上图省略各网络技术的内部握手，详细 Provider 适配时序见 [Transport 扩展](../guide/extending/transport.md)。

## 8. 上层协议保持自己的语义

Channel 是可靠、有序、全双工、有界缓冲并支持半关闭的字节流契约。它不强制使用 JSON、RPC 或特定消息框架。

应用可以自行定义文件头、请求与响应、流式事件等。需要消息边界时，可以使用内置的可选 MessageChannel、textCodec、jsonCodec，也可以使用自己的编码协议。原始 read 的边界与 write 的次数无关；发送成功也不等于远端业务处理完成。

连接、通道及网络事件查询用于界面状态、诊断和资源管理。具体内部实现与维护约束见 [贡献者内部架构](../contributing/architecture.md)。

## 9. 为什么采用这样的架构

我们希望应用能够从内置能力开始，随着真实部署需求逐步增加外部能力，不会被初次选择的组网方式锁定。

- 把发现与传输分开，使网络环境变动不等于业务改造。
- 把发现与授权分开，使平台目录不成为未经验证的信任来源。
- 把具体网络技术与 Core 分开，让已有和新增 Transport 都能接入。
- 把 Connection 与 Channel 分开，让设备网络服务于多个独立业务。
- 把控制面与数据面分开，让自有平台可以管理设备而不强制转发业务数据。

这就是 DeviceNet 的价值所在：不是堆叠网络协议，而是提供一个可组合、可复用的设备通信模型。

继续阅读 [组网方案](networking.md)、[内置能力和边界](capabilities.md) 或 [扩展开发](../guide/extending/index.md)。

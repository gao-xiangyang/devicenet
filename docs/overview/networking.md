# 组网方案：同一套业务，不同的网络

DeviceNet 不定义一个强制的组网拓扑。部署方决定设备怎样被发现、谁可以通信、网络连接从哪里建立；应用的业务协议使用同一套 API。

下面从最简单的双设备连接开始，逐步增加需要的能力。各方案是组合方式及其前提，不是所有场景的已验收产品清单。

## 1. 两台已知设备：不需要平台

两台电脑已经具备可达 TCP 地址时，各自启动 DeviceNet，交换公开设备描述。描述包含设备身份和候选连接信息。

两端核对指纹并明确建立本地信任后，使用 TCP Transport 打开业务 Channel。这里的发现通过人工交换完成，不要求公共目录、账号或信令服务。

- Discovery：Manual，描述可以使用 QR 工具编码和导入。
- Trust：DNLocalTrust。
- Transport：TCP。

适用于同机联调、两台已知电脑、隔离环境中的定向通信。地址必须真正可达，二维码本身不能建立连接或证明信任。

## 2. 局域网自动发现

如果不想每次复制地址，可增加内置 mDNS Discovery。设备监听网络、公告自身实际可达的 TCP Endpoint，并收集局域网中的其他设备公告。

发现方式从 Manual 变为 mDNS 后，仍使用本地信任和 TCP，业务代码没有必要改变。两个发现来源也可以同时注册，Core 按 DeviceId 合并信息。

mDNS 依赖组播和局域网可达性；发现的设备仍需授权。它不能自动发现公网所有设备，也不能替代防火墙配置。

## 3. 接入自己的账户平台

设想你的应用已经提供账号登录，并有设备列表 API。没有必要为了使用 DeviceNet 再建设一套账户平台。

在每个设备的宿主应用中接入自定义 Discovery，定期上报本机 DeviceId、公钥和 Transport 已发布的 Endpoint，读取账号可见设备的描述并同步到 Core。另一个自定义 Trust 接入真实授权策略。

![Existing platform coordinates devices while actual application data flows between peers](images/topology.svg)

这里有两个重要区别：

- **控制面**：平台可以负责身份关联、设备目录、授权和可选的定向信令。
- **数据面**：DeviceNet 设备之间的实际业务 Channel，可采用直接连接或受允许的中继。

控制面中心化，不代表数据面也必须中心化。中心平台既可以为自己的设备提供统一管理，也不必转发每个文件或 Agent 输出。实际路由由两端能力及网络条件决定。

平台 Discovery 与 Trust 在当前版本需要接入方实现。HTTP 轮询只是一种可选实现，不是 SDK 已内置的服务。只取得设备列表还不能完成 WebRTC 的动态协商；自动协商需要额外的设备定向信令交换能力。

## 4. 设备位于不同网络

当直接 TCP 不可达时，可以增加 WebRTC 或 Circuit Relay v2 Transport。

### WebRTC

利用 werift 自己的 ICE、DTLS 与 DataChannel。双方需要交换一次协商产生的 Offer/Answer 等信息；内置 DNManualSignalingExchange 可以帮助人工交换已签名信令。自动化平台可以提供自己的信令交换适配器。

WebRTC 不等于一定直连。可能需要 STUN 或 TURN，并受 NAT、防火墙、候选可达性与部署策略影响。当前 Provider 支持 `multiplex:true, dedicated:true`。一个 PeerConnection 的 Control DataChannel 只承载连接级身份认证，每个业务 Channel 使用独立 DataChannel。共享连接上的后续业务 Channel 不重新执行 Offer/Answer、ICE 和 DTLS，业务通道关闭也不会关闭其他通道。真实跨 NAT、STUN/TURN 与选中路径仍需独立网络环境验收。参见[Channel 模型](channel-model.md)。

### Circuit Relay v2

在部署者配置可达、允许使用的 Circuit Relay v2 服务，且被叫设备获得有效预约后，可以经该中继建立连接。SDK 提供客户端 Provider，不提供生产 Relay 服务端。

使用中继时，业务数据走中继承载，但应用层无需改成中继专用业务协议。中继不是账户系统或文件服务器。真实预约续期、恢复及公网行为仍需验收。

### 是否一定按 TCP → WebRTC → Relay 尝试？

不是。宿主决定注册哪些 Transport，以及各组的允许范围和新建候选优先级。例如企业可能禁止使用外部中继，或者要求某类业务仅使用内网 TCP。

已有符合约束的共享连接可被优先复用；新建连接才按候选策略选择。网络错误不应与身份或授权失败混为一谈，也不承诺跨连接无损迁移或重放已发送的数据。

## 5. 组合速查

| 场景 | 发现 | 授权 | 传输 | 前提与状态 |
| --- | --- | --- | --- | --- |
| 已知设备 | Manual / QR | DNLocalTrust | TCP | 内置；可达地址 |
| 局域网发现 | mDNS | DNLocalTrust | TCP | 内置；组播与连接可达 |
| 跨网络人工协商 | Manual | DNLocalTrust | WebRTC | 内置；需信令与可达 ICE 路径 |
| 通过指定中继 | Manual 或兼容发现 | DNLocalTrust 或外部策略 | Circuit Relay v2 | 内置客户端；外部 Relay |
| 自有账户平台 | 自定义 HTTP 等 | 自定义平台 Trust | 内置或外部 Transport | 需要平台适配 |
| MQTT 设备发现 | 自定义 MQTT | DNLocalTrust 或外部策略 | 内置或外部 Transport | 需要编写 Discovery；MQTT 不是必然的数据通道 |
| 企业定制 | 自定义资产目录 | 企业授权 | 允许的安全 Transport | 需要对应适配及验收 |

表中“内置”表示当前源码具备相应实现，而非所有环境的生产验收通过。

选择组合的原则是：**先复用内置能力，缺哪一种再扩展哪一种，不需要为每套部署维护一个新的 Core。** 不同 Transport 的底层通道实现可以不同，但业务层始终使用同一种 Channel 抽象。

## 选择下一步

[了解架构](architecture.md) · [配置网络连接方式](../guide/advanced/transports.md) · [接入自己的 Provider](../guide/extending/index.md)

<h1 align="center">DeviceNet</h1>
<p align="center"><strong>连接设备，而不只是连接 Socket。</strong></p>
<p align="center">面向 Node.js / TypeScript 应用的可组合设备组网与通信 SDK</p>
<p align="center">内置常用网络能力 · 开放三类 Provider · 统一业务 Channel</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Node.js 22.18+" src="https://img.shields.io/badge/Node.js-22.18%2B-339933.svg">
  <img alt="TypeScript 5.x" src="https://img.shields.io/badge/TypeScript-5.x-3178C6.svg">
  <img alt="Development preview" src="https://img.shields.io/badge/status-0.1.0--alpha.1-lightgrey.svg">
</p>
<p align="center">
  <a href="https://gao-xiangyang.github.io/devicenet/">文档站</a> ·
  <a href="docs/overview/introduction.md">项目介绍</a> ·
  <a href="docs/guide/getting-started.md">快速开始</a> ·
  <a href="docs/overview/architecture.md">架构设计</a> ·
  <a href="docs/guide/extending/index.md">扩展开发</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a> ·
  <a href="README.md">English</a>
</p>

DeviceNet 为应用提供一套统一的设备发现、身份授权和跨设备通信能力。应用通过设备的密码学身份定位目标设备，通过约定的业务协议打开双向 Channel，交换消息、文件或任意字节流，而不必把具体网络技术或账户平台写进每个业务模块。

每台设备运行自己的 DeviceNet Runtime。可以直接使用内置能力，也可以接入已有设备目录、账户授权服务或自有网络。DeviceNet 不要求部署一个中心化的 DeviceNet 服务端。

![设备之间直接通信，平台协调和中继路径均可选](docs/overview/images/topology.svg)

## 为什么需要 DeviceNet？

设想一个桌面应用：办公室电脑上运行着 Agent 会话，用户希望在另一台电脑继续查看会话、发送指令或获取文件。业务本身并不复杂，但跨设备访问还要处理很多重复问题：

- IP、端口或网络环境变化后，如何继续定位同一台设备？
- 设备被发现之后，如何确认它真的是可信设备？
- 两台设备处于不同网络时，如何协商连接或使用中继？
- 会话、文件、工具等多个业务如何共享连接，同时保持通道独立？
- 已有账户平台如何管理设备，却不必转发所有业务数据？

DeviceNet 把这些共性能力收敛为统一的 Core 和 Provider 契约。

### 一套 Core，三个独立扩展点

![内置与自定义 Provider 通过相同契约接入 DeviceNet Core](docs/overview/images/providers.svg)

| 扩展点 | 当前内置 | 自定义接入方向 |
| :--- | :--- | :--- |
| **Discovery 设备发现** | Manual、mDNS | HTTP 设备目录、MQTT、企业设备平台 |
| **Trust 设备授权** | 基于公钥绑定的本地信任 | 账户授权、组织策略、企业安全规则 |
| **Transport 网络传输** | TCP、WebRTC、Circuit Relay v2 | 安全隧道、专有网络、其他兼容传输 |

三个扩展点相互独立。可以只替换设备发现，接入自己的 Trust 策略，或者增加一种 Transport，而不需要修改其他部分。内置实现和自定义实现使用同一套公开契约。

右侧列出的是可接入方向，不代表 SDK 已经内置了对应服务。STUN/TURN、Relay 基础设施及平台 API 由部署方提供。

### 一套 Channel API，多种底层承载

![统一 Channel 可以绑定独占连接、底层 Stream 或帧复用承载](docs/overview/images/channels.svg)

业务只需要使用 `handle(protocol, handler)` 和 `openChannel(deviceId, protocol)`。Channel 是统一的双向字节流抽象，底层可以直接绑定独占连接，也可以使用 Yamux Stream、WebRTC DataChannel，或者在共享承载上通过 Channel ID 帧协议实现复用。业务代码不需要感知这些差异。

连接复用策略与 Channel 类型相互独立：

- `auto`：优先复用符合约束的健康连接。
- `shared`：要求底层连接支持多通道复用。
- `dedicated`：为当前业务 Channel 建立独占连接。
- `group`：划分连接复用池边界，不代表优先级或 QoS。

详见[Channel 模型](docs/overview/channel-model.md)。

## 整体架构

![应用层、DeviceNet Core、Provider 契约与底层网络实现](docs/overview/images/architecture.svg)

Core 负责设备身份、设备目录、信任评估、连接选择和 Channel 生命周期。Provider 负责技术实现：如何发现设备、如何对接授权、如何建立 Socket/WebRTC/Relay 连接。

DeviceNet 是应用层设备通信 SDK，不创建虚拟网卡，也不透明转发本机所有 IP 流量。

## 业务 API

当宿主已经完成两端 Runtime 装配、设备发现和双方信任后，业务代码只面对 Channel：

```ts
// 接收端：注册一个业务协议
network.handle('/app/echo/1', async (channel) => {
  for (;;) {
    const bytes = await channel.read()
    if (bytes === null) break
    await channel.write(bytes)
  }
  await channel.closeWrite()
})
```

```ts
// 发起端：访问远端协议
const channel = await network.openChannel(peerId, '/app/echo/1')
try {
  await channel.write(new TextEncoder().encode('你好'))
  await channel.closeWrite()

  const chunks: Uint8Array[] = []
  for (;;) {
    const bytes = await channel.read()
    if (bytes === null) break
    chunks.push(bytes)
  }
} finally {
  await channel.close()
}
```

Channel 是字节流，一次 write 不对应一次 read。需要消息边界时，可以使用可选的 `createMessageChannel` 工具，也可以定义自己的业务分帧协议。

## 运行 Explorer

仓库提供浏览器版 Explorer 和本地测试 Hub，作为基于公开 Runtime API 构建的参考应用。

```bash
git clone https://github.com/gao-xiangyang/devicenet.git
cd devicenet
npm ci

# 终端 1：启动第一台设备
npm run clean:examples
npm run build:examples

# 终端 A
node .examples-dist/examples/device-network-explorer/index.js --state=./data/device-a --web-port=18001 --network-port=19001 --advertise-host=127.0.0.1 --no-mdns

# 终端 B
node .examples-dist/examples/device-network-explorer/index.js --state=./data/device-b --web-port=18002 --network-port=19002 --advertise-host=127.0.0.1 --no-mdns
```

分别打开两个本地页面，交换设备描述，并在双方核对身份后添加和信任对方。随后可以体验消息、文件、通道和网络事件。以上命令在同一台电脑运行两个设备进程；跨机器 TCP 通信时应使用双方真正可达的局域网地址。

如果希望在本地实验室中自动发现设备并转发 WebRTC 信令，可以启动[测试 Hub](examples/device-network-hub/README.md)，并在两个 Explorer 实例上增加 `--hub=ws://127.0.0.1:18890`。示例 Hub 只监听本机回环地址；远端测试设备需要通过 SSH 隧道访问它。

完整操作步骤和网络参数见 [Explorer 使用指南](examples/device-network-explorer/README.md)。

## 从源码构建

环境要求：Node.js **22.18.0 或更高版本**。

```bash
git clone https://github.com/gao-xiangyang/devicenet.git
cd devicenet
npm ci
npm run build
npm test
```

当前版本为 **0.1.0-alpha.1**。应用集成可先使用仓库源码与示例；npm 包发布独立跟进。

## 文档导航

| 你想了解 | 从这里开始 |
| :--- | :--- |
| DeviceNet 解决什么问题 | [项目介绍](docs/overview/introduction.md) |
| 如何选择组网方式 | [组网方案](docs/overview/networking.md) |
| 核心组件、安全边界与通信流程 | [架构设计](docs/overview/architecture.md) |
| Channel、Stream 与多路复用 | [Channel 模型](docs/overview/channel-model.md) |
| 当前内置能力和使用前提 | [能力说明](docs/overview/capabilities.md) |
| 在应用中接入 SDK | [快速开始](docs/guide/getting-started.md) |
| 交换设备描述和管理信任 | [设备管理](docs/guide/basics/devices.md) |
| 发送消息、字节流和文件 | [通信指南](docs/guide/basics/communication.md) · [文件传输](docs/guide/basics/file-transfer.md) |
| 配置 Transport 和连接复用 | [传输方式](docs/guide/advanced/transports.md) · [连接策略](docs/guide/advanced/routing.md) |
| 接入自己的平台或网络 | [扩展开发](docs/guide/extending/index.md) |

文档站：[gao-xiangyang.github.io/devicenet](https://gao-xiangyang.github.io/devicenet/)。仓库中的 Markdown 是文档内容的维护来源。

## DeviceNet 的边界

- **不是 libp2p 或 WebRTC 的替代品。** DeviceNet 复用成熟网络实现，在其上提供面向应用的设备与 Channel 模型。
- **不是 VPN。** 不创建虚拟网卡，也不路由任意 IP 流量。
- **不是账户或设备管理后台。** 可以通过 Discovery、Trust Provider 接入已有平台。
- **不是 RPC 框架。** 应用自行定义业务协议、消息格式和处理语义。

## License

[MIT](LICENSE) · [问题反馈](https://github.com/gao-xiangyang/devicenet/issues) · [安全政策](SECURITY.md)

<h1 align="center">DeviceNet</h1>
<p align="center"><strong>面向应用的开放式设备组网与通信 SDK</strong></p>
<p align="center">内置常用网络能力 · 独立扩展发现、信任与传输 · 统一业务通道</p>
<p align="center"><a href="README.md">English</a> · <a href="docs/overview/introduction.md">项目介绍</a> · <a href="docs/guide/getting-started.md">快速开始</a> · <a href="docs/overview/architecture.md">架构设计</a> · <a href="CONTRIBUTING.md">参与贡献</a></p>

DeviceNet 是一个独立的 Node.js / TypeScript 设备通信库。应用可以通过设备身份访问另一台设备上的业务协议，使用统一的双向字节通道通信，不必把账户系统、设备发现方式和具体网络技术写入每个业务模块。

![内置与自定义 Provider 使用同一 Core 与业务接口](docs/overview/images/providers.svg)

DeviceNet 自有主要类与核心契约统一使用 `DN` 前缀，例如 `DNChannel`、`DNRuntime`、`DNTransportProvider`。`DNChannelIO` 是 Node.js `Duplex` 的类型别名，而不是另一种业务通道。第三方原生类型及 `createDeviceNetwork` 等函数保持原名。详见[命名规范与迁移](docs/contributing/architecture.md#dn-命名与迁移)。

## 核心特点

- **内置常用能力，降低接入成本。** 手工设备描述、mDNS、DNLocalTrust、TCP、WebRTC、Circuit Relay v2 客户端。
- **开放三类独立扩展点。** 你的账户平台、企业设备目录、授权规则或已有安全网络均可通过对应 Provider 接入，不需要 fork Core。
- **组网方式按需组合。** 可以无中心平台运行，也可以让现有平台管理设备和授权，在可达时设备之间直接通信。
- **一套业务接口适配多种网络。** 普通业务使用 handle / openChannel 和 Channel 读写；连接复用、独占、分组与选路由底座管理。
- **Channel 抽象统一，底层实现开放。** Channel 可以直接绑定独占连接、绑定底层 Stream/DataChannel，也可以通过带 Channel ID 的数据帧复用；业务层不区分这些实现。
- **业务协议自主定义。** 文本、JSON、文件、事件和其他二进制流均可承载，不强制采用 RPC 或某种消息格式。

| 能力 | 当前内置 | 自定义接入方向 |
| --- | --- | --- |
| Discovery | Manual、mDNS；QR 描述工具 | HTTP 目录、MQTT、企业设备系统 |
| Trust | DNLocalTrust | 平台授权、企业安全策略 |
| Transport | TCP、WebRTC（共享或独占）、Circuit Relay v2 | 已有安全隧道、第三方网络实现 |

自定义接入方向不是内置功能清单。需要的中继及 STUN/TURN 服务由部署者提供。

## 从源码开始

需要 Node.js 22.18.0+。

```bash
git clone https://github.com/gao-xiangyang/devicenet.git
cd devicenet
npm ci
npm run build
```

当前为 0.1.0-alpha.1 开发预览，npm 打包与独立消费者验证配置已合并，但尚未正式发布 npm 包。独立可运行示例在真实测试后加入。

普通业务的主要入口是 `network.handle(protocol, handler)` 和 `network.openChannel(deviceId, protocol)`。在宿主完成装配、启动与双端授权之后，业务便可以通过 Channel 读写任意字节。完整的接口说明见[快速开始](docs/guide/getting-started.md)和[发送与接收](docs/guide/basics/communication.md)。

## 文档导航

| 内容 | 文档 |
| --- | --- |
| 项目解决的问题和价值 | [认识 DeviceNet](docs/overview/introduction.md) |
| 组网模式与部署方案 | [组网方案](docs/overview/networking.md) |
| 架构与设计取舍 | [架构设计](docs/overview/architecture.md) |
| Channel、Stream 与多路复用 | [通道模型](docs/overview/channel-model.md) |
| 当前能力、限制及路线图 | [能力与状态](docs/overview/capabilities.md) |
| SDK 使用 | [使用指南](docs/guide/getting-started.md) |
| 接入自定义 Provider | [扩展开发](docs/guide/extending/index.md) |
| 修改源码及贡献 | [贡献指南](CONTRIBUTING.md) |

[计划托管的文档站](https://gao-xiangyang.github.io/devicenet/) 部署不可用时，仍可直接阅读上面的 GitHub Markdown。

当前尚需完成真实多机、公网及安全生命周期等验收，不宣称生产就绪。DeviceNet 不包含业务应用、账户后台、生产中继服务或 VPN。

## License

[MIT](LICENSE) · [问题反馈](https://github.com/gao-xiangyang/devicenet/issues) · [安全政策](SECURITY.md)

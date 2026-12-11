# DeviceNet

**让跨设备通信变得简单。**

DeviceNet is an open-source Node.js SDK for discovering devices, authorizing peers, selecting network transports and opening bidirectional business channels. Build your application on top of one communication API rather than integrating every network technology separately.

DeviceNet 是独立的 Node.js / TypeScript 跨设备通信 SDK。它把设备发现、设备信任和网络传输组织为可插拔的能力，让上层应用通过统一 Channel 交换任意业务数据。

> 当前为 0.1.0 开发预览。源码仓库已公开，npm 发布尚未完成（当前 package.json 为 private）。公网连接、安全边界及跨平台仍需对应验收，不建议直接用于生产敏感业务。

## 从这里开始

- [项目介绍](docs/overview/introduction.md)：为什么需要 DeviceNet、适用场景与能力边界。
- **[五分钟快速开始](docs/guide/getting-started.md)**：先让两个设备实际通信。
- [基础使用](docs/guide/basics/communication.md)：发送任意消息、传输二进制数据。
- [高级使用与扩展开发](docs/guide/advanced/transports.md)：按需学习 Transport、连接策略和自定义 Provider。
- [贡献指南](CONTRIBUTING.md)：修改 Core、测试、维护文档和发布。

## 快速体验

需要 Node.js 22.18.0 或更高版本。当前从源码构建：

```bash
git clone https://github.com/gao-xiangyang/devicenet.git
cd devicenet
npm ci
npm run build
node examples/quickstart/index.mjs
```

这个示例在同一台电脑上创建两个独立 Runtime，使用真实 loopback TCP 连接，显式信任两个本地测试身份，然后双向交换一条消息。无须账号、公共服务器或 NAT 穿透。完整代码见 [quickstart](examples/quickstart/README.md)。

上层业务只需要理解：

```ts
network.handle('/hello/1', async (channel) => {
  // 处理对端发起的业务通道
})
const channel = await network.openChannel(deviceId, '/hello/1')
await channel.write(new TextEncoder().encode('Hello'))
```

这只是业务片段，设备初始化、配对、读取与释放资源请使用完整示例。Channel 是字节流；一次 read 不一定对应一次 write。

## 能力概览

- 手工设备描述交换、mDNS 局域网发现；Discovery 可对接自有平台。
- 持久 Ed25519 设备身份、LocalTrust 与可扩展授权策略。
- TCP（libp2p Noise/Yamux）、Circuit Relay v2 客户端、WebRTC（werift）。
- 共享/独占连接、Group 隔离、按配置选路；业务数据通过统一 Channel。
- 自定义 Discovery、Trust、Transport、信令交换及持久化存储。

具体实现状态与限制见 [能力与路线图](docs/overview/capabilities.md)。

## 文档网站

根目录的 `docs/` 是唯一人工文档来源。`website/` 使用 Docusaurus、Mermaid 和 TypeDoc 从公共入口生成 API 参考。

```bash
npm ci
npm --prefix website install
npm --prefix website run start
```

生产构建使用 `npm --prefix website run build`。计划发布到 GitHub Pages；启用方法见 [文档维护](docs/contributing/documentation.md)。

## License

[MIT](LICENSE)

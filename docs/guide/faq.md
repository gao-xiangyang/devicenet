# 常见问题

**为什么发现了设备，却不能连接？** 发现只提供候选地址，不保证可达或授权。检查实际 Endpoint、启用的 Provider、地址允许范围、网络防火墙、双方身份和信任。

**为什么 WebRTC 需要交换 Offer 和 Answer？** 连接必须先协商。ManualSignaling 是人工交换方式，可由宿主注入其他交换器；仅获取设备列表不能代替动态信令。

**必须使用 DNMessageChannel 吗？** 不必。Channel 是原始字节流；消息封装只是可选工具。自己定义协议即可。

**Channel 和 Stream 是一回事吗？** 不是。Channel 是业务层统一的逻辑通信对象；Stream、DataChannel、Socket 或数据帧只是它的底层承载方式。一个 Channel 可以绑定一个 Stream，也可以直接绑定独占连接，或由帧复用器承载。参见 [Channel 模型](../overview/channel-model.md)。

**任何传输协议都能实现虚拟通道吗？** 具备双向数据承载的协议通常可以通过双方约定的帧格式、Channel ID 和分发器实现逻辑分流；但不代表底层自动具备可靠、有序、流量控制等能力。当前 Channel 契约要求可靠有序字节流，原始 UDP 等协议必须由适配层补齐这些保证。

**Channel 支持优先级吗？** 当前公共 API 尚未提供 QoS/priority 保证。Group 只用于连接复用隔离，不是优先级。未来优先级应由独立 Scheduler 实现，并映射到各 Transport 能力。

**Core 能自动保证文件正确送达吗？** 不能替代业务确认。发送端需要收到远端文件大小、SHA-256 等业务校验结果。

**可以直接在浏览器中运行吗？** 当前是 Node.js SDK，使用 node:stream、node:crypto 等能力。浏览器 UI 可以调用本地 Node.js 服务，不等于 SDK 已兼容浏览器运行时。

**为什么 npm install devicenet 还不可用？** npm ESM 包的打包、导出入口和独立消费者验证配置已经合并到主分支，但尚未正式发布到 Registry。正式发布前请继续从源码入门。

**哪里反馈问题？** [GitHub Issues](https://github.com/gao-xiangyang/devicenet/issues)。安全问题请走私密渠道，勿公开密钥、真实信令和令牌。

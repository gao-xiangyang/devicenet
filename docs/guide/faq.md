# 常见问题

**为什么发现了设备，却不能连接？** 发现只提供候选地址，不保证可达或授权。检查实际 Endpoint、启用的 Provider、地址允许范围、网络防火墙、双方身份和信任。

**为什么 WebRTC 需要交换 Offer 和 Answer？** 连接必须先协商。ManualSignaling 是人工交换方式，可由宿主注入其他交换器；仅获取设备列表不能代替动态信令。

**必须使用 MessageChannel 吗？** 不必。Channel 是原始字节流；消息封装只是可选工具。自己定义协议即可。

**Core 能自动保证文件正确送达吗？** 不能替代业务确认。发送端需要收到远端文件大小、SHA-256 等业务校验结果。

**可以直接在浏览器中运行吗？** 当前是 Node.js SDK，使用 node:stream、node:crypto 等能力。浏览器 UI 可以调用本地 Node.js 服务，不等于 SDK 已兼容浏览器运行时。

**为什么没有 npm install devicenet？** 当前仓库 package.json 仍为 private，发布前必须完成包名确认、构建产物入口及独立安装验证。先使用源码入门。

**哪里反馈问题？** [GitHub Issues](https://github.com/gao-xiangyang/devicenet/issues)。安全问题请走私密渠道，勿公开密钥、真实信令和令牌。

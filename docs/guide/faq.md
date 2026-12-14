# 常见问题

### 为什么发现了设备，却不能连接？

发现只提供候选设备描述和 Endpoint，不保证地址可达，也不代表授权通过。检查：

1. 远端是否发布了当前可用的 Endpoint。
2. 本机是否注册了对应的 Transport，Group 是否允许它。
3. 防火墙、NAT 和网络路由是否允许连接。
4. 双端是否都信任对方的真实设备身份。
5. 对端是否注册了请求的 Protocol。

### 为什么 WebRTC 需要 Offer / Answer？

WebRTC 需要双方完成连接协商。设备目录只负责告诉应用有哪些设备，不会自动完成动态信令交换。可以使用内置 ManualSignalingExchange 人工交换，也可以接入自有定向信令服务。

### Hub 会转发业务数据吗？

不会。示例 Hub 用于设备注册、发现广播和信令转发。实际消息和文件仍通过双方选择的 Transport 传输。生产环境应部署经过认证和 TLS 保护的信令服务。

### Channel 和 Stream 是一回事吗？

不是。Channel 是业务层统一的逻辑通信对象；Stream、DataChannel、Socket 或数据帧只是底层承载方式。一个 Channel 可以绑定一个 Stream，也可以直接绑定独占连接，或由帧复用器承载。参见 [Channel 模型](../overview/channel-model.md)。

### 虚拟通道一定要用 Stream 吗？

不需要。只要底层有双向数据承载，两端可以通过 Channel ID 帧协议实现逻辑分流。但帧复用器仍需实现分帧、解复用、缓冲、背压、关闭和错误语义。若底层不保证可靠、有序，还必须补齐这些能力以满足 DNChannelIO 契约。

### 必须使用 DNMessageChannel 吗？

不必。DNChannel 是原始字节流。createMessageChannel、textCodec 和 jsonCodec 是可选消息封装；应用也可以自行定义协议。

### send / write 成功是否代表对端已经收到？

不代表。它只说明本地写入操作成功。若需要确认远端接收或业务处理完成，必须在业务协议中定义回执。

### DeviceNet 可以直接在浏览器运行吗？

当前 SDK 面向 Node.js，使用 node:stream、node:crypto 等能力。Explorer 的浏览器页面通过本地 Node.js 服务访问 Runtime；这不等于 SDK 本身已经成为浏览器运行时。

### DeviceNet 是 VPN 吗？

不是。它只为应用层协议提供设备间 Channel，不创建虚拟网卡，也不路由任意 IP 流量。

### 如何报告问题？

使用 [GitHub Issues](https://github.com/gao-xiangyang/devicenet/issues)。安全问题请参考 [SECURITY.md](../../SECURITY.md)，不要在公开 Issue 中发送私钥、令牌或真实信令凭据。

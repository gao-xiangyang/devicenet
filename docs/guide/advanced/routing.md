# 连接优先级与多通道

默认 openChannel(deviceId, protocol) 由 Core 获取合适连接。业务无需调用 Transport.dial。

## 选择连接方式

```js
await network.openChannel(peerId, '/app/control/1', {
  transport: 'tcp', connection: 'shared', group: 'control', timeoutMs: 5000
})
```

transport 指本机 Provider name，不是 wire type；显式指定应严格限制，不隐式回退到别的 Provider。

| 策略 | 含义 |
| --- | --- |
| auto | 优先复用符合条件的健康连接；新建按配置选路并选择支持的承载模式 |
| shared | 仅可使用支持 multiplex 的连接 |
| dedicated | 新建专用逻辑安全连接，拨号方开启唯一业务通道 |

## 按业务分组设置路由

在 createDeviceNetwork 的 options 中设置：

```ts
const groups = {
  default: {transports: ['tcp', 'webrtc', 'relay'], transportOrder: ['tcp', 'webrtc', 'relay']},
  bulk: {transports: ['tcp', 'relay'], transportOrder: ['tcp', 'relay']}
}
```

transports 为允许范围，transportOrder 为新建候选优先级。所有名字必须是实际注册的 Provider。已有健康共享连接可能先复用，优先级并不意味着自动迁移活跃连接。安全失败不应被其他路径回退掩盖。Group 形成连接复用隔离，不是用户账户、流量优先级、带宽保障或 QoS。

注意区分三个维度：
- **Group**：决定哪些 Channel 可以共享同一个连接池边界。
- **Route**：决定从哪些 Transport/Connection 中选择路径。
- **Priority / QoS**：决定同一承载上不同 Channel 的待发送数据如何排队、限速和调度。当前公共 API 尚未提供通道优先级保证，不能用 Group 冒充优先级。

Channel 不等同于底层 Stream。Transport 可以通过独占承载、Stream/DataChannel 或带 Channel ID 的帧复用来实现同一 Channel 契约，详见[Channel 模型](../../overview/channel-model.md)。

## 查看实际连接

`getConnections(peerId)` 与 `getChannels(peerId)` 返回本地诊断快照。通过 Channel 的 connectionId 验证共享。实际 path 只能来自 Provider；unknown 表示没有足够信息，不要推测。

`connect(id)` 用于主动获取共享连接；当前 WebRTC Provider 声明不支持 multiplex，因此不能通过它预建立可共享的 WebRTC 连接，业务应使用 openChannel 按需建立独占通道。未来 WebRTC 多 DataChannel 实现完成后，再开放共享预连接。`disconnect(id)` 断开相关连接，不会删除设备目录或本地授权。

当前并发槽位与短期授权边界仍需回归，不应把连接池表现当成实时最优路径或生产 SLA。

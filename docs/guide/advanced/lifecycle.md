# 生命周期、状态与错误

## 装配与启动

创建 Runtime 时传入 identityStore。内置 Manual/DNLocalTrust 如需要 runtime.addDevice/trust 管理方法，应将同一实例传入 DNCoreOptions 并注册。DNLocalTrust 需要先 init。

```js
const registration = network.registerTransport(provider)
await network.start()
await registration.ready
// 运行期同样可注册，再等待 registration.ready
await registration() // 注销该 Provider
```

启动前可注册业务协议、事件监听和 Provider。Provider 并发启动；Discovery 不能假定 Transport 已完成发布。`ready` 用于等待 Runtime 初始化。stop 后重新创建新 Runtime，不重启旧实例。

## 事件

```js
const unsubscribe = network.subscribe(event => {
  console.log(event.type)
})
await unsubscribe()
```

| 事件 | 用途 |
| --- | --- |
| device-updated / device-removed | 刷新设备列表 |
| local-endpoints-updated | 本机连接描述变化 |
| trust-changed | 授权评估摘要变化 |
| connection-opened / connection-closed / connection-failed | 连接状态与失败诊断 |
| channel-opened / channel-closed | 业务通道状态 |
| provider-error | Provider 异常 |

事件类型以 `DNNetworkEvent` 为准。早期启动事件可能发生在 Runtime ready 之前，查询接口在 ready 后使用。事件中的信任状态是评估摘要，不代表实际所有上下文都已授权。Channel 与 Connection 生命周期相互区分：关闭一条共享连接上的 Channel 不应关闭同连接的其他 Channel；关闭 Connection 或安全上下文失效时，其所有 Channel 都应结束。

## 错误处理

使用公共 DNError，并按 code 区分错误。DEVICE_NOT_FOUND/NO_ENDPOINT 应检查描述及发现；CONNECT_TIMEOUT/CONNECTION_LOST 检查网络和期限；IDENTITY_MISMATCH/TRUST_DENIED/TRUST_EXPIRED 不应自动降级绕过安全；PROTOCOL_UNSUPPORTED 检查对端是否注册对应协议；RESOURCE_LIMIT 检查并发与缓冲预算。

openChannel 支持 signal 与 timeoutMs。应用取消或退出后应清理业务读写和订阅；不依赖自动重连、消息重试或业务重放。DNCoreOptions.limits 可以限制连接、Channel、待写/待读缓冲、拨号及授权等，具体字段见 API。

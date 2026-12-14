# 生命周期、状态与错误处理

## 1. Runtime 生命周期

典型装配顺序：

1. 创建持久 Identity Store。
2. 创建 Discovery、Trust 和 Transport Provider。
3. 对需要初始化的内置存储调用初始化方法。
4. 注册业务 Protocol handler。
5. 注册 Provider。
6. 调用 `start()`。
7. 运行期间监听事件并查询状态。
8. 调用 `stop()` 释放资源。

```ts
const registration = network.registerTransport(provider)
await network.start()
await registration.ready

// When the provider is no longer needed:
await registration()
```

Provider 注册返回一个可调用 disposer，同时包含 `ready` Promise。注册失败时 `ready` 会 reject；运行期间注册 Provider 也遵循同样的生命周期契约。

Runtime 停止后不应重新启动旧实例。需要重新运行时，创建新的 Runtime，并继续使用原有持久 Identity Store。

## 2. 业务处理器生命周期

```ts
const disposeHandler = network.handle('/app/echo/1', async (channel, context) => {
  try {
    while (!context.signal.aborted) {
      const bytes = await channel.read()
      if (bytes === null) break
      await channel.write(bytes)
    }
    await channel.closeWrite()
  } finally {
    // Release application resources associated with this peer/channel.
  }
})
```

handler disposer 用于停止接收新的该协议请求。入站 Channel 的读取、写入和业务资源应与 handler 的生命周期关联；不要在 handler 返回后继续持有已结束的 Channel。

## 3. 网络事件

```ts
const unsubscribe = network.subscribe(event => {
  switch (event.type) {
    case 'device-updated':
    case 'device-removed':
    case 'local-endpoints-updated':
    case 'trust-changed':
    case 'connection-opened':
    case 'connection-closed':
    case 'connection-failed':
    case 'channel-opened':
    case 'channel-closed':
    case 'provider-error':
      updateDiagnostics(event)
      break
  }
})

// On application shutdown:
unsubscribe()
```

| 事件 | 用途 |
| --- | --- |
| device-updated / device-removed | 刷新设备列表 |
| local-endpoints-updated | 更新本机分享的连接信息 |
| trust-changed | 重新读取授权摘要 |
| connection-opened / connection-closed / connection-failed | 连接状态和失败诊断 |
| channel-opened / channel-closed | 业务通道生命周期 |
| provider-error | Provider 启动或运行异常 |

事件中的 Trust 状态是诊断摘要，不是授权令牌。Presence、Discovery、Trust、Connection 和 Channel 应分别展示。

## 4. 错误处理

公共错误由 `DNError` 表示。常见错误类别：

| 错误 | 排查方向 |
| --- | --- |
| DEVICE_NOT_FOUND / NO_ENDPOINT | 设备描述、发现来源和 Endpoint 是否有效 |
| TRANSPORT_UNAVAILABLE | Provider 是否注册、启动成功且被 Group 允许 |
| CONNECT_TIMEOUT / CONNECTION_FAILED | 网络可达性、拨号期限和对端状态 |
| IDENTITY_MISMATCH | 实际认证公钥与目标 DeviceId 是否匹配 |
| TRUST_DENIED / TRUST_EXPIRED | 双端授权记录、期限及撤销状态 |
| BINDING_REJECTED | Group / shared / dedicated 绑定是否一致 |
| PROTOCOL_UNSUPPORTED | 对端是否注册对应 Protocol |
| CHANNEL_REJECTED / CHANNEL_BUSY | 业务通道准入、并发和资源限制 |
| RESOURCE_LIMIT | Channel 数量、缓冲和连接预算 |
| CANCELLED | 操作是否被应用主动取消 |

身份或授权错误不能通过降级到另一条网络路径来绕过。应用应把安全拒绝与普通网络故障分开处理。

## 5. 资源限制

`DNCoreOptions.limits` 可以限制最大连接数、每设备连接数、待准入连接、并发拨号、每连接 Channel 数、总 Channel 数、Group 数量、读写缓冲、目录条目、Endpoint 数量以及超时。

默认值定义在 `DEFAULT_NETWORK_LIMITS`。生产宿主应根据并发规模和单机资源配置预算，并同时为 Provider 自己的内部缓冲设置上限。

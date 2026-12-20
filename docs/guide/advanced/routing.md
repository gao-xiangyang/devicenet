# 连接策略、Group 与路由

DeviceNet 将连接复用、业务分组和 Transport 路由分别建模。它们解决不同问题，不应互相替代。

## 1. 连接策略

`openChannel(deviceId, protocol, options)` 的 `connection` 支持：

| 策略 | 行为 |
| --- | --- |
| `auto` | 优先复用符合条件的健康共享连接；需要新建时根据配置和 Transport 能力选择承载模式 |
| `shared` | 只使用支持 multiplex 的共享连接；不降级为 dedicated |
| `dedicated` | 为当前业务 Channel 新建独占逻辑连接 |

Transport 的 `multiplex` 和 `dedicated` 是两项独立能力。一个 Transport 可以同时支持共享连接和独占连接。

```ts
const channel = await network.openChannel(peerId, '/app/session/1', {
  connection: 'shared',
  group: 'interactive'
})
```

## 2. Group

Group 定义连接池隔离边界。同一个 Connection 只属于一个 Group 和一种 usage；同一 Group 可以拥有多条 Connection。

```ts
const groups = {
  default: {
    transports: ['tcp', 'webrtc', 'relay'],
    transportOrder: ['tcp', 'webrtc', 'relay']
  },
  bulk: {
    transports: ['tcp', 'relay'],
    transportOrder: ['relay', 'tcp']
  },
  control: {
    transports: ['tcp', 'webrtc'],
    transportOrder: ['tcp', 'webrtc']
  }
}

const network = createDeviceNetwork({
  identityStore,
  groups
})
```

- `transports`：该 Group 允许使用的本机 Provider name。
- `transportOrder`：新建连接时的候选偏好顺序。
- 未配置的 Group 使用 Core 默认策略。
- 所有配置名称都必须与实际注册的 Provider name 一致。

Group 不是用户或租户权限、物理网络隔离、带宽保障或 QoS。业务授权仍需在应用层执行。

## 3. 显式选择路径

```ts
const fileChannel = await network.openChannel(peerId, '/app/file/1', {
  transport: 'relay',
  connection: 'dedicated',
  group: 'bulk',
  timeoutMs: 30_000,
  signal: abortController.signal
})
```

`transport` 是本机 Provider name。显式指定后若该 Provider 不可用或无法匹配 Endpoint，应返回错误，而不是静默改用其他网络。

`signal` 用于取消正在等待的拨号或通道打开；`timeoutMs` 控制本次操作期限。应用取消后应清理对应业务任务。

## 3.1 连接恢复

需要在设备页保持共享连接时，可以在创建 Runtime 时打开恢复策略：

```ts
const network = createDeviceNetwork({
  identityStore,
  reconnect: {
    enabled: true,
    initialDelayMs: 1_000,
    maxDelayMs: 15_000,
  },
})
```

调用 `connect(deviceId)` 成功后，底层连接异常关闭时，Runtime 会按 Group 的默认 `transportOrder` 重新选择可用候选，并使用指数退避重试。调用 `disconnect(deviceId)` 会清除该设备的恢复请求。

恢复只重建 DeviceNet 连接。底层连接关闭时，原有 Channel 会按正常生命周期结束，业务协议需要自行定义确认、幂等和重试。

## 4. 预先建立连接

`network.connect(deviceId, options)` 可用于在业务 Channel 打开前主动建立共享连接：

```ts
const connection = await network.connect(peerId, {
  transport: 'webrtc',
  group: 'interactive',
  timeoutMs: 20_000
})

const session = await network.openChannel(peerId, '/app/session/1', {
  transport: 'webrtc',
  connection: 'shared',
  group: 'interactive'
})
```

这适合希望先完成连接建立、随后按需打开多个业务 Channel 的场景。连接建立方向不决定共享连接上业务 Channel 的创建方向。

## 5. 查看实际连接

- `getConnections(peerId)`：连接状态、Provider、Group、usage 和路径诊断。
- `getChannels(peerId)`：业务 Channel 状态及其 `connectionId`。
- `getDeviceState(peerId)`：设备发现、信任和连接摘要。

只有 Provider 能报告实际选中的路径。若底层没有提供足够信息，`path.kind` 应为 `unknown`，不要根据配置推测它一定直连或中继。

## 6. 三个维度不要混淆

| 概念 | 决定什么 | 不决定什么 |
| --- | --- | --- |
| Group | 哪些 Channel 可以共享同一连接池边界 | 优先级、带宽或业务授权 |
| Route | 从哪些 Transport / Connection 选择路径 | 消息调度和业务权限 |
| Priority / QoS | 待发送数据的排队、限速和调度 | 当前不是公共 Channel API 保证 |

当前公共 API 不承诺 Channel priority / QoS，也不承诺跨连接无损迁移或自动重放。需要业务级恢复时，应由应用协议定义幂等、确认和重试。

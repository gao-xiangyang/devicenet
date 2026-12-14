# 实现 DNDiscoveryProvider

Discovery 的职责是交换公开设备描述。它不拨号、不授予信任，也不负责生成 Transport 的真实 Endpoint。

## 1. 接口与 Context

```ts
interface DNDiscoveryProvider {
  readonly name: string
  start(context: DNDiscoveryContext): void | Promise<void>
  stop(): void | Promise<void>
}
```

| Context | 用途 |
| --- | --- |
| `localIdentity` | 本机 DeviceId 和公开公钥 |
| `getLocalEndpoints()` | Transport 当前发布的连接描述 |
| `onLocalEndpointsChanged(listener)` | 监听本机 Endpoint 变化 |
| `announce(device)` | 新增或更新本 Discovery 来源的远端设备 |
| `remove(deviceId)` | 移除本 Discovery 来源的记录 |
| `signal` | Provider 生命周期取消信号 |

Endpoint 应由 Transport 根据真实监听、预约或协商能力发布。Discovery 不要自己猜测端口、网卡地址或可达性。

## 2. HTTP 设备目录的典型流程

```mermaid
sequenceDiagram
    participant T as Transport
    participant C as DeviceNet Core
    participant D as HTTP Discovery
    participant S as Device Directory API
    T->>C: publishEndpoints()
    D->>C: getLocalEndpoints()
    D->>S: Publish local device description
    D->>S: Fetch authorized device list
    S-->>D: Device descriptions
    D->>C: announce() / remove()
```

接入方可以使用 PUT 上报本机描述、GET 获取当前账户可见设备列表，但具体 API、字段、分页和鉴权由平台决定。实现时应注意：

- 使用当前已登录账户的授权上下文，服务端必须校验设备与账户归属。
- 描述中包含 DeviceId、公钥、Endpoint 和合理的租期。
- 只有获得成功且完整的目录快照后，才根据快照移除旧记录；请求失败不等于空列表。
- 处理分页、版本、账号切换、过期、限流、迟到响应和取消。
- Endpoint 变化后合并上报，不要持续发布过期地址。
- Provider 停止时调用 `context.remove` 清理自己的来源，不影响其他 Discovery 来源。

## 3. 注册 Provider

```ts
const registration = network.registerDiscovery(httpDiscovery)
await registration.ready

// When no longer needed:
await registration()
```

Provider 可以在 Runtime 启动前注册，也可以在运行期间注册。返回的 registration 包含 `ready` Promise，用于观察启动结果。

## 4. 验收要点

- 新设备、设备更新、删除和来源合并。
- 空目录与请求失败的区别。
- 非法 DeviceId、公钥与 Endpoint。
- Endpoint 更新、过期、账号切换和分页。
- Provider stop、AbortSignal 和重新注册。
- 同一设备来自多个来源时，移除其中一个来源不会删除其他来源。

Presence（online/offline/unknown）只是 Discovery 提供的提示，不代表已建立 Connection，也不代表 Trust 已通过。

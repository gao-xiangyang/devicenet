# 实现 DiscoveryProvider

Discovery 的职责是交换公开设备描述；它不生成 Transport 连接地址，不执行拨号，也不授予信任。

## 接口

```ts
interface DiscoveryProvider {
  readonly name: string
  start(context: DiscoveryContext): void | Promise<void>
  stop(): void | Promise<void>
}
```

| Context | 用途 |
| --- | --- |
| localIdentity | 本机 DeviceId 和公开公钥 |
| getLocalEndpoints() | Transport 当前发布的连接描述 |
| onLocalEndpointsChanged(listener) | 监听本机地址变化 |
| announce(device) | 新增或更新本发现来源的远端设备 |
| remove(deviceId) | 移除本发现来源的记录 |
| signal | Provider 生命周期取消 |

## HTTP 轮询的实际例子

```mermaid
sequenceDiagram
    participant T as Transport
    participant C as Core
    participant D as HTTP Discovery
    participant S as 设备目录
    T->>C: publishEndpoints
    D->>C: getLocalEndpoints
    D->>S: PUT 本机公开描述
    D->>S: GET 设备列表
    S-->>D: 完整可信目录快照
    D->>C: announce / remove
```

随附的 `examples/extending/http-discovery.ts` 给出完整串行轮询实现：每轮上报本机最新公开描述，获取远端完整快照，验证字段及公钥绑定后 announce/remove，失败时不把请求错误当空列表。它使用注入的 HTTP URL 和授权头，不自建后台服务器。

```ts
const discovery = new HttpDiscoveryProvider({
  baseUrl: 'https://your-directory.example/api/',
  token: sessionToken, name: 'office-directory', deviceName: 'Office PC'
})
const registration = network.registerDiscovery(discovery)
// 在 Runtime start 后等待注册就绪。
```

示例约定 PUT `devices/{deviceId}` 及 GET `devices`（全量 JSON 数组）。真实系统由接入方实现和保护。HTTP 设备目录必须在服务端验证设备/账户归属、签发合理租期、隔离不同账户，客户端不能仅凭 HTTP 返回设备列表授信。

示例为简单起见每次轮询上报 Endpoint；正式实现可订阅变化后合并上报。只根据成功的完整列表执行删除；独立处理分页、版本、账号切换、过期、限流、迟到响应和取消。停止时清除本来源；其他发现来源仍可保留该设备。

## 验收

测试新增、更新、删除、空列表、HTTP 失败、失效记录、非法身份、取消、同名重新注册及多来源合并。拒绝将 `presence.online` 当作实际连接或信任。

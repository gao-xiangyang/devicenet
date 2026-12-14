# 实现 DNDiscoveryProvider

Discovery 的职责是交换公开设备描述；它不生成 Transport 连接地址，不执行拨号，也不授予信任。

## 接口

```ts
interface DNDiscoveryProvider {
  readonly name: string
  start(context: DNDiscoveryContext): void | Promise<void>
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

## HTTP 轮询接入流程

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

建议由接入方实现串行 HTTP 轮询。start 中保留 DNDiscoveryContext，使用 localIdentity 和 getLocalEndpoints 上报本机公开描述，再获取设备列表并校验数据。仅在获得成功且完整的快照后，对远端设备调用 announce/remove。失败请求不等于空列表。

可以采用 PUT devices/{deviceId} 和 GET devices（全量 JSON 数组）作为平台 API 的设计示意，真实 URL、字段及授权方式由接入方决定。HTTP 设备目录必须在服务端验证设备与账户归属、签发合理租期并隔离不同账户。

实现 DNDiscoveryProvider 后，宿主调用 network.registerDiscovery(provider)，并在 Runtime 启动后等待返回的 registration.ready。运行期间注册亦使用相同契约。

当前不附带未经实网测试的独立 HTTP Provider 源码。

初版可在每次轮询上报 Endpoint；需要及时更新时，订阅变化后合并上报。只根据成功的完整列表执行删除；独立处理分页、版本、账号切换、过期、限流、迟到响应和取消。停止时清除本来源；其他发现来源仍可保留该设备。

## 验收

测试新增、更新、删除、空列表、HTTP 失败、失效记录、非法身份、取消、同名重新注册及多来源合并。拒绝将 `presence.online` 当作实际连接或信任。

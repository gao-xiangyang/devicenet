# 实现 DNTransportProvider

只有内置 TCP、WebRTC 和 Circuit Relay v2 不适合目标环境时，才需要新增 Transport。新的实现可以复用成熟网络库，只要满足 DeviceNet 的安全连接和 Channel I/O 契约。

## 1. Provider 接口

```ts
interface DNTransportProvider {
  readonly name: string
  readonly type: TransportType
  readonly capabilities: DNTransportCapabilities
  canDial(endpoint: DNDeviceEndpoint): boolean
  start(context: DNTransportContext): void | Promise<void>
  dial(endpoint: DNDeviceEndpoint, context: DNTransportDialContext): Promise<DNTransportConnection>
  stop(): void | Promise<void>
}
```

- `name`：本机 Provider 实例名称，用于宿主路由。
- `type`：双方兼容的 wire type，写入设备 Endpoint。
- `canDial`：同步判断 Endpoint 是否属于该 Provider，不做网络 I/O 或授权。
- `start`：启动监听和基础设施，并通过 `context.publishEndpoints` 发布真实 Endpoint。
- `dial`：建立全新的待认证连接，不返回池中已有连接。
- `stop`：停止拨号、撤回 Endpoint、取消在途任务并释放资源。

Core 管理连接池和复用；Provider 负责创建新的底层逻辑连接。

## 2. 双端准入时序

```mermaid
sequenceDiagram
    participant CA as Core A
    participant TA as Transport A
    participant TB as Transport B
    participant CB as Core B
    CA->>TA: dial(expectedPeer, binding)
    TA->>TB: Secure transport handshake
    TB-->>TA: Authenticated peer and binding
    TB->>CB: accept(authenticated connection)
    CB->>CB: Install hooks and evaluate local Trust
    CB-->>TB: Accept or reject
    TB-->>TA: Connection admission result
    TA-->>CA: Authenticated connection
    CA->>CA: Evaluate local Trust
    CA->>TA: openChannel(protocol)
    TA->>TB: Open business channel
    TB->>CB: onChannel(request)
    CB-->>TB: Accept or reject protocol
    TB-->>TA: Channel admission result
    TA-->>CA: DNChannelIO
```

入站 Transport 在安全认证后调用 `context.accept(connection)`。它不应等待拨号端 Core 的本地 Trust 再响应，以免双端死锁。只有入站 Core 接受后，Provider 才向拨号端确认连接成功。

业务通道必须在 Connection 安全认证和双端连接准入完成后建立；每条 Channel 仍要独立执行 Protocol admission。任何一端拒绝、超时或取消都必须释放承载，未获准前不交付业务数据。

## 3. DNTransportConnection

Transport 返回的连接对象至少需要实现：

| 成员 | 契约 |
| --- | --- |
| `id` | 当前 Provider 注册代际内唯一的连接标识 |
| `remoteIdentity` | 实际安全会话认证的设备公钥与 DeviceId |
| `binding` | 双端确认的 Group 和 shared/dedicated usage |
| `capabilities` | 不超过 Provider 声明的真实连接能力 |
| `path` | 实际路径诊断；无法确定时使用 unknown |
| `closed` | 连接关闭时恰好结算一次，不 reject |
| `openChannel(protocol)` | 远端协议准入后返回独占拥有的 DNChannelIO |
| `onChannel(handler)` | 安装入站业务通道请求处理器 |
| `close()` / `abort()` | 正常或异常释放连接及所属资源 |

`onChannel` 应尽早安装，限制等待中的请求数量和期限，不缓存未授权的业务 payload。打开通道不能等待远端业务 handler 完成整个业务任务。

## 4. DNChannelIO 契约

`DNChannelIO` 是 Node.js `Duplex` 类型别名。它要求：

- 可靠、有序、双向字节流。
- 有界读写缓冲和正确的背压。
- 支持半关闭。
- 正常 EOF 与异常断线必须区分；异常 reset 不能伪装成成功 EOF。
- 关闭单条 Channel 不应误关闭共享 Connection。
- Connection 关闭时，所有所属 Channel 都必须得到明确终止通知。

实现可以选择：

1. **Direct**：独占连接直接适配为一个 DNChannelIO。
2. **Stream-backed**：每条 Channel 绑定一个底层 Stream 或 DataChannel。
3. **Frame-backed**：共享承载通过 Channel ID 帧协议分流，并独立管理每条 Channel 的队列和生命周期。

`multiplex: true` 表示一个 Connection 能承载多个彼此独立的业务 Channel，不要求必须使用 Stream。若底层协议不保证可靠、有序和流量控制，Adapter 必须补齐 DNChannelIO 所要求的语义，否则不能声明符合当前契约。

## 5. shared 与 dedicated

- shared Connection 可在同一个认证上下文中承载多条独立业务 Channel。
- shared 模式下，连接双方都可以按 Provider 契约发起新的 Channel；连接建立方向不限制后续 Channel 的创建方向。
- dedicated Connection 专用于一个业务 Channel。
- 同一 Connection 只绑定一个 Group 和一种 usage。
- 每条 Channel 都要独立执行 Protocol admission。

## 6. 何时不需要自定义 Transport？

- 只需要限制 TCP 目标地址：使用 DNTcpTransportProvider 的 `allowDial`。
- 只需要更换 WebRTC 信令媒介：实现 DNSignalingExchange。
- 只需要增加设备目录：实现 Discovery。
- 只需要接入企业授权：实现 Trust。

不要依赖 `src/internal`，也不要让业务层直接调用底层网络库绕过 Core。实验性 `upgradeDuplex` 需要调用方提供安全 Duplex 工厂，不能被当作完整的身份认证或安全传输实现。

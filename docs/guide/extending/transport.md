# 实现 DNTransportProvider

仅当内置 TCP、Relay、WebRTC 都不适用时才需要自己实现 Transport。新的实现可以复用成熟网络库，只要满足相同契约。

## 职责与基本接口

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

- name 是本机实例标识；type 是双方约定的兼容协议标识。canDial 仅做同步匹配和本地地址策略检查。
- start 启动实际网络实现，使用 context.publishEndpoints 发布真实、当前可用且可序列化的连接信息。返回的 disposer 绑定该发布代际。
- dial 创建新逻辑安全连接，验证 expectedPeer，绑定 group/usage，等待远端 Core 准入成功后返回。Core 自己管理复用。

注意：`DNTransportConnection.openChannel()` 是当前 Transport SPI 的方法名，不是对业务 Channel 的定义。它返回的 `DNChannelIO` 是 Core 创建公共 Channel 时使用的底层承载。Provider 可以在内部将其绑定到独占 Socket、Yamux/QUIC/SSH Stream、WebRTC DataChannel，或由帧复用器创建的逻辑数据流。业务层始终只看到同一个 `DNChannel`。
- stop 停止新的出入站操作、撤回 Endpoint、取消在途请求并释放连接和资源。

## 双端准入时序

```mermaid
sequenceDiagram
    participant CA as Core A
    participant TA as Transport A
    participant TB as Transport B
    participant CB as Core B
    CA->>TA: dial(endpoint, expectedPeer, binding)
    TA<<->>TB: 安全承载与真实对端身份认证
    TB->>CB: accept(connection)
    CB->>CB: 安装监听并验证Trust及binding
    CB-->>TB: 本地准入结果
    TB-->>TA: 远端接受或拒绝
    TA-->>CA: DNTransportConnection
    CA->>CA: 本地身份与Trust验证
    CA->>TA: openChannel(protocol)
    TA->>TB: 请求业务协议
    TB->>CB: onChannel(request)
    CB-->>TB: request.accept 或 reject
    TB-->>TA: 业务协议准入结果
    TA-->>CA: DNChannelIO
```

入站 Transport 在安全认证后调用 context.accept；不能等待拨号端 Core 的本地 Trust 再响应，避免双端死锁。失败时发送受限拒绝原因并关闭承载，未获准前不交付业务数据。请求超时或取消必须完成 Promise 并释放资源。

## DNTransportConnection 与 DNChannelIO

`DNTransportConnection.openChannel()` 与 `onChannel()` 是传输侧通道契约，不限定原生 Stream。`DNChannelIO` 是 Node.js `Duplex` 的类型别名；Core 的 `DNManagedChannel` 将其包装为业务 `DNChannel`。不要为 Direct、Stream 或 Frame Mux 分别新增公开通道类型。

| 成员 | 必须保证 |
| --- | --- |
| id | 本 Provider 注册代际中的唯一连接标识 |
| remoteIdentity | 实际加密会话认证的设备公钥与 DeviceId |
| binding | 双端认证确认的 group 和 shared/dedicated |
| capabilities | 实际连接能力，不超过 Provider 声明 |
| openChannel | 等待远端业务协议准入后返回独占拥有的 Duplex |
| onChannel | 安装入站请求处理；有限等待，不缓存未授权业务数据 |
| closed | 正常或异常关闭都恰好结算一次，不 reject |
| close / abort | 正常或异常清理，停止所有所属流 |
| path | 实际路径诊断；不确定则 unknown |

DNChannelIO 是 Node.js Duplex：可靠、有序、双向、字节模式、有界缓冲、支持半关闭。异常断线不能伪装成正常 EOF。处理 write 背压和读取取消。连接不因业务空闲而被误判为失活。

实现可选择三种绑定方式：

1. **Direct**：独占 Connection 直接适配为一个 DNChannelIO。
2. **Stream-backed**：每个业务 Channel 绑定一个底层 Stream 或 DataChannel。
3. **Frame-backed**：在共享承载上使用 Channel ID 帧协议分流，并维护每通道缓冲和生命周期。

`multiplex:true` 表示同一 Connection 能提供多个彼此独立的业务 Channel；它不要求 Provider 必须使用 Stream。若底层是 UDP 等不保证可靠有序的协议，必须在适配层补齐当前 DNChannelIO 契约要求的可靠性、有序性、分片重组和流量控制，否则不能声明符合该契约。

Transport SPI 同时支持 shared 和 dedicated。shared 连接允许连接双方在同一认证上下文中独立创建多个业务 Channel，每条 Channel 通过独立的 `openChannel` / `onChannel` 请求完成协议准入。dedicated 连接仍限制为一个业务 Channel。连接协商角色不决定共享连接上的业务 Channel 创建方向。

## 如何写自己的适配器

第三方适配器可以将具体网络库封装在 Provider 中，将安全认证后的连接适配成 DNTransportConnection，将独立业务通道适配成 DNChannelIO。宿主通过 network.registerTransport(provider) 注册。接入者必须完成真实安全承载、远端身份绑定、入站/出站准入和 Duplex 适配。独立外部 Transport 示例只有在真实正向、负向及生命周期测试通过后才会提交；不提供一个仅能包装 Socket 的伪安全实现。

如果只是想限制 TCP 的目标范围，直接使用内置 DNTcpTransportProvider 的 allowDial，没必要新增 Provider。

TCP、Relay、WebRTC 的具体实现是阅读参考。新的网络技术不应依赖 src/internal，不应复制整个 Core。确实需要成熟库专用密钥适配时应由维护者评审最小受控入口；DNIdentityKeyHolder 目前只公开 sign。

**关于 upgradeDuplex：** 它当前是实验性辅助工具，需要调用方提供安全 Duplex 工厂，不能替代实际安全会话身份绑定。尚无完整独立安全承载验收，不作为本教程安全实现的捷径。

## 验收清单

- 实际身份不匹配必须拒绝；应用层签名不能代替安全会话绑定。
- 本地与远端拒绝、未知协议、重复请求、协商超时和取消不得泄漏连接。
- shared/dedicated、group、并发 Channel、不同 Binding、背压、半关闭、异常 EOF、资源释放必须实测；关闭单个 Channel 不得误关共享 Connection。
- Provider 注销、Endpoint 撤回和重注册时隔离迟到回调。
- 使用同一套业务代码测试新 Transport；不允许业务层调用底层网络库规避 Core。

# 设备、发现与信任

DeviceNet 使用持久公钥身份标识设备。网络地址可以变化，DeviceId 不随之改变。

## 1. DeviceId 与 Endpoint

- `DeviceId`：设备身份标识，由 Ed25519 原始公开密钥派生。
- `publicKey`：用于验证真实对端身份的公开密钥。
- `Endpoint`：某个 Transport 能够理解的连接描述。
- `sources`：本机通过哪些 Discovery 来源得知该设备。

一个设备可以同时拥有多个 Endpoint，也可以由多个 Discovery 来源发现。IP 地址、显示名称、账户 ID 都不是 DeviceId。

## 2. 创建本机 Runtime

以下示例假设代码位于仓库根目录的 TypeScript 文件中；每台设备必须使用独立状态目录。

```ts
import path from 'node:path'
import { mkdir } from 'node:fs/promises'
import { createDeviceNetwork } from './src/index.js'
import {
  DNFileIdentityStore,
  DNFileManualDeviceStore,
  DNFileTrustStore,
  DNManualDiscoveryProvider,
  DNLocalTrustProvider,
  DNTcpTransportProvider
} from './src/builtins/index.js'

const stateDir = path.resolve('./.device-a')
await mkdir(stateDir, { recursive: true })

const manual = new DNManualDiscoveryProvider(
  new DNFileManualDeviceStore(path.join(stateDir, 'devices.json'))
)
const localTrust = new DNLocalTrustProvider(
  new DNFileTrustStore(path.join(stateDir, 'trust.json'))
)

// Local Trust must be initialized before Runtime registration.
await localTrust.init()

const network = createDeviceNetwork({
  identityStore: new DNFileIdentityStore(path.join(stateDir, 'identity.key')),
  manualDiscovery: manual,
  localTrust
})

network.registerDiscovery(manual)
network.registerTrust(localTrust)
network.registerTransport(new DNTcpTransportProvider({
  name: 'tcp',
  type: 'tcp',
  listen: { host: '0.0.0.0', port: 18888 },
  advertiseHosts: ['192.168.1.20'],
  capabilities: { multiplex: true, dedicated: true },
  maxPending: 32,
  dialTimeoutMs: 10_000,
  closeTimeoutMs: 5_000,
  allowDial: address => address.host.startsWith('192.168.1.')
}))

await network.start()
```

注意：

- `listen.host` 是本机监听地址；`advertiseHosts` 是发布给远端拨号的地址。不要把 `0.0.0.0` 发布为远端 Endpoint。
- `allowDial` 是本地出站地址策略，应限制到应用实际允许访问的目标。
- `DNFileIdentityStore` 保存私钥；不要将该文件复制给另一台设备。
- `DNLocalTrustProvider.init()` 必须在注册和使用前完成。
- 如果使用端口 0，Provider 会发布实际监听端口；宿主应在 Runtime 启动后读取 `getLocalEndpoints()`。

## 3. 导出设备描述

Runtime 启动后，本机身份和 Transport 发布的 Endpoint 可以组成公开设备描述：

```ts
const description = {
  id: network.localIdentity.id,
  publicKey: network.localIdentity.publicKey,
  name: 'Office-PC',
  endpoints: network.getLocalEndpoints()
}
```

跨 JSON/HTTP 交换时，`publicKey` 应编码为 Base64URL 字符串，接收端再还原为 Uint8Array。也可以使用 `encodeDeviceQr(identity, endpoints, expiresAt)` 和 `decodeDeviceQr(text)`。

QR 只是版本化描述编码工具，不是独立 Discovery Provider，也不代表已建立信任。

## 4. 添加设备并明确授权

```ts
network.addDevice(remoteDescription)

// 核对完整 DeviceId 和公开密钥后，明确授权。
await network.trust(remoteDescription.id, remoteDescription.publicKey)
```

两端都需要完成这一步。发现不等于授权；设备能连通不等于已信任。Local Trust 会把 DeviceId 与公钥绑定，后续如果同一个 DeviceId 提供了不同公钥，会拒绝身份不匹配。

如果宿主使用了 `DNCoreOptions.manualDiscovery` 和 `localTrust`，传入的必须是与注册到 Runtime 的同一实例，`addDevice`、`trust` 等管理方法才会操作相应 Provider。

## 5. 观察设备状态

- `listDevices()`：读取本机已知设备。
- `getDevice(id)`：读取指定设备描述。
- `getDeviceState(id)`：读取发现来源、信任评估和连接摘要。
- `getLocalEndpoints()`：读取本机当前发布的 Endpoint。
- `getConnections(id)` / `getChannels(id)`：查看连接和业务通道。

状态快照用于诊断，不是授权令牌。Presence、Discovery、Trust、Connection 和 Channel 是不同维度，不应合并为一个“在线”布尔值。

## 6. 移除、撤销与断开

| 操作 | 作用 | 不会自动做什么 |
| --- | --- | --- |
| `removeDevice(id)` | 移除手工发现记录 | 不代表撤销所有其他来源或 Trust |
| `revokeTrust(id)` | 撤销本机对该设备的授权 | 不删除设备描述 |
| `disconnect(id)` | 断开该设备的连接 | 不删除设备或授权 |
| `stop()` | 停止 Runtime 并释放资源 | 不删除持久身份和存储 |

退出账户时，宿主应根据自己的策略撤销或重新验证授权，而不是把设备从目录移除当作安全操作。

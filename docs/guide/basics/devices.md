# 创建、发现和信任设备

运行一个 DNRuntime 就代表本机设备。使用相同的持久密钥文件可以保持 DeviceId；两台不同设备必须使用不同的私钥文件。

## 创建本机

当前公开 API 采用显式装配。宿主准备独立数据目录（DNFileIdentityStore 要求父目录已存在），创建 DNFileIdentityStore、DNManualDiscoveryProvider 与 DNFileManualDeviceStore、DNLocalTrustProvider 与 DNFileTrustStore。

DNLocalTrustProvider 先执行 init，将同一个 DNManualDiscovery 与 DNLocalTrust 实例传给 createDeviceNetwork 的 manualDiscovery/localTrust 选项。随后使用 registerDiscovery、registerTrust、registerTransport 注册对应实例，调用 start。

TCP 装配需要实际监听地址、端口、公告地址、兼容类型及本地允许拨号的地址范围；参数见 [Transport 配置](../advanced/transports.md)。同机联调时使用 127.0.0.1 与不同端口；跨机器时使用各自可达的局域网地址，不要将 loopback 或 wildcard 地址公告给远端。

以下片段仅说明装配调用关系，manual、localTrust、identityStore、tcp 均为宿主已构造的内置实例，不是 SDK 自动生成的对象。

```ts
await localTrust.init()
const network = createDeviceNetwork({
  identityStore,
  manualDiscovery: manual,
  localTrust
})
network.registerDiscovery(manual)
network.registerTrust(localTrust)
network.registerTransport(tcp)
await network.start()
```

上述类型分别从 Core 与 builtins 的公开入口导出。完整可运行入门示例将在测试通过后发布。

## 分享本机信息

Runtime 启动后，公开身份与 Endpoint 就可以组成连接描述：

```js
const description = {
  ...network.localIdentity,
  name: 'My-PC',
  endpoints: network.getLocalEndpoints()
}
```

publicKey 为 Uint8Array；跨 HTTP/JSON 交换应编码为 Base64，导入时还原。也可以使用内置 `encodeDeviceQr(identity, endpoints, expiresAt)` 和 `decodeDeviceQr(text)`，后者返回设备描述。QR 是文本编码，不会自动连接或授权。

## 添加和信任远端

```js
const remote = decodeDeviceQr(textFromPeer)
network.addDevice(remote)
// 先通过可信渠道核对完整 DeviceId（指纹），并确认公钥。
await network.trust(remote.id, remote.publicKey)
```

这两个 Runtime 方法要求宿主在 createDeviceNetwork 的 options 中配置相同的 DNManualDiscovery/DNLocalTrust 实例，并通过普通注册 API 注册。这是宿主装配要求，DNLocalTrust 必须先 init。

发现不是授权：对端也必须信任本机。不要将粘贴 JSON、mDNS 发现或连接到同一账户自动等同于可信身份。

`listDevices()` 用于列出发现的设备；`getDeviceState(id)` 可以查看发现、信任及连接摘要。摘要不是授权令牌，刚添加设备仍可能显示 unknown，直到实际评估。

## 关闭和移除

`disconnect(id)` 断开连接；`removeDevice(id)` 删除手工发现记录；`revokeTrust(id)` 撤销本地信任。三个动作含义不同。结束应用时调用 `await network.stop()`；已停止 Runtime 不可重新 start，应重新创建。

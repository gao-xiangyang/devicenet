# 创建、发现和信任设备

运行一个 DeviceNetworkRuntime 就代表本机设备。使用相同的持久密钥文件可以保持 DeviceId；两台不同设备必须使用不同的私钥文件。

在入门示例中，`startLocalDevice()` 为你装配 FileIdentityStore、ManualDiscovery、LocalTrust 和 TCP。业务只需使用返回的 Runtime。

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

这两个 Runtime 方法要求宿主在 createDeviceNetwork 的 options 中配置相同的 ManualDiscovery/LocalTrust 实例，并通过普通注册 API 注册。入门装配函数已经做到。LocalTrust 必须先 init。

发现不是授权：对端也必须信任本机。不要将粘贴 JSON、mDNS 发现或连接到同一账户自动等同于可信身份。

`listDevices()` 用于列出发现的设备；`getDeviceState(id)` 可以查看发现、信任及连接摘要。摘要不是授权令牌，刚添加设备仍可能显示 unknown，直到实际评估。

## 关闭和移除

`disconnect(id)` 断开连接；`removeDevice(id)` 删除手工发现记录；`revokeTrust(id)` 撤销本地信任。三个动作含义不同。结束应用时调用 `await network.stop()`；已停止 Runtime 不可重新 start，应重新创建。

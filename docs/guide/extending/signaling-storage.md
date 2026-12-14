# 信令交换与存储

## 1. DNSignalingExchange

DNSignalingExchange 是具体 Transport 可选的依赖，不是第四类 Provider。内置 WebRTC 使用它交换 Offer、Answer 和 Cancel 等动态协商信息；TCP 不需要它。

```ts
interface DNSignalingExchange {
  send(message: DNSignalingMessageInput, signal?: AbortSignal): Promise<void>
  subscribe(handler: (message: DNSignalingMessage) => void | Promise<void>): Dispose
  configure?(localIdentity: DNDeviceIdentity, localKey: DNIdentityKeyHolder): void
}
```

内置 `DNManualSignalingExchange` 提供签名、目标设备、有效期、消息大小和重放检查。WebRTC Provider 启动时会配置本机身份和签名器。宿主通过 `onOutgoing` 取出待交换文本，并在接收端调用 `importMessage`。

```ts
const signaling = new DNManualSignalingExchange()
const dispose = signaling.onOutgoing(text => {
  // Display or deliver this signed envelope through your signaling service.
  publishToPeer(text)
})

// On the receiving device:
await signaling.importMessage(receivedText)
```

注意：`onOutgoing` 是同步通知接口。若要通过 HTTP/WebSocket/MQTT 发布，适配器必须定义有界队列、交接成功语义、失败传播和取消行为；不要在监听器中 fire-and-forget 一个异步请求，然后把本地入队当作远端确认。

信令只负责协商信息交换。实际 DTLS 或其他安全会话的身份绑定仍由 Transport 保证。

## 2. 存储接口

| 接口 | 用途 | 约束 |
| --- | --- | --- |
| `DNIdentityStore.load/save` | 持久化本机序列化私钥 | 安全保存、原子首次创建，不静默覆盖其他身份 |
| `DNManualDeviceStore.load/save` | 保存小规模手工设备描述 | 同步接口，仅用于本地小型记录 |
| `DNTrustStore.loadLocal/saveLocal` | 保存明确的本地授权和公钥绑定 | 异步持久化，写入失败必须向调用方报告 |

内置实现：

- `DNFileIdentityStore`
- `DNFileManualDeviceStore`
- `DNFileTrustStore`

文件存储适合本地开发和单机宿主。数据库、系统密钥仓库或企业 KMS 适配应遵循同样的接口语义，并验证并发写入、恢复和访问控制。

不要把私钥、账户凭据、TURN 密钥放入设备公告、日志或业务 API。

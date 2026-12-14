# 信令交换与存储扩展

## DNSignalingExchange

它是具体 Transport 按需注入的依赖，而不是第四类 Provider。内置 WebRTC 用它发送 Offer/Answer/Cancel 等动态协商信息。TCP 不需要它。

```ts
interface DNSignalingExchange {
  send(message: DNSignalingMessageInput, signal?: AbortSignal): Promise<void>
  subscribe(handler: (message: DNSignalingMessage) => void | Promise<void>): Dispose
  configure?(localIdentity: DNDeviceIdentity, localKey: DNIdentityKeyHolder): void
}
```

`DNManualSignalingExchange` 已实现签名、目标、期限、尺寸与重放检查。start 时由 WebRTC Provider 注入身份及签名器；宿主使用 onOutgoing 接收文本、importMessage 导入对端文本。

HTTP/MQTT 扩展可以组合内置 DNManualSignalingExchange 的签名校验与收发能力，将已签名文本投递到目标设备的可信收件箱，再在接收端导入；不要自己设计未经评审的密码协议。send 必须如实报告交接失败，不能将本地入队等同于远端确认。内置 onOutgoing 是同步通知，不直接等待异步 HTTP 发布结果，因此正式适配需要显式定义有界队列、交接成功语义、失败传播及取消；不能简单在监听器内 fire-and-forget fetch 后假定投递成功。

协商信封绑定 from/to/negotiationId/type/期限。校验来源、目标和协商状态，防重放、拒绝过期、限制队列和大小。实际 DTLS 或其他安全会话身份绑定仍由 Transport 保证。

## 自定义存储

| 接口 | 约束 |
| --- | --- |
| DNIdentityStore.load/save | 持久化序列化私钥；安全保存，原子首次创建，不静默覆盖其他身份 |
| DNManualDeviceStore.load/save | 同步、小规模本地设备描述存储 |
| DNTrustStore.loadLocal/saveLocal | 异步持久化明确的本地授权、公钥绑定及撤销 |

内置 DNFileIdentityStore、DNFileManualDeviceStore、DNFileTrustStore 可直接使用。若适配数据库或系统密钥仓库，请遵循实际接口并验证写失败、并发、恢复和权限。不要把私钥、账户凭据、TURN 密钥放到公告、日志或业务 API 中。

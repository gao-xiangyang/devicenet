# 发送和接收数据

建立业务通信只需约定一个协议名称。设备之间的连接由 SDK 按需获取，不必先手工调用 connect。

## 接收和回复文本消息

```js
network.handle('/app/message/1', async (channel) => {
  const messages = createMessageChannel(channel, textCodec)
  while (true) {
    const result = await messages.receive()
    if (result.done) break
    console.log('收到:', result.value)
    await messages.send('收到你的消息')
  }
  await messages.closeWrite()
})
```

主动端：

```js
const channel = await network.openChannel(peerId, '/app/message/1')
const messages = createMessageChannel(channel, textCodec)
try {
  await messages.send('你好')
  const reply = await messages.receive()
  if (!reply.done) console.log(reply.value)
  await messages.closeWrite()
  while (!(await messages.receive()).done) { /* drain */ }
} finally {
  await channel.close()
}
```

代码假设已经装配并启动 Runtime，且双端明确授权。消息工具从公共入口导出；双方约定相同协议、分帧和 Codec。JSON 使用 jsonCodec，结构验证由业务负责。一个 Channel 只能有一个接收读取者；不要混合 raw read 与 DNMessageChannel receive。

## 发送原始二进制

```js
await channel.write(new Uint8Array([0x00, 0xff, 0x01]))
const chunk = await channel.read()
```

原始 Channel 是连续字节流，不保证每次 write 对应一个 read。Channel 是业务层统一抽象，不等同于底层 Stream、DataChannel 或 Socket：不同 Transport 可以直接绑定独占连接、绑定一个底层 Stream/DataChannel，或使用带 Channel ID 的帧复用。Adapter 负责把底层机制转换成相同的 read/write、背压、半关闭和错误语义。可以传输任何数据；业务决定协议、编码、边界和业务确认。`null` 是正常 EOF，异常应作为错误处理。

## 双向与关闭

两端都可以读写同一 Channel。closeWrite 关闭本端写方向但仍可接收对端数据；close 结束通道；abort 异常终止。send/write 成功只意味着本地写入完成，并不证明远端业务已处理。

注册 handler 时保持其生命周期与业务读取任务一致：handler 返回后 Core 会关闭该入站 Channel。需要长期通信时，不要只保存 Channel 后立即返回。`channel.closed` 用于清理本地 UI 和业务状态。

更多控制（指定 Transport、Group、shared/dedicated）见 [连接策略](../advanced/routing.md)。Channel 与 Stream 的关系及不同底层绑定方式见 [Channel 模型](../../overview/channel-model.md)。

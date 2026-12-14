# 发送和接收数据

业务通信由两端共同约定 Protocol 标识。接收端注册处理器，发起端调用 `openChannel`。Core 会复用符合条件的连接，或按配置建立新连接。

## 1. 原始字节流

接收端：

```ts
network.handle('/app/echo/1', async (channel, context) => {
  for (;;) {
    const bytes = await channel.read()
    if (bytes === null) break
    await channel.write(bytes)
  }
  await channel.closeWrite()
})
```

发起端：

```ts
const channel = await network.openChannel(peerId, '/app/echo/1')
try {
  await channel.write(new TextEncoder().encode('hello'))
  await channel.closeWrite()

  for (;;) {
    const bytes = await channel.read()
    if (bytes === null) break
    consume(bytes)
  }
} finally {
  await channel.close()
}
```

这段代码假设 Runtime 已启动、对端设备已添加且双方已授权。一次 `write` 不对应一次 `read`；Channel 是连续字节流，不提供消息边界。

## 2. 使用消息 Codec

如果业务需要一条条消息，而不是自己维护长度前缀，可以使用公共入口导出的 `createMessageChannel`、`textCodec` 和 `jsonCodec`。

```ts
const channel = await network.openChannel(peerId, '/app/message/1')
const messages = createMessageChannel(channel, textCodec)

try {
  await messages.send('hello')
  await messages.closeWrite()

  for (;;) {
    const result = await messages.receive()
    if (result.done) break
    console.log(result.value)
  }
} finally {
  await channel.close()
}
```

双方必须使用兼容的 Protocol、Codec 和消息语义。JSON Codec 只负责序列化和解析；字段校验、版本兼容和业务授权仍由应用负责。

一个 Channel 应只有一个读取者。不要在同一个底层 Channel 上混合调用 `channel.read()` 和 `messages.receive()`。

## 3. 双向通信与关闭

Channel 是全双工的，双方都可以读写：

- `closeWrite()`：关闭本端写方向，但仍可继续读取对端数据。
- `close()`：正常关闭整个业务通道。
- `abort(error)`：异常终止。
- `closed`：等待 Channel 生命周期结束。

发送成功只代表数据已被本地承载接受，不代表远端应用已经处理。需要业务确认时，应在 Protocol 中定义 ACK、请求 ID、超时和幂等语义。

## 4. 多业务并发

同一设备可以同时打开多个 Protocol，例如：

- `/app/session/1`：会话同步。
- `/app/file/1`：文件传输。
- `/app/tools/1`：工具调用。
- `/app/events/1`：事件流。

每条 Channel 独立读写和关闭。支持复用的 Transport 可以让它们共享一个 Connection；也可以使用独占连接或不同 Group 隔离。详见[连接策略](../advanced/routing.md)和[Channel 模型](../../overview/channel-model.md)。

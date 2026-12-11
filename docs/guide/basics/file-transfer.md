# 传输文件与二进制流

文件流直接使用原始 Channel，而不是把整个文件转换为 JSON/Base64 或单个大消息。业务可自行定义有界的文件元数据和接收确认协议。

完整的本机双端示例：先构建仓库，再运行 `node examples/file-transfer/index.mjs`。它传输 1 MiB 测试文件并检查反向确认与实际保存文件的 SHA-256。参见 [示例源码](https://github.com/gao-xiangyang/devicenet/tree/main/examples/file-transfer)。

下面是文件数据部分的示例。发送端、接收端应事先约定协议 `/app/file/1`，文件大小上限、元数据和保存位置。

发送端：

```js
import {createReadStream} from 'node:fs'
import {createHash} from 'node:crypto'
const hash = createHash('sha256')
let sent = 0
for await (const chunk of createReadStream(path, {highWaterMark: 64 * 1024})) {
  await channel.write(chunk)
  hash.update(chunk)
  sent += chunk.length
}
await channel.closeWrite()
console.log(sent, hash.digest('hex'))
```

接收端（示例假定 `file` 是由接收端安全创建的 FileHandle，文件大小和配额已确认）：

```js
import {createHash} from 'node:crypto'
const hash = createHash('sha256')
let received = 0
try {
  for (;;) {
    const chunk = await channel.read()
    if (chunk === null) break
    if (received + chunk.length > expectedSize) throw new Error('size limit')
    let offset = 0
    while (offset < chunk.length) {
      const {bytesWritten} = await file.write(chunk, offset, chunk.length - offset, null)
      if (bytesWritten === 0) throw new Error('short write')
      offset += bytesWritten
    }
    hash.update(chunk)
    received += chunk.length
  }
  if (received !== expectedSize) throw new Error('incomplete file')
} finally {
  await file.close()
}
const result = {received, sha256: hash.digest('hex')}
// 在反向流上按业务约定发送 result，然后 closeWrite。
```

这不是完整文件协议。真实应用还应约定有界元数据及确认帧、SHA-256 比较、超时、取消、临时文件清理和原子提交。文件名不能成为远端指定任意写路径的机制；同时限制总接收量。必须读取对端确认才能宣称传输完成。

如要一边发送文件一边聊天，使用不同的业务 Channel。支持多路复用的 Transport 可以在同一 Group 共享 Connection，也可以通过 dedicated 或其他 Group 隔离。具体见 [连接策略](../advanced/routing.md)。

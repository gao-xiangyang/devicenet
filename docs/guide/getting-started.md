# 五分钟快速开始

先完成第一次通信，再了解网络内部原理。只需要一台电脑、Node.js 和两个本地测试设备。

## 1. 安装

需要 Node.js **22.18.0+**。目前 npm 尚未发布，直接从公开仓库安装依赖并构建。

```bash
git clone https://github.com/gao-xiangyang/devicenet.git
cd devicenet
npm ci
npm run build
```

未来 npm 发布后将提供标准安装命令和公共包导入；在当前源码预览阶段不要使用尚未确认的 npm 包。

## 2. 运行第一个示例

```bash
node examples/quickstart/index.mjs
```

示例启动两个独立 Runtime，使用不同的临时身份、TCP 动态端口和目录，交换本机公开描述，并依据同进程可信引用显式授权。它不需要 mDNS、STUN、Relay 或账户平台。

成功时预期看到 A 发送消息、B 接收并回复、A 收到回复。完整示例会在结束时清理两个 Runtime 和临时目录。

## 3. 看懂业务代码

下面是该示例的业务核心。`startLocalDevice` 是示例自己的装配函数，不是 SDK 公共接口。

```js
const a = await startLocalDevice(/* A 的配置 */)
const b = await startLocalDevice(/* B 的配置 */)
// 先完成公开描述交换和双方信任

b.handle('/hello/1', async (channel) => {
  const messages = createMessageChannel(channel, textCodec)
  const request = await messages.receive()
  if (!request.done) await messages.send('Hello from B')
  await messages.closeWrite()
})

const channel = await a.openChannel(b.localIdentity.id, '/hello/1')
const messages = createMessageChannel(channel, textCodec)
await messages.send('Hello from A')
console.log(await messages.receive())
```

实际完整示例还包含授权、EOF、超时和资源清理。见 [示例源代码](https://github.com/gao-xiangyang/devicenet/tree/main/examples/quickstart)。文档中的代码片段用于解释，运行请使用完整文件。

- `handle()`：注册自己的业务协议。
- `openChannel()`：打开远端业务通道。
- `Channel.read/write`：原始字节流，可承载任何业务协议。
- `createMessageChannel`：可选消息分帧工具，便于发送独立文本或 JSON。

## 4. 下一步

想让两个独立进程或真实电脑通信？阅读 [双设备通信](examples/two-devices.md)。想在自己的应用发送消息或文件？阅读 [发送和接收数据](basics/communication.md) 和 [文件传输](basics/file-transfer.md)。

暂时不需要阅读 Provider 接口或源码架构。只有内置能力不满足需求时，再进入高级使用或扩展开发。

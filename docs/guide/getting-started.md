# 快速开始

DeviceNet 是面向 Node.js 应用的设备通信 SDK。普通应用只需了解如何启动设备、找到并信任对端、注册业务、打开通道和读写数据，不必先理解网络库内部实现。

> 当前为 0.1.0-alpha.1 源码开发预览。npm 包已完成打包与独立消费者验证配置，但尚未正式发布。以下是实际公共 API 的调用说明，并非已验收的独立示例脚本。可运行示例将在真实通信测试通过后加入仓库。

## 1. 安装与构建

需要 Node.js **22.18.0+**。

```bash
git clone https://github.com/gao-xiangyang/devicenet.git
cd devicenet
npm ci
npm run build
```

构建后的 ESM 入口位于 dist。正式 npm 发布后再使用经过验证的包导入方式。

## 2. 准备设备

每个设备运行独立 Runtime，使用不同的持久身份、数据目录与网络监听端口。首次联调可以在同一台电脑上使用 TCP loopback，不需要账户平台、STUN、TURN 或中继。

宿主使用 createDeviceNetwork 创建 Runtime，装配内置 DNManualDiscovery、DNLocalTrust 和 TCP，随后调用 start。DNLocalTrust 需先初始化。装配参数及公开 API 见 [创建设备](basics/devices.md)。

双方交换公开设备描述，核对完整 DeviceId 后添加并信任对方。发现不等于信任；本机信任也不代表对端已经授权。

## 3. 注册和访问业务

两端约定同一个业务协议名称，例如 /hello/1。以下是完成设备装配和双向授权后的调用片段，a 和 b 代表两个已启动的 Runtime。

```js
b.handle('/hello/1', async (channel) => {
  const messages = createMessageChannel(channel, textCodec)
  const request = await messages.receive()
  if (!request.done) await messages.send('Hello from B')
  await messages.closeWrite()
})

const channel = await a.openChannel(b.localIdentity.id, '/hello/1')
const messages = createMessageChannel(channel, textCodec)
try {
  await messages.send('Hello from A')
  await messages.closeWrite()
  const reply = await messages.receive()
  if (!reply.done) console.log(reply.value)
  while (!(await messages.receive()).done) { /* drain */ }
} finally {
  await channel.close()
}
```

createMessageChannel 和 textCodec 从 Core 公共入口导出。它们是可选的消息分帧辅助工具；使用原始 Channel 时，业务自行处理字节流边界。

- handle：注册可被远端访问的业务。
- openChannel：按需建立连接并打开业务通道。
- read/write：传输任意原始字节。
- closeWrite/close：结束写方向或整个通道。

退出应用时调用 Runtime 的 stop，清理网络资源。

## 4. 下一步

先阅读 [创建、发现和信任设备](basics/devices.md)、[发送和接收数据](basics/communication.md)、[文件传输](basics/file-transfer.md) 和 [Channel 模型](../overview/channel-model.md)。需要指定网络方式、连接优先级或公网配置时，再进入高级使用；只有内置能力无法满足需求时才需要实现 Provider。

Web Explorer 和其他完整示例将在实际测试并提交后补充运行说明。

# 快速开始

本指南带你完成第一次 DeviceNet 集成：运行两个设备、交换设备描述、建立双向信任、注册业务协议并打开 Channel。

## 1. 准备环境

- Node.js 22.18.0 或更高版本。
- Git。
- 两个独立的设备状态目录。两个 Runtime 不能共用同一个私钥文件。

当前 alpha 版本从源码运行：

```bash
git clone https://github.com/gao-xiangyang/devicenet.git
cd devicenet
npm ci
npm run build
```

## 2. 先运行 Explorer

Explorer 是一个完整的参考宿主，已经装配了 Manual、mDNS、Local Trust、TCP、WebRTC、Relay 和消息/文件示例协议。

在同一台电脑打开两个终端，分别启动两个设备进程：

```bash
# Build the example bundle once
npm run clean:examples
npm run build:examples

# Terminal A
node .examples-dist/examples/device-network-explorer/index.js --state=./data/device-a --web-port=18001 --network-port=19001 --advertise-host=127.0.0.1 --no-mdns

# Terminal B
node .examples-dist/examples/device-network-explorer/index.js --state=./data/device-b --web-port=18002 --network-port=19002 --advertise-host=127.0.0.1 --no-mdns
```

打开终端打印的两个本地地址。A 页面复制本机连接信息，在 B 页面添加；B 页面也执行一次，确保双方都持有对方的设备描述。然后在两端分别核对 DeviceId 并确认信任。进入消息页打开通道，即可双向发送数据。

这两个进程都运行在同一台电脑，所以示例使用 loopback 地址。跨机器时应发布实际可达的 LAN 地址，具体见 [Explorer 使用指南](https://github.com/gao-xiangyang/devicenet/blob/main/examples/device-network-explorer/README.md)。

## 3. 理解最小应用 API

宿主完成 Runtime 装配、启动、设备发现和双方信任后，业务模块只需要注册协议和打开 Channel：

```ts
// Device B: expose an application protocol
networkB.handle('/demo/echo/1', async (channel) => {
  for (;;) {
    const bytes = await channel.read()
    if (bytes === null) break
    await channel.write(bytes)
  }
  await channel.closeWrite()
})

// Device A: open the same protocol on Device B
const channel = await networkA.openChannel(deviceBId, '/demo/echo/1')
try {
  await channel.write(new TextEncoder().encode('hello'))
  await channel.closeWrite()

  const response: Uint8Array[] = []
  for (;;) {
    const bytes = await channel.read()
    if (bytes === null) break
    response.push(bytes)
  }
} finally {
  await channel.close()
}
```

这里的 `networkA`、`networkB` 是已经启动并完成双端授权的 Runtime。Channel 是字节流；如果业务需要消息边界，可以使用可选的 `createMessageChannel`。

## 4. Runtime 装配顺序

每台设备都要独立完成：

1. 准备持久身份存储。
2. 创建并初始化本地 Trust 存储。
3. 创建 Discovery 和 Transport Provider。
4. 将 Provider 注册到 Runtime。
5. 启动 Runtime。
6. 交换设备描述并建立本地信任。
7. 注册业务协议并打开 Channel。

设备装配的完整字段见[创建设备](basics/devices.md)。希望从代码而不是 Explorer 开始时，可直接阅读 [examples/device-network-explorer/runtime.ts](https://github.com/gao-xiangyang/devicenet/blob/main/examples/device-network-explorer/runtime.ts)，它展示了实际的宿主组合方式。

## 5. 接下来阅读

- [设备管理](basics/devices.md)：DeviceId、Endpoint、设备描述和 Trust。
- [通信](basics/communication.md)：原始字节流和消息 Codec。
- [文件传输](basics/file-transfer.md)：流式文件传输、大小限制和完整性校验。
- [Transport](advanced/transports.md)：TCP、WebRTC、Relay 与 mDNS。
- [连接策略](advanced/routing.md)：auto/shared/dedicated、Group 和路由。
- [扩展开发](extending/index.md)：接入自己的平台或网络。

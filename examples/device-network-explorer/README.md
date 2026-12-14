# Device Network Explorer

Device Network Explorer 是 DeviceNet 的参考宿主和本地集成工作台。每个 Node.js 进程代表一台设备，页面通过公开 DNRuntime API 展示设备发现、信任、连接、消息通道、文件通道和网络诊断。

## 1. 同一台电脑运行两台设备

分别打开三个终端。

Terminal 1 — Explorer A：

```bash
npm run clean:examples
npm run build:examples
node .examples-dist/examples/device-network-explorer/index.js --state=./data/explorer-a --web-port=18001 --network-port=19001 --advertise-host=127.0.0.1 --no-mdns
```

Terminal 2 — Explorer B：

```bash
node .examples-dist/examples/device-network-explorer/index.js --state=./data/explorer-b --web-port=18002 --network-port=19002 --advertise-host=127.0.0.1 --no-mdns
```

两个进程必须使用不同的 state 目录和端口。打开两个终端打印的本地 URL。

## 2. 第一次通信

1. 在 A 页面点击“分享本机”，复制 JSON 或紧凑连接码。
2. 在 B 页面选择“添加设备”，导入 A 的描述；在 A 页面也导入 B 的描述。
3. 分别核对完整 DeviceId / 公钥指纹，并在两端明确选择信任。
4. 选择 TCP，点击预连接，或直接打开消息通道。
5. 在消息页发送文本；在文件页发送文件；在通道和事件页观察底层状态。

添加设备描述和信任是两个不同的安全概念。Explorer 的导入操作会将描述中的公钥加入本机 Trust；只导入你确认可信的设备信息。

## 3. 局域网两台真实设备

在每台设备上分别启动 Explorer，并发布本机真实 LAN 地址：

```bash
npm run example:web -- --state=./data/device-a --network-host=0.0.0.0 --network-port=18888 --advertise-host=192.168.1.20
```

另一台设备使用自己的状态目录、端口和 LAN 地址。把对端的连接信息导入双方。确保系统防火墙允许 TCP 监听端口，并且双方地址可达。

`127.0.0.1` 只适用于同一台电脑上的多个进程；跨机器不能公告 loopback。若宿主绑定 `0.0.0.0`，必须通过 `--advertise-host` 显式指定远端可访问的地址。

## 4. 使用本地 Hub 自动发现和 WebRTC 信令

Hub 是可选的控制面服务，负责设备注册、在线目录广播和签名信令转发。业务消息和文件不会经过 Hub。

Terminal 1 — 启动本机测试 Hub：

```bash
npm run clean:examples
npm run build:examples
node .examples-dist/examples/device-network-hub/index.js --host=127.0.0.1 --port=18890
```

Terminal 2 / 3 — 分别启动 Explorer：

```bash
node .examples-dist/examples/device-network-explorer/index.js --state=./data/explorer-a --web-port=18001 --network-port=19001 --advertise-host=127.0.0.1 --no-mdns --hub=ws://127.0.0.1:18890
node .examples-dist/examples/device-network-explorer/index.js --state=./data/explorer-b --web-port=18002 --network-port=19002 --advertise-host=127.0.0.1 --no-mdns --hub=ws://127.0.0.1:18890
```

Hub 上线后，设备描述会自动交换，WebRTC Offer / Answer / ICE 信令会自动转发。Hub 发现的设备仍需要在双方本地确认 Trust。

**示例 Hub 只监听 loopback**，没有账户认证、TLS 终止或持久化，不能直接暴露到局域网或公网。远端测试设备需要访问 Hub 时，应在受控环境中使用 SSH 本地端口转发，例如：

```bash
ssh -L 18890:127.0.0.1:18890 user@hub-host
```

随后远端 Explorer 使用 `--hub=ws://127.0.0.1:18890`。

## 5. WebRTC、STUN 和 TURN

WebRTC 默认启用。没有 Hub 时，Explorer 会显示签名信令，允许两端手工交换 Offer / Answer。使用 Hub 时则自动转发。

- `--ice-server=<url>`：添加 STUN URL，可重复。
- `--turn=<url|username|credential>`：添加 TURN 配置，可重复。
- `--no-webrtc`：关闭 WebRTC。
- `--hub` 依赖 WebRTC 信令，因此不能与 `--no-webrtc` 同时使用。

TURN 凭据应由可信后端按需签发短期凭据。不要把长期共享密钥写入脚本、源码或公开日志。

## 6. Circuit Relay v2

`--relay=<multiaddr,...>` 可配置允许使用的 Relay multiaddr。设备必须能访问该 Relay，并获得有效预约。Explorer 使用 DeviceNet 内置 Relay 客户端；仓库不包含生产 Relay 服务端。

## 7. 命令行参数

| 参数 | 说明 | 默认值 |
| --- | --- | --- |
| `--state=<path>` | 本机持久状态目录 | `.device-network-explorer` |
| `--name=<name>` | 设备显示名称 | 当前用户名和主机名 |
| `--network-host=<host>` | Transport 监听地址 | `0.0.0.0` |
| `--network-port=<port>` | TCP 监听端口 | `18888` |
| `--advertise-host=<address>` | 对外公告地址，可重复 | 自动探测 |
| `--web-host=<host>` | Explorer HTTP 监听地址 | `127.0.0.1` |
| `--web-port=<port>` | Explorer HTTP 端口 | `18889` |
| `--hub=<ws-url>` | 测试 Hub 地址 | 不启用 |
| `--relay=<multiaddr,...>` | Relay 地址白名单 | 空 |
| `--ice-server=<url>` | STUN URL，可重复 | 无 |
| `--turn=<url|user|credential>` | TURN URL 和凭据，可重复 | 无 |
| `--no-mdns` | 关闭 mDNS | mDNS 默认开启 |
| `--no-webrtc` | 关闭 WebRTC | WebRTC 默认开启 |

Explorer Web UI 仅监听 loopback。远程访问 UI 应使用 SSH 隧道，不要将无认证的本地控制 API 暴露到网络。

## 8. 作为集成参考

- [Runtime 装配](runtime.ts)
- [HTTP 控制接口](http.ts)
- [消息协议](protocols/message.ts)
- [文件协议](protocols/file.ts)
- [页面结构](public/index.html)

Explorer 是参考宿主，不是 DeviceNet Core 的组成部分。你可以替换 UI、存储和平台服务，只保留公开 Runtime API。

# Device Network Test Hub

Device Network Hub 是 Explorer 使用的本地测试服务，提供设备注册、在线目录广播和端到端信令转发。它不承载业务 Channel，不做业务授权，也不决定设备是否可信。

## 1. 启动

```bash
npm run clean:examples
npm run build:examples
node .examples-dist/examples/device-network-hub/index.js --host=127.0.0.1 --port=18890
```

默认监听地址为 `ws://127.0.0.1:18890`。

- `GET /devices`：返回当前在线设备 ID。
- WebSocket `/` 或 `/ws`：接收设备注册、心跳和信令转发请求。

## 2. Explorer 接入

两个 Explorer 实例使用相同 Hub URL：

```bash
node .examples-dist/examples/device-network-explorer/index.js --state=./data/device-a --web-port=18001 --network-port=19001 --advertise-host=127.0.0.1 --no-mdns --hub=ws://127.0.0.1:18890
node .examples-dist/examples/device-network-explorer/index.js --state=./data/device-b --web-port=18002 --network-port=19002 --advertise-host=127.0.0.1 --no-mdns --hub=ws://127.0.0.1:18890
```

HubClient 会：

1. 使用设备身份签名注册当前设备描述。
2. 接收在线设备快照和后续增删变化。
3. 发送心跳并在连接断开后按退避策略重连。
4. 转发由端点签名的 WebRTC 信令。
5. 在目标设备离线或不可用时通知发送端。

Hub 只转发签名信令文本。接收端仍由 ManualSignalingExchange 验证签名、发送者、目标、有效期和重放；设备发现也不会自动授予本地 Trust。

## 3. 控制面与数据面

```text
Device A ── signed registration / signaling ──┐
                                              ├── Test Hub
Device B ── signed registration / signaling ──┘

Device A ═══════ DeviceNet business Channels ═══════ Device B
                 TCP / WebRTC / Relay
```

消息、文件和其他业务数据通过 DeviceNet 选中的 Transport 在设备之间传输，不经过 Hub。

## 4. 安全边界

这是本地集成测试服务，不是生产级设备目录或信令安全边界：

- 默认只绑定 loopback。
- 没有账户认证、组织授权或 TLS 终止。
- 在线状态和设备目录仅存于内存。
- 不提供多实例路由、生产级配额或持久化。
- 不承担 TURN 或 Circuit Relay 的数据转发职责。

不要把该服务暴露到局域网或公网。生产环境应使用经过认证的 WSS 服务，并复用应用已有的账户和设备授权系统。端点侧的 DeviceNet 身份验证和信令签名校验仍必须保留。

## 5. 代码入口

- `lib/client.ts`：HubClient 与 Discovery 生命周期。
- `lib/protocol.ts`：注册、心跳、目录和转发消息结构。
- `lib/registry.ts`：服务端在线会话和信令路由。
- `lib/websocket.ts`：测试服务使用的 WebSocket 帧实现。
- `lib/signaling.ts`：将 ManualSignalingExchange 接到 Hub。

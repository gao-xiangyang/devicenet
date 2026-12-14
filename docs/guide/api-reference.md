# API 参考

公共 TypeScript 类型定义和正式导出入口是 API 签名的唯一来源。文档站构建时会从公开入口生成 TypeDoc API Reference。

## 公共入口

| 入口 | 内容 |
| --- | --- |
| `src/index.ts` | `createDeviceNetwork`、`DNError`、Core contracts、Channel 和可选消息封装 |
| `src/builtins/index.ts` | 内置 Discovery、Trust、Transport、存储和 QR 工具 |
| `src/utilities/index.ts` | Signaling、QR 和其他辅助工具 |

源码链接：

- [Core 入口](https://github.com/gao-xiangyang/devicenet/blob/main/src/index.ts)
- [Built-in 入口](https://github.com/gao-xiangyang/devicenet/blob/main/src/builtins/index.ts)
- [Utilities 入口](https://github.com/gao-xiangyang/devicenet/blob/main/src/utilities/index.ts)
- [Public contracts](https://github.com/gao-xiangyang/devicenet/tree/main/src/contracts)

## 主要 API 分组

| 领域 | 常用接口 |
| --- | --- |
| Runtime | `createDeviceNetwork`、`start`、`stop`、`ready` |
| Device | `localIdentity`、`listDevices`、`getDevice`、`getDeviceState` |
| Discovery | `registerDiscovery`、`addDevice`、`removeDevice` |
| Trust | `registerTrust`、`trust`、`revokeTrust`、`revalidateTrust` |
| Transport | `registerTransport`、`connect`、`disconnect` |
| Channel | `handle`、`openChannel`、`getChannels` |
| Diagnostics | `getConnections`、`subscribe` |
| Message framing | `createMessageChannel`、`textCodec`、`jsonCodec` |

## API 稳定性边界

- `src/contracts` 和三个公开入口定义受支持的应用 API。
- `src/internal` 是内部实现，不是扩展接口。
- 不要依赖 Provider 的私有类、内部连接对象或未导出的辅助函数。
- Transport 的 `name` 是本机注册名，Endpoint 的 `transport` 是双方兼容的 wire type。
- `DNChannel` 是业务 API；`DNChannelIO` 是 Transport SPI 的 Duplex 类型别名。

npm 包正式发布后，应使用与包版本匹配的 API 文档。当前开发预览以仓库主分支的公开类型为准。

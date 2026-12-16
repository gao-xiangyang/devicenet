# 日志与诊断

DeviceNet 使用 debug 模块，默认不输出自身诊断日志。日志输出到 stderr，由宿主控制。CLI 的帮助、启动地址及启动失败提示仍然保留。

## 开关

Linux / macOS:

```bash
DEBUG='devicenet:*,-*:trace' npm run example:web
DEBUG='devicenet:transport:webrtc*' npm run example:web
```

PowerShell:

```powershell
$env:DEBUG = 'devicenet:core:*,devicenet:transport:webrtc*'
npm run example:web
Remove-Item Env:DEBUG
```

## 命名空间

普通 namespace 是 info，后缀 :trace 是详细 debug，:error 是错误诊断。三者均由 DEBUG 控制，不是独立的日志等级过滤器。

| 模块 | Namespace |
| --- | --- |
| Core | devicenet:core:runtime / identity / directory / provider / trust / connection / channel / protocol / message |
| Discovery | devicenet:discovery:manual / mdns |
| Transport | devicenet:transport:tcp / relay / webrtc |
| Trust | devicenet:trust:local |
| Signaling | devicenet:signaling:manual |
| Storage | devicenet:storage |
| Upgrade | devicenet:utility:upgrade |
| Examples | devicenet:example:explorer / explorer:http / hub:client / hub:registry |

每个模块使用 createLogger，按关键生命周期、失败、详细状态选择 info/error/debug。不得在 SDK 内调用 debug.enable 或 disable。不要逐数据块输出日志；不要输出私钥、token、SDP、完整信令、业务 payload 或任意异常对象。错误诊断优先记录 DNError code。设备 ID、协议名等诊断标识也可能涉及隐私，分享日志前应审查。

第三方 libp2p、werift 保留自身命名空间和日志机制。运行时开关不保证控制第三方日志。DNNetworkEvent 与 DNError 的行为不因日志开关变化。

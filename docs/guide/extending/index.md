# 扩展开发

只有内置能力不满足需求时，才需要实现自己的 Provider。扩展不需要修改 Core 源码。

| 你想实现什么 | 使用什么接口 |
| --- | --- |
| 对接 HTTP 设备目录、MQTT 或其他发现机制 | DNDiscoveryProvider |
| 使用自己的账户授权策略 | DNTrustProvider |
| 增加新的安全网络承载 | DNTransportProvider |
| 更换 WebRTC 信令交换媒介 | DNSignalingExchange（不是第四类 Provider） |
| 保存设备密钥、手工设备和信任记录 | DNIdentityStore、DNManualDeviceStore、DNTrustStore |

推荐先阅读 [快速开始](../getting-started.md) 和基础使用，再阅读需要的扩展接口。所有扩展使用同一个注册契约；内部类不是公开扩展入口。

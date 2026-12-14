# 扩展开发

DeviceNet 的扩展点围绕三类独立职责设计。只有内置能力无法满足应用环境时，才需要编写 Provider；扩展不需要修改 Core 源码。

| 你要接入什么 | 实现接口 | 典型例子 |
| --- | --- | --- |
| 设备目录、设备发现服务 | `DNDiscoveryProvider` | HTTP API、MQTT、企业资产目录 |
| 账户或组织授权规则 | `DNTrustProvider` | SSO、租户策略、设备合规状态 |
| 新的网络连接技术 | `DNTransportProvider` | SSH 隧道、专有安全网络、其他兼容承载 |
| WebRTC 动态信令交换 | `DNSignalingExchange` | 现有消息服务、WebSocket 信令 |
| 身份和授权记录存储 | Store contracts | 系统密钥仓库、数据库、企业密钥管理 |

`DNSignalingExchange` 和存储接口是 Provider 的依赖扩展，不是第四、第五类网络 Provider。

## 扩展前先判断

- 只是想接入设备目录？实现 Discovery，不需要改 Transport。
- 只是想让企业账号决定谁能通信？实现 Trust，不需要重写设备发现。
- 需要新的网络技术？实现 Transport，不要把业务协议放进 Provider。
- 只是需要交换 WebRTC Offer/Answer？接入 SignalingExchange，不需要增加一种 Transport。
- 需要更换私钥存储？实现 IdentityStore，不要让私钥进入 Discovery 或业务层。

## 推荐阅读顺序

1. [Discovery Provider](discovery.md)：设备描述、Endpoint 快照和来源管理。
2. [Trust Provider](trust.md)：授权决策聚合和撤销通知。
3. [Transport Provider](transport.md)：安全连接、双端准入和 DNChannelIO。
4. [信令与存储](signaling-storage.md)：信令交换和持久化契约。

所有外部实现都通过 `registerDiscovery`、`registerTrust`、`registerTransport` 注册，并使用相同的公共接口。

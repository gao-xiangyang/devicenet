# 能力与路线图

当前以公开仓库 0.1.0 开发预览为准。这里区分源码中已有实现、验证边界和未来扩展，不将之前内部工程的测试结果自动视为公开仓库的验收证据。

| 能力 | 当前源码状态与边界 |
| --- | --- |
| 设备身份 | Ed25519 密钥、DeviceId、公钥绑定、文件存储 |
| 设备发现 | Manual、mDNS；QR 是设备描述编码，不是独立网络 |
| 信任 | LocalTrust、可自定义 Trust；发现不会自动授权 |
| TCP | libp2p TCP、Noise、Yamux，支持共享和独占的连接模型 |
| Circuit Relay | 使用已配置的 Circuit Relay v2；外部预约生命周期仍需验证 |
| WebRTC | werift、手工签名信令、ICE 配置、单通道 dedicated；真实跨 NAT、TURN、路径诊断需验收 |
| 业务通信 | 原始双向 Channel，文本/JSON 消息封装是可选辅助工具 |
| 连接管理 | 指定 Provider、自动选路、Group、共享/独占、状态事件；已知并发及短期授权边界仍需回归 |
| 外部扩展 | Discovery、Trust、Transport 三类 Provider，信令和存储是按需注入的辅助接口 |

## 适配部署方式

- 同机开发：两个独立 Runtime，loopback TCP。
- 局域网：Manual 或 mDNS，双方显式授权，实际局域网地址。
- 跨网络：WebRTC 手工信令或已配置的 Circuit Relay。STUN/TURN/Relay 服务不由 SDK 提供。
- 企业或账户平台：自定义 HTTP Discovery + 平台 Trust，按需增加定向信令交换。

## 路线图

近期：完善安全负向测试、真实多机/跨 NAT 验收、npm 发布和文档。Web Explorer 综合通信工作台由维护者完善后加入；其他示例须真实测试通过后才提交。

后续：按实际需求增加 MQTT 发现及信令适配、企业账户集成、其他成熟网络传输和运行环境适配。它们不是本期承诺。保持三类 Provider 和字节流契约，不提前建设统一 NAT 框架或上层业务协议栈。

当前只建议开发者试用和受控环境联调。公开源码并不意味着生产就绪，详见 [测试与验收](../contributing/testing.md)。

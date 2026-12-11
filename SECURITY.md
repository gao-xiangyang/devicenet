# Security Policy

DeviceNet 当前处于 0.x 开发预览阶段，尚未承诺生产环境安全支持周期。

如发现身份冒用、授权绕过、信令重放、加密会话绑定或资源耗尽等安全问题，请优先使用 GitHub 的私密漏洞报告（若仓库已开启）；否则先联系仓库维护者取得私密报告渠道。不要在公开 Issue 中发送私钥、账户令牌、TURN 凭据、真实信令或可直接用于攻击的复现数据。

报告建议包含：受影响版本、最小复现场景、预期与实际行为、安全影响和适当的脱敏诊断。维护者应在修复前限制敏感细节的公开范围。

DeviceNet 的发现结果不等于信任，Transport 必须完成实际安全会话中的身份绑定，Trust 不代替密码学认证。不要将实验性 upgradeDuplex 当作无需前置认证的完整安全传输实现。详见 [Transport 扩展指南](docs/guide/extending/transport.md) 和 [安全验收](docs/contributing/testing.md)。

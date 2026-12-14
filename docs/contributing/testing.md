# 测试与验收

公共仓库初始提交不含旧内部测试和 Explorer。恢复并适配测试时，以公开源码与当前 npm 入口为准，不直接复用旧测试数量作为验收声明。

## 自动化测试分层

| 层级 | 必须验证的能力 |
| --- | --- |
| 单元测试 | 身份、目录、Endpoint 验证、授权聚合、资源限制、分帧与 EOF |
| Core 集成 | 多 Runtime、Provider 生命周期、共享和独占、取消、组路由、并发槽位、Channel 与 Connection 生命周期隔离 |
| 独立 Transport | 不加载 libp2p/werift 的外部实现仍可使用 Core |
| Channel Binding 契约 | 独占直连、Stream 适配、DataChannel 适配、帧复用适配均通过同一 Channel 行为测试 | 
| 真实网络集成 | TCP Noise/Yamux、Relay、WebRTC DTLS/SCTP、实际消息和文件传输 |
| 示例（后续加入） | 从构建产物入口实际运行，验证预期行为后才提交；当前文档发布不依赖尚未提交的示例 |
| 发布测试 | npm pack 后全新项目安装、类型检查、公共入口运行 |

测试替身可用于 Core 逻辑，但不可证明真实 Noise、DTLS、ICE、Relay 或 mDNS 成功。环境跳过必须由独立环境检测证明，不可把业务失败直接当作 skip。公开仓库测试恢复后配置统一 npm test 脚本和 CI。

## 真实双端验收

| 场景 | 通过条件 |
| --- | --- |
| 双端身份与授权 | 正向连接；错误公钥、Noise/DTLS 指纹不匹配、撤销时正确拒绝 |
| 消息 | 两端主动发送文本、JSON、任意二进制，连续消息顺序无误 |
| 文件 | 100 MiB 分块流式传输，字节数与两端 SHA-256 一致，并验证反向确认及半关闭 |
| 并发 | 多 Channel 共享相同实际承载；dedicated 和不同 Group 隔离；单条 Channel 关闭不影响同连接其他 Channel |
| 异常 | 取消、断线、慢速接收、资源限制、Provider 停止与重新注册 |
| 局域网 | 两台机器、mDNS、地址变化、重启后重新发现 |
| WebRTC 多通道 | 一个 PeerConnection 上建立多个 DataChannel；后续 Channel 不重新执行初始 SDP/ICE/DTLS；双方主动开通道；连接级身份认证只做一次、通道级准入逐条执行 | 
| 公网 | 不同 NAT 下真实 ICE、STUN/TURN、Relay 预约续期/失效/恢复；报告选中路径 |
| Web Explorer | 真正运行浏览器脚本、双端主动消息、文件、信令和错误提示 |
| 运行环境 | 所承诺的 Node/OS 版本矩阵；Electron 或特殊架构另行实际验证 |

## 当前已知重点

- 并发竞争最后一个 Channel 槽位及短期授权到期行为仍应纳入正式回归。
- WebRTC 真实 selected ICE pair、同一 PeerConnection 多 DataChannel、以及 Relay 公网预约生命周期需完整验证。当前 WebRTC Provider 仍是单通道独占实现，不能把目标能力写成已通过。
- upgradeDuplex 的前置安全条件及实际会话绑定仍有安全边界；不要把调用测试等同于独立安全实现。
- Explorer 在当前公开源码缺失，旧页面的交互和远端文件确认问题需要在移入时修复。
- 当前 0.x 仅开发预览；以上未验证事项不得改写为已通过。

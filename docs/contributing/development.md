# 参与项目与本地开发

DeviceNet 采用 MIT 协议。使用、扩展 SDK 不需要参与维护 Core；只有修改源码、修复问题或贡献内置实现时才需要阅读本节。

## 开发环境

Node.js >= 22.18.0（以 package.json engines 为准），npm、Git、TypeScript。当前独立仓库使用 ESM/NodeNext。

```bash
git clone https://github.com/gao-xiangyang/devicenet.git
cd devicenet
npm ci
npm run typecheck
npm run build
```

公开仓库初始提交未包含完整测试集，尚无 npm test 脚本；不能以旧内部仓库的通过数代替当前公开仓库测试结果。入门示例加入后可运行 `node examples/quickstart/index.mjs`。

## 工程结构

```text
src/
  index.ts                 # 公共 Core 入口
  contracts/               # 公共类型与契约
  internal/                # 运行时与资源管理实现
  builtins/
    discovery/             # 手工、mDNS
    trust/                 # LocalTrust
    transport/libp2p/      # TCP、Relay
    transport/webrtc/      # WebRTC
    stores.ts
  utilities/               # QR、信令、实验性升级工具
examples/                  # 应用和适配示例
  quickstart/
  file-transfer/
  extending/
docs/                      # 唯一人工文档源
website/                   # Docusaurus 站点工程
```

## 提交贡献

先在 Issue 描述问题、影响和最小复现。较大的公共契约或安全语义变更应先讨论。创建独立分支，尽量保持一个 PR 解决一个问题。代码、测试、TSDoc 与受影响的使用文档同 PR 更新。

PR 描述包含：改动动机、公共契约变化、真实测试命令和结果、未验证范围。不要为了兼容未发布的旧内部路径重复导出，不要引入新的 Manager 或通用 NAT 模块来替代简单修复。安全漏洞通过 SECURITY.md 指定的方式私密报告。

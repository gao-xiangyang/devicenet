# Contributing to DeviceNet

感谢参与 DeviceNet。普通使用者请先阅读 [快速开始](docs/guide/getting-started.md)；自定义 Provider 不需要修改 Core，请阅读 [扩展开发](docs/guide/extending/index.md)。

修改源码、文档、示例或提交 PR 前，请阅读：

- [开发环境和贡献流程](docs/contributing/development.md)
- [内部架构及不变量](docs/contributing/architecture.md)
- [测试和安全验收](docs/contributing/testing.md)
- [文档维护](docs/contributing/documentation.md)
- [npm 与版本发布](docs/contributing/release.md)

代码行为、对应测试和使用文档应尽可能在同一 PR 修改。不要将具体网络库依赖带入 Core，不要把调试能力或上层业务协议塞进公共契约。新增或改变公共 API、安全语义、连接策略应先说明必要性并进行维护者评审。

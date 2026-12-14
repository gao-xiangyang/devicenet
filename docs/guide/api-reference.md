# API 参考入口

使用指南介绍具体任务；公共 TypeScript 类型定义是签名的唯一来源。文档站构建时使用 TypeDoc 自动生成 API Reference，见侧边栏的“API（自动生成）”。GitHub 源码浏览可以直接阅读公共入口：

- [Core 入口](https://github.com/gao-xiangyang/devicenet/blob/main/src/index.ts)：createDeviceNetwork、NetworkError、Channel 与其他公开契约、可选消息封装。
- [内置入口](https://github.com/gao-xiangyang/devicenet/blob/main/src/builtins/index.ts)：内置 Provider 与存储。
- [辅助工具入口](https://github.com/gao-xiangyang/devicenet/blob/main/src/utilities/index.ts)：信令、QR、实验性 upgradeDuplex。

`src/internal/` 不是受支持的应用扩展 API。自动生成文档也不应将可达的内部实现误认为公共稳定 API。npm 包配置已使用构建后的 dist 作为公开 ESM 入口，但包尚未正式发布。Channel 的公开契约与底层 Binding 的关系见[Channel 模型](../overview/channel-model.md)。

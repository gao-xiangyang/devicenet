# 文档维护与网站部署

DeviceNet 文档按读者任务组织，仓库中的 Markdown 是内容维护来源，网站只负责导航、搜索和渲染。

## 文档分层

| 目录 | 读者 | 内容 |
| --- | --- | --- |
| `docs/overview` | 技术决策者、架构师、初次了解项目的开发者 | 项目定位、能力、组网和架构 |
| `docs/guide` | 应用开发者、平台集成者、Provider 作者 | 快速开始、基础使用、高级配置和扩展开发 |
| `docs/contributing` | 源码贡献者和维护者 | 开发环境、内部架构、测试、文档与发布 |
| `examples` | 希望运行或参考完整宿主的开发者 | Explorer、Hub 和业务协议示例 |
| `src/contracts` 与公开入口 TSDoc | API 使用者 | TypeDoc 自动生成的 API Reference |

## 本地预览和构建

在仓库根目录：

```bash
npm ci
npm --prefix website install
npm --prefix website run start
```

构建生产站点：

```bash
npm --prefix website run build
npm --prefix website run serve
```

站点使用 Docusaurus，API Reference 由 TypeDoc 集成生成。Mermaid 用于可维护的时序图和流程图；稳定的高层架构图以 SVG 存放在 `docs/overview/images`，并在 README 和文档中复用。

## 更新规则

| 变更 | 应同步维护 |
| --- | --- |
| 新增或修改公共 API | 公共类型/TSDoc、对应使用指南和可运行示例 |
| Provider 行为或协议变化 | 能力说明、Transport/扩展指南、安全边界和测试 |
| 连接策略或 Channel 语义变化 | 架构、Channel 模型、Routing 指南和集成用例 |
| 新增内置能力 | README、能力表、快速开始或高级指南 |
| 示例命令和参数变化 | 对应 examples README 和快速开始 |
| 发布版本 | CHANGELOG、Git tag、npm 包和版本匹配的文档 |

文档应以任务为中心：先说明读者要完成什么，再给出前置条件、最小调用、关键参数、失败处理和下一步链接。不要让普通用户先理解 Core 内部类；内部实现细节放在 Contributing。

## 图表规则

- 优先用 Mermaid 表达时序、流程和决策，便于随源码一起审查。
- 架构图使用简单英文标签，强调职责边界和数据流，不制作宣传海报。
- 图必须有文字说明；不要只靠图传递安全语义。
- 图中的可选服务应明确标为 optional，不能把部署方设施画成 SDK 内置能力。

## GitHub Pages

文档站地址为 `https://gao-xiangyang.github.io/devicenet/`。`.github/workflows/docs.yml` 会在 PR 上构建校验，并在 main 更新后构建和部署 Pages。部署后应检查首页、导航、代码块、Mermaid、SVG 和 API Reference。

Explorer 是本地 Node.js 应用，不能部署到 GitHub Pages；Pages 只托管静态文档。

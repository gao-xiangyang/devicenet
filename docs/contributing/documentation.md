# 文档维护与网站部署

文档面向三类读者：Overview（产品/架构选型）、Guide（应用与扩展开发者）、Contributing（源码贡献者）。普通用户先了解第一次通信的调用路径，不需要先学习 Provider 或内部类。

## 唯一内容来源

- `docs/overview`：项目目的、能力、场景和架构概览。
- `docs/guide`：快速开始、基础使用、高级使用、扩展开发、API。实际可运行的示例验收通过后再增加示例栏目。
- `docs/contributing`：开发、内部结构、不变量、测试、文档、发布。
- `examples/`（后续加入）：真实可运行的示例。新增示例必须附实际运行测试；未通过测试的独立示例不进入仓库。文档可保留说明性的 API 调用片段，但应明确其前置条件。
- `src/` 公共类型与 TSDoc：TypeDoc 的输入。生成文件在 `docs/guide/api/`，不人工编辑或提交。
- `website/`：站点配置和首页；读取根目录 docs，不另建人工文档副本。

## 本地预览

在仓库根目录运行：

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

`website/` 使用 Docusaurus 和 TypeDoc 的 Docusaurus 集成插件。TypeDoc 从 `src/index.ts`、`src/builtins/index.ts`、`src/utilities/index.ts` 生成 API Markdown。Mermaid 图随 Markdown 渲染。当前首次引入站点，需要在能访问 npm 的开发环境生成并提交 website/package-lock.json，验证 API 生成与完整网站构建；之后使用 npm ci 固化依赖。

## GitHub Pages

计划站点地址 `https://gao-xiangyang.github.io/devicenet/`。站点配置已使用对应 url/baseUrl。

1. 审核并合并文档工程到 main。
2. 在 GitHub 仓库 Settings → Pages 将 Source 设为 GitHub Actions。
3. `docs.yml` 负责 PR 构建校验；合并到 main 或在 main 上手动执行 Documentation 工作流时自动构建并部署 Pages。首次成功运行后再对外宣传站点地址。
4. 审核构建日志、首页、三套导航、代码块、Mermaid、API 和源码链接。

不要把 Explorer 放到 Pages 运行：Pages 只能托管静态站点。

## 更新规则

| 变更 | 同步维护 |
| --- | --- |
| 新增/修改公共 API | 类型及 TSDoc、使用指南、实际示例和测试 |
| Provider 行为、协议或配置改变 | 高级/扩展指南、安全说明、回归用例 |
| 内部实现改变 | 贡献者架构或决策，不给普通教程增加无关内容 |
| 能力/验收状态改变 | Overview 能力表、README、已知限制 |
| 发布 | tag、CHANGELOG、npm 包及匹配版本的文档 |

0.x 初期通过 Git tag 保留文档快照，不为每个 Alpha 复制网站。网站应标注它面向开发预览还是已发布版本；稳定版多版本维护出现真实需求后再启用 Docusaurus versioning。文档、示例、源码同一个 PR 提交。

参考：[Docusaurus 部署](https://docusaurus.io/docs/deployment)、[TypeDoc](https://typedoc.org/)、[Docusaurus TypeDoc 集成](https://typedoc-plugin-markdown.org/plugins/docusaurus/quick-start)。

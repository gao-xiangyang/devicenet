# npm 发布与版本管理

DeviceNet 使用一个 ESM npm 包、一套 SDK 版本号和一份不可变的发布 TGZ。GitHub Release 和 npm Registry 不是两套独立构建：它们使用同一个经过验收的包。

当前是 0.x 开发预览。首次版本计划为 0.1.0-alpha.1；在真实验收、npm 名称归属确认及维护者批准之前，不创建正式发布标签、不上传 npm。

## 包与公共入口

| 入口 | 用途 |
| --- | --- |
| devicenet | Core、公开类型、错误和消息工具 |
| devicenet/builtins | 内置 Provider 和本地存储 |
| devicenet/utilities | 信令、QR 及辅助工具 |

以上包名是计划使用的名称，最终须确认 Registry 权限。若名称不可用，应先确定自己的 npm scope，并同步修改 package.json、锁文件与对外导入说明。

继续使用 TypeScript tsc；不额外引入 bundler，不合并第三方库，也不在本期拆分 npm 包。Node.js 最低版本以 engines 为准（当前 22.18.0）。只承诺 ESM，CommonJS 和浏览器运行时不在当前范围内。

```text
devicenet-0.1.0-alpha.1.tgz
└── package/
    ├── package.json
    ├── README.md
    ├── README.zh-CN.md (如果已存在)
    ├── LICENSE
    ├── CHANGELOG.md
    └── dist/
        ├── index.js / index.d.ts
        ├── contracts/
        ├── internal/
        ├── builtins/
        └── utilities/
```

dist 必须包含内部运行依赖的编译文件；exports 只公开上述三个入口。源码、Examples、测试、文档网站、node_modules、凭据和开发数据不进入 npm 包。第三方依赖由 npm 安装。当前根入口不加载具体网络库，但安装仍包含内置 Provider 的依赖。

## 版本规则

package.json 的 version 是 SDK 版本的唯一来源，package-lock.json 随版本更新。

- 0.x：开发阶段。兼容修复递增 patch，功能或不兼容变更递增 minor，并在 CHANGELOG 明确标注不兼容改动。
- 1.x 起：遵循 SemVer 公共 API 兼容承诺。破坏性变更递增 major，兼容功能递增 minor，兼容修复递增 patch。
- 首次预览采用 0.1.0-alpha.1，后续可以递增 alpha 编号；不要求每次都经历 alpha、beta、rc。
- 预发布使用 npm dist-tag next，普通版本使用 latest。首次普通发布时同时调整 publishConfig.tag；发布命令仍显式指定 tag。
- Git Tag 使用 v 加 version（例如 v0.1.0-alpha.1）。GitHub Release、npm 版本、包内版本必须完全一致。

SDK 版本不等于网络协议版本。TransportType 与内置握手协议表示线协议兼容范围；ProtocolId 表示上层业务协议语义。仅增加 Discovery 或修复兼容问题时，无需强制远端升级。任何不兼容的线协议变化都需明确新的兼容标识，并实际测试跨版本互通。DeviceNet 不额外建立一个全局版本协商中心。

CHANGELOG.md 记录 Added、Changed、Fixed、Breaking changes 及 Known limitations。已发布的版本与 Git Tag 不覆盖或移动；修复后发布新版本。

## 本地打包与验收

在干净的版本提交中执行：

```bash
npm ci
npm run typecheck
npm run pack
npm run verify:package
```

pack 会清理旧 dist、构建一次、生成真实 npm pack TGZ，并检查包内白名单和三个公共入口，生成 release/pack.json 与 SHA256SUMS.txt。verify:package 检查摘要一致性，将该 TGZ 安装到仓库外临时项目，检查安装版本、类型声明（与项目一致使用 strict、skipLibCheck）、入口隔离，并执行 TCP 实际通信测试，包括本地 Trust、单向授权拒绝、错误公钥、双端消息和共享连接。所有产物目录都被 Git 忽略。

这些测试仅是包级 smoke test，不取代 Core 全量回归、安全测试、跨网络测试或生产验收。完整测试集恢复后必须纳入 SDK CI；发布前另行核验 [测试与验收](testing.md) 所要求的范围。真实可运行 Examples 在完成对应测试后再提交。

首次发布前至少满足：独立安装与包测试通过、关键安全拒绝路径和生命周期通过、发布说明明确未验收范围、包名及账号权限确认。没有这些证据时，不发布。

## 首次发布：维护者人工操作

首先确认 npm 官方 Registry 中计划名称及归属（404 不能保证名称可注册）：

```bash
npm view devicenet --registry=https://registry.npmjs.org/
npm login --registry=https://registry.npmjs.org/
npm whoami --registry=https://registry.npmjs.org/
```

后续更新版本时使用 npm version 0.1.0-alpha.2 --no-git-tag-version，然后同步更新 CHANGELOG（正式版本日期、实际功能与限制）及版本说明并提交。第一次候选版本已计划为 alpha.1，无需重复修改版本号。

从通过验收且已合并到 main 的精确提交执行构建打包。保留 release/ 下的 TGZ、pack.json 与 SHA256SUMS.txt，不要再独立构建另一份发布包。

通过验收后，维护者创建并推送版本标签（不要移动已公开的 Tag）：

```bash
git tag -a v0.1.0-alpha.1 -m "DeviceNet v0.1.0-alpha.1"
git push origin v0.1.0-alpha.1
```

在 GitHub 创建 Draft Release，标记 Pre-release，上传 release/ 中该 TGZ、SHA256SUMS.txt 和 pack.json。源码 zip 和 tar.gz 由 GitHub 自动生成，无需额外复制。

然后在可信维护者机器上使用交互式身份验证和 2FA，发布同一份 TGZ（确认包名、摘要、tag 和版本）：

```bash
npm publish ./release/devicenet-0.1.0-alpha.1.tgz \
  --ignore-scripts --access public --tag next --registry=https://registry.npmjs.org/
```

不得直接在源码目录执行 npm publish（prepublishOnly 会阻止这种操作）。安装依赖可以使用国内镜像，发布和发布结果校验必须使用官方 Registry。

```bash
npm view devicenet@0.1.0-alpha.1 dist.integrity --registry=https://registry.npmjs.org/
npm dist-tag ls devicenet --registry=https://registry.npmjs.org/
```

核对 npm dist.integrity 与 pack.json 中 integrity 一致，确认 dist-tag next 指向正确版本。再更新 GitHub Draft Release 发布说明和实际 npm 安装命令，并公开 Release。不要把尚未上传的版本写成已经公开。

## 自动化工作流

- ci.yml：SDK 变更进行类型检查、打包、独立消费者安装和 TCP smoke test。当前使用已有自建 Runner；外部 fork PR 不允许在该持久化内网 Runner 上执行。
- docs.yml：独立的文档站构建与部署，不作为 npm 发布的前置条件。
- release.yml：显式选择与 package.json 完全匹配的 Git Tag 执行，检查提交属于 main，构建和验收后创建 GitHub Draft Release，并上传同一个 TGZ 和摘要。不执行 npm publish，不公开 Release。
- publish.yml：在 `release` Environment 审批后下载 Draft Release 中的同一个 TGZ，校验 SHA-256、版本和 Tag，使用 `NPM_TOKEN` 发布到官方 Registry，核对 npm integrity 和 dist-tag，最后公开对应的 GitHub Release。

启用 release.yml 前，需要配置独立的可信 self-hosted Runner（标签 devicenet-release、Node 工具链、GitHub CLI gh）及 release Environment 的审批和 Tag/分支保护。不要把发布凭据放进执行外部 PR 的持久化 Runner。当前文档工作流的外部 PR 风险也应另行收敛。

从维护者机器启动指定 Tag 工作流（需要 gh 登录）：

```bash
gh workflow run release.yml --ref v0.1.0-alpha.1
```

该工作流不依赖 Actions Artifact 存储。Draft Release 直接承载经过测试的 TGZ。第一次也可以完全在可信维护者机器上构建并手工创建 Draft，不必等待独立 Runner。

publish.yml 需要在 GitHub `release` Environment 中配置 `NPM_TOKEN` Secret。Token 只用于受保护的发布工作流，不能放进仓库文件，也不能用于 CI 或外部 PR。npm 账号应启用 2FA，Token 仅授予当前包的发布权限。

从维护者机器启动 npm 发布工作流：

```bash
gh workflow run publish.yml \
  -f tag=v0.1.0-alpha.1 \
  -f dist_tag=next
```

工作流会拒绝已经存在的 npm 版本。发布成功后，它会比较 npm Registry 的 `dist.integrity` 与 `release/pack.json`，再把同一个 GitHub Draft Release 改为公开。稳定版使用 `dist_tag=latest`，并在版本号中去掉预发布标识。

Trusted Publishing 可以作为后续凭据方案。启用时使用 GitHub-hosted Runner、`id-token: write`、受保护的 release Environment，并在 npm 侧登记精确的仓库、工作流和环境。当前 `release.yml` 的 self-hosted Runner 继续承担构建与 Draft 准备，`publish.yml` 的 NPM_TOKEN 方案承担首轮发布。

## 失败恢复

| 失败 | 处理 |
| --- | --- |
| 构建、测试或包检查失败 | 停止，不创建公开发布 |
| Draft 已存在或上传不完整 | 核对原始版本、Tag、TGZ 与摘要，使用原产物补齐；禁止覆盖 |
| npm 上传失败 | 保留 Draft，查明原因后重试同一 TGZ |
| npm 版本已存在 | 校验 Registry integrity，完全相同才继续，否则停止并排查 |
| npm 已发布、GitHub 尚未公开 | 使用原 Draft 与同一 TGZ 补完 Release |
| 已发布版本有问题 | 发布新修复版本，必要时 deprecate；不覆盖历史产物 |

文档网站先使用当前开发分支文档，通过 Git Tag 保留版本快照。等出现稳定版长期维护需求，再增加 Docusaurus 多版本文档。

参考：[SemVer](https://semver.org/) · [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) · [npm Staged Publishing](https://docs.npmjs.com/staged-publishing/) · [GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)。

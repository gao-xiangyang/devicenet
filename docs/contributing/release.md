# npm 发布与版本维护

当前 `devicenet` 是 GitHub 公开的 0.1.0 开发预览工程；package.json 仍有 private: true，main/types/exports 指向 TypeScript 源码。此状态不适合正式 npm 消费者。

## 发布前完成

1. 确认 npm `devicenet` 包名归属或决定 scoped 包名，不得误用他人已有包。
2. 按现有 build 脚本生成 `dist` JavaScript 与 `.d.ts`，将公共入口映射到构建产物。不要向使用者暴露内部路径。
3. 检查直接依赖、传递依赖、许可证、Node 版本和 lockfile。构建配置与 package.json 一致。
4. 明确 `files`，包含 dist、README、LICENSE 等所需内容，不包含私钥、数据目录、开发环境凭据或测试临时文件。
5. 恢复并验证公开仓库自动化测试，完成已知高优先级安全修复及 Alpha 的验收边界。

目标 exports 示意（发布工程尚未修改）：

```json
{
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {"types": "./dist/index.d.ts", "import": "./dist/index.js"},
    "./builtins": {"types": "./dist/builtins/index.d.ts", "import": "./dist/builtins/index.js"},
    "./utilities": {"types": "./dist/utilities/index.d.ts", "import": "./dist/utilities/index.js"}
  },
  "files": ["dist", "README.md", "LICENSE"]
}
```

这是部分目标配置，不是直接替换现有 package.json 的完整文件。真正发布时再去除 private。

## 安装验收

在维护者机器执行 typecheck、build、测试及 npm pack --dry-run，再 npm pack。使用新建独立项目安装实际生成的 tgz，验证三类公共入口、类型声明、quickstart 真实通信和不加载具体网络库的 Core 路径。仅检查源码或 build 不足以证明包可用。

## 正式发布流程

建议首次技术预览使用 SemVer 预发布版本；每次发布生成 tag、CHANGELOG、GitHub Release、匹配的文档。仅在明确批准发布、完成 npm 项目归属及 Trusted Publishing 配置后发布。GitHub Actions 优先使用 npm 官方 OIDC Trusted Publishing，不在仓库存储长期 Token。发布工作流不在本次文档工程中执行或启用。

对外承诺的环境和网络能力必须来自对应验收，而不是测试总数。

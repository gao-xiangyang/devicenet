# 实现 TrustProvider

Trust 在 Transport 已认证对端身份后决定是否允许通信。它不代替密码学认证，也不能因为设备在目录里就自动授权。

```ts
interface TrustProvider {
  readonly name: string
  authorize(peer: DeviceIdentity, context: TrustContext): TrustDecision | Promise<TrustDecision>
  onChanged?(listener: (deviceId?: DeviceId) => void): Dispose
}
```

| 决策 | 含义 |
| --- | --- |
| allow（可选 expiresAt） | 该策略有效授权 |
| deny | 明确拒绝 |
| unknown | 策略适用但当前无法可靠确定授权 |
| not-applicable | 该策略确实不适用 |

Core 聚合策略：适用 deny/unknown 优先拒绝，至少需要一个有效 allow。全部 not-applicable 不能放行。平台必选策略不得因接口失败、登录退出或不在发现列表中变成 not-applicable 以绕过限制。

Context 提供方向、兼容 transportType、本地 providerName、group、来源及取消信号。对端公开公钥必须与可信授权记录匹配。

## 平台授权快照示例

`examples/extending/platform-trust.ts` 是一个保守的全域平台 Trust 示例，宿主从已经验证的授权 API 获取快照，再调用 replace。无记录明确拒绝；快照失效返回 unknown；公钥不匹配拒绝。`onChanged` 在授权语义变化时通知 Core。示例不从 Discovery 记录推导授权。

```ts
const trust = new PlatformTrustProvider()
trust.replace(verifiedGrants)
network.registerTrust(trust)
// 后台授权改变后，提交新的可信快照。
trust.replace(nextVerifiedGrants)
```

当前公共 TrustProvider 没有 start/stop 接口。初始化、HTTP 同步、账户切换与清理由宿主管理。账户退出应先让策略失效并触发复核，不能简单注销强制策略导致其他策略放行。

授权期限是 Unix 毫秒时间戳。到期、撤销和正常续期需要分别测试；当前短期授权生命周期仍有待回归，生产强制授权方案应先完成安全验收。

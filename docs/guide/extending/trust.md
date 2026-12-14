# 实现 DNTrustProvider

Trust 在 Transport 已认证实际对端身份后，决定本机是否允许建立或继续使用连接。它不代替密码学认证，也不能因为设备出现在目录里就自动授权。

## 1. 接口

```ts
interface DNTrustProvider {
  readonly name: string
  authorize(peer: DNDeviceIdentity, context: DNTrustContext): DNTrustDecision | Promise<DNTrustDecision>
  onChanged?(listener: (deviceId?: DeviceId) => void): Dispose
}
```

Context 包含连接建立方向、兼容 Transport type、本机 Provider name、Group、发现来源和取消信号。授权判断必须以已认证的 `peer.id` 与 `peer.publicKey` 为依据。

## 2. 决策语义

| 决策 | 含义 | 聚合效果 |
| --- | --- | --- |
| `allow` | 当前策略明确允许，可带 `expiresAt` | 至少需要一个有效 allow |
| `deny` | 当前策略明确拒绝 | 拒绝 |
| `unknown` | 策略适用，但无法可靠判断 | 拒绝 |
| `not-applicable` | 该策略确实不适用于当前连接 | 不单独授予权限 |

Core 不采用“任意一个策略允许就放行”的简单 OR 逻辑。适用的 deny 或 unknown 会阻止连接；全部 not-applicable 也不会自动放行。平台强制策略不能因为接口失败、退出登录或设备暂时不在发现列表中而变成 not-applicable。

## 3. 接入企业账户授权

一个常见实现流程：

1. 宿主使用当前账户从可信授权 API 获取可访问设备的 DeviceId、公钥和授权期限。
2. 将服务端结果保存在有明确租期的授权快照中。
3. `authorize(peer, context)` 比较实际认证公钥与平台记录。
4. 管理范围内没有授权记录时明确 deny；服务暂时不可用且无法确认时返回 unknown。
5. 授权变更、过期或撤销时，通过 `onChanged` 通知 Core 重新验证相关连接。

不要根据设备名称、IP、mDNS 来源或“同一账户登录”直接授权。授权 API 返回的公钥必须与实际 Transport 认证的公钥匹配。

## 4. 注册与生命周期

```ts
const registration = network.registerTrust(enterpriseTrust)
await registration.ready
```

`DNTrustProvider` 没有独立的 start/stop 方法。HTTP 同步、账户切换、缓存和后台刷新由宿主管理；注销 Provider 前，应先明确处理已有连接的复核和撤销语义。

## 5. 验收要点

- 正确公钥、错误公钥和 DeviceId 不匹配。
- allow、deny、unknown、not-applicable 的组合。
- 授权过期、正常续期和显式撤销。
- API 超时、账户退出和授权服务不可用。
- 已建立连接收到 `onChanged` 后的复核。
- 并发授权更新与迟到响应。

`DNDeviceState.trust` 是诊断摘要，不是业务授权令牌。即使网络 Trust 通过，应用仍应执行文件、工具和业务资源级授权。

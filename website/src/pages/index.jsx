import React from 'react'
import Layout from '@theme/Layout'
import Link from '@docusaurus/Link'
import Topology from '../../../docs/overview/images/topology.svg'
import Providers from '../../../docs/overview/images/providers.svg'
import Architecture from '../../../docs/overview/images/architecture.svg'
import styles from './index.module.css'

const capabilities = [
  ['Discovery', '发现设备', 'Manual / mDNS', '接入自己的设备目录、HTTP API 或 MQTT。'],
  ['Trust', '授权设备', 'DNLocalTrust', '接入自己的账户授权或企业安全策略。'],
  ['Transport', '建立连接', 'TCP / WebRTC / Relay', '接入兼容的安全隧道或其他网络实现。'],
]

export default function Home() {
  return (
    <Layout title="开放式设备组网与通信 SDK" description="DeviceNet is a composable Node.js networking SDK with built-in and custom discovery, trust and transport providers, and a unified channel API.">
      <main>
        <section className={styles.hero}>
          <div className={styles.heroInner}>
            <div className={styles.intro}>
              <p className={styles.eyebrow}>OPEN SOURCE · NODE.JS / TYPESCRIPT</p>
              <h1>DeviceNet</h1>
              <h2>连接设备，而不只是连接 Socket。</h2>
              <p className={styles.lead}>从内置设备发现、本地信任与网络连接能力开始。按需接入自己的平台、授权策略和 Transport，业务始终使用统一的设备通信接口。</p>
              <div className={styles.actions}>
                <Link className="button button--primary button--lg" to="/docs/overview/introduction">了解 DeviceNet</Link>
                <Link className="button button--outline button--secondary button--lg" to="/docs/guide/getting-started">快速开始</Link>
                <Link className={styles.githubLink} href="https://github.com/gao-xiangyang/devicenet">GitHub ↗</Link>
              </div>
              <p className={styles.note}>MIT · 0.1.0-alpha.1 开发预览 · 当前从源码使用</p>
            </div>
            <div className={styles.heroDiagram}>
              <Topology className={styles.diagram} role="img" aria-label="Two applications communicate through their own DeviceNet Core instances. A platform and relay are optional." />
            </div>
          </div>
        </section>

        <section className={styles.section}>
          <div className={styles.sectionHeading}>
            <h2>内置常用能力，也能接入你的能力</h2>
            <p>设备发现、信任授权与网络连接是三类独立的 Provider。使用现成实现、增加自定义实现，或同时组合它们，无需更改 Core。</p>
          </div>
          <div className={styles.capabilities}>
            {capabilities.map(([name, title, builtin, custom]) => (
              <article className={styles.capability} key={name}>
                <span className={styles.technicalName}>{name}</span>
                <h3>{title}</h3>
                <div className={styles.builtin}>{builtin}</div>
                <p>{custom}</p>
              </article>
            ))}
          </div>
          <div className={styles.architecture}>
            <Providers className={styles.diagram} role="img" aria-label="Built-in and custom providers use the same DeviceNet Core and application API." />
          </div>
          <Link to="/docs/overview/architecture">了解架构与设计取舍 →</Link>
        </section>

        <section className={styles.band}>
          <div className={styles.section}>
            <div className={styles.sectionHeading}>
              <h2>从应用到网络实现，职责清晰</h2>
              <p>业务使用统一 API；Core 管理设备、信任、连接和 Channel；Provider 适配网络机制与现有平台。</p>
            </div>
            <div className={styles.architecture}>
              <Architecture className={styles.diagram} role="img" aria-label="DeviceNet application, Core, provider contracts and network implementations." />
            </div>
            <Link to="/docs/overview/architecture">阅读完整架构 →</Link>
          </div>
        </section>

        <section className={styles.section}>
          <div className={styles.sectionHeading}>
            <h2>一套业务代码，多种组网方式</h2>
            <p>不必为了每一种网络环境重新实现文件、会话或工具协议。宿主选择可用的 Provider，业务通过设备身份和协议名访问对端。</p>
          </div>
          <div className={styles.patterns}>
            <article><h3>无中心平台</h3><p>两台设备人工交换描述，或通过局域网 mDNS 发现彼此；核对身份后直接连接。</p></article>
            <article><h3>自有账户平台</h3><p>复用现有设备管理和授权服务，实际业务数据在可达时直接在设备间流动。</p></article>
            <article><h3>跨网络与企业接入</h3><p>按部署选择 WebRTC、指定中继或第三方安全 Transport，保持应用通信接口。</p></article>
          </div>
          <p className={styles.note}>平台及第三方适配器需要接入方实现；公网连接取决于实际网络与基础设施。</p>
          <Link to="/docs/overview/networking">查看组网方案 →</Link>
        </section>

        <section className={styles.section}>
          <div className={styles.apiGrid}>
            <div>
              <h2>目标设备 + 业务协议 = 一个通道</h2>
              <p>业务通过 handle 注册服务，通过 openChannel 发起访问。通道可以承载消息、文件、Agent 输出和任意二进制流。</p>
              <p>支持多路复用时，多个业务可以共用连接；有需要时也可以独占连接或按组隔离复用。Channel 是统一的业务抽象，底层可以绑定独占连接、Stream/DataChannel 或数据帧复用。</p>
              <Link to="/docs/overview/channel-model">了解统一 Channel 模型 →</Link>
              <Link to="/docs/guide/basics/communication">阅读业务通信指南 →</Link>
            </div>
            <div>
              <pre className={styles.code}><code>{`// Application API
const channel = await network.openChannel(
  deviceId, '/app/session/1'
)

await channel.write(bytes)
// Read, write and close the channel.`}</code></pre>
              <p className={styles.note}>API 调用示意：宿主须先完成装配、启动及双方授权。</p>
            </div>
          </div>
        </section>
        <section className={styles.closing}>
          <div className={styles.sectionHeading}>
            <h2>从你真正需要的地方开始</h2>
            <p>DeviceNet 当前是开源开发预览。先了解项目及能力边界，再根据角色进入相应文档。</p>
          </div>
          <div className={styles.paths}>
            <Link to="/docs/overview/capabilities"><strong>能力与状态 →</strong><span>当前内置实现、扩展方向与限制</span></Link>
            <Link to="/docs/guide/getting-started"><strong>使用指南 →</strong><span>设备、通信与 Provider 接入</span></Link>
            <Link to="/docs/contributing/development"><strong>参与贡献 →</strong><span>源码结构、测试和维护</span></Link>
          </div>
        </section>
      </main>
    </Layout>
  )
}

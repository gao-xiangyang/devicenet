import React from 'react'
import Layout from '@theme/Layout'
import Link from '@docusaurus/Link'
import styles from './index.module.css'

const features = [
  ['统一业务通道', '发送文本、消息、文件和任意二进制数据，业务代码无需依赖具体网络库。'],
  ['可组合连接', '按需选择 TCP、WebRTC 或中继，管理共享连接、独占连接和业务分组。'],
  ['独立身份与授权', '发现不等于信任；为设备建立可扩展的身份和授权边界。'],
  ['开放扩展', '接入已有设备平台、企业信任策略或新的安全网络实现。'],
]
export default function Home() {
  return <Layout title="跨设备通信 SDK" description="开放、可扩展的 Node.js 跨设备通信 SDK">
    <main>
      <section className={styles.hero}>
        <div className={styles.eyebrow}>OPEN SOURCE · MIT · DEVELOPER PREVIEW</div>
        <h1>让跨设备通信变得简单</h1>
        <p>统一的设备发现、连接与双向数据通道。专注你的业务，按需组合网络能力。</p>
        <div className={styles.actions}>
          <Link className="button button--primary button--lg" to="/docs/guide/getting-started">快速开始</Link>
          <Link className="button button--secondary button--lg" to="/docs/overview/introduction">了解 DeviceNet</Link>
        </div>
        <pre className={styles.command}>git clone https://github.com/gao-xiangyang/devicenet.git{'\n'}cd devicenet{'\n'}npm ci && npm run build{'\n'}node examples/quickstart/index.mjs</pre>
        <div className={styles.note}>当前为源码开发预览，尚未发布 npm 包。</div>
      </section>
      <section className={styles.features} aria-label="核心能力">
        {features.map(([title, description]) => <article key={title}>
          <h2>{title}</h2><p>{description}</p>
        </article>)}
      </section>
      <section className={styles.bottom}>
        <h2>从第一次设备通信开始</h2>
        <p>先跑通最小示例。需要更多控制时再了解高级配置与 Provider 扩展。</p>
        <Link to="/docs/guide/examples/two-devices">双设备示例 →</Link>{' · '}
        <Link to="/docs/contributing/development">参与贡献 →</Link>
      </section>
    </main>
  </Layout>
}

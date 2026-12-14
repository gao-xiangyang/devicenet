const path = require('node:path')

module.exports = {
  title: 'DeviceNet',
  tagline: '开放式设备组网与多通道通信 SDK',
  url: 'https://gao-xiangyang.github.io',
  baseUrl: '/devicenet/',
  organizationName: 'gao-xiangyang',
  projectName: 'devicenet',
  trailingSlash: true,
  onBrokenLinks: 'throw',
  i18n: { defaultLocale: 'zh-Hans', locales: ['zh-Hans'] },
  markdown: { mermaid: true, format: 'md' },
  themes: ['@docusaurus/theme-mermaid'],
  presets: [['classic', {
    docs: {
      path: '../docs',
      sidebarPath: require.resolve('./sidebars.js'),
      editUrl: ({docPath}) => docPath.startsWith('guide/api/') ? undefined : 'https://github.com/gao-xiangyang/devicenet/edit/main/docs/' + docPath,
    },
    blog: false,
  }]],
  plugins: [['docusaurus-plugin-typedoc', {
    entryPoints: ['../src/index.ts', '../src/builtins/index.ts', '../src/utilities/index.ts'].map(p => path.resolve(__dirname, p)),
    tsconfig: path.resolve(__dirname, '../tsconfig.json'),
    out: path.resolve(__dirname, '../docs/guide/api'),
    docsPath: '../docs',
    readme: 'none',
    entryFileName: 'index.md',
    sanitizeComments: true,
    sidebar: { autoConfiguration: false },
  }]],
  themeConfig: {
    navbar: { title: 'DeviceNet', items: [
      { type: 'docSidebar', sidebarId: 'overview', label: '项目介绍', position: 'left' },
      { type: 'docSidebar', sidebarId: 'guide', label: '使用指南', position: 'left' },
      { type: 'docSidebar', sidebarId: 'contributing', label: '参与贡献', position: 'left' },
      { href: 'https://github.com/gao-xiangyang/devicenet', label: 'GitHub', position: 'right' },
    ] },
    footer: { style: 'dark', copyright: 'DeviceNet · MIT · 0.1.0 开发预览' },
  },
}

// Device Network 工作台
//
// 结构：定时从 /api/state 拿一份完整快照 → render() 按区域更新页面。
// 原则：轮询不重建用户正在交互的元素（输入框、下拉框、滚动位置）。
// 列表类区域用"内容签名"比较，没变化就不碰 DOM。

const $ = (id) => document.getElementById(id)

let snapshot = null
let selectedId = ''
let lastPeerSignature = ''
let lastLogSignature = ''
let lastFileSignature = ''
let lastLinkSignature = ''
let lastEventSignature = ''

const api = async (url, body) => {
  const options = body === undefined
    ? { method: 'GET' }
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
  const response = await fetch(url, options)
  const value = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(value.error || `请求失败（HTTP ${response.status}）`)
  return value
}

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
const short = (id) => `${String(id).slice(0, 8)}…${String(id).slice(-6)}`
const clock = (at) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
const selected = () => snapshot?.devices.find((device) => device.id === selectedId) ?? null
const badge = (label, kind = '') => `<span class="badge ${kind}">${esc(label)}</span>`

function endpointLabel(endpoint) {
  const address = endpoint.address ?? {}
  if (endpoint.transport === 'tcp') return `TCP ${address.host}:${address.port}`
  if (endpoint.transport === 'webrtc') return 'WebRTC'
  if (endpoint.transport === 'relay') return 'Circuit Relay'
  return endpoint.transport
}

function explain(code, fallback) {
  const table = {
    CONNECT_TIMEOUT: '连接超时。确认对方的工作台正在运行，并且它连接信息里的地址从本机可以访问。',
    TRUST_DENIED: '对方没有信任本机。请在对方的页面上添加本机的连接信息（添加即信任）。',
    TRUST_EXPIRED: '对方对这台设备的信任已过期。',
    BINDING_REJECTED: '对方拒绝了这次连接。',
    CONNECTION_LOST: '连接中断。',
    CONNECTION_FAILED: '连接失败。',
    IDENTITY_MISMATCH: '设备身份不匹配：对方的设备 ID 和公钥对不上。请重新获取对方的连接信息。',
    RESOURCE_LIMIT: '触发了数量或大小限制。',
    NETWORK_STOPPED: '本机网络已停止。',
  }
  return table[code] ?? fallback ?? code
}

function setStatus(id, message) {
  const element = $(id)
  if (!element) return
  element.textContent = message ?? ''
  element.classList.toggle('error', Boolean(message))
}

// ---------- 顶部：本机 ----------

function renderSelf() {
  $('selfName').textContent = snapshot.me.name
  $('selfId').textContent = snapshot.me.id
  const hub = snapshot.me.hub
  $('footDiscovery').textContent = hub
    ? `Hub ${hub.state} · ${hub.deviceCount} online`
    : `Discovery ${snapshot.me.discovery.mdns ? 'mDNS + manual' : 'manual'}`
  const box = $('selfEndpoints')
  const signature = JSON.stringify(snapshot.me.endpoints)
  if (signature === box.dataset.signature) return
  box.dataset.signature = signature
  box.innerHTML = ''
  if (snapshot.me.endpoints.length === 0) {
    box.append(document.createTextNode('没有已发布的连接方式'))
    return
  }
  for (const endpoint of snapshot.me.endpoints) {
    const chip = document.createElement('span')
    chip.className = 'endpoint'
    chip.append(document.createElement('b'))
    chip.firstChild.textContent = endpoint.transport.toUpperCase()
    chip.append(document.createTextNode(endpointLabel(endpoint)))
    box.append(chip)
  }
}

async function share() {
  $('shareResult').classList.add('hidden')
  let content
  try {
    content = (await api('/api/description')).json
  } catch (error) {
    $('shareText').value = `读取本机连接信息失败：${error.message}`
    $('shareResult').classList.remove('hidden')
    return
  }
  try {
    await navigator.clipboard.writeText(content)
    $('share').textContent = '已复制 ✓'
    setTimeout(() => { $('share').textContent = '复制本机连接信息' }, 1800)
  } catch {
    // 剪贴板不可用：在按钮下方原地显示可复制的文本，不打开任何别的面板
    $('shareText').value = content
    $('shareResult').classList.remove('hidden')
    $('shareText').focus()
    $('shareText').select()
  }
}

// ---------- 左侧：远程设备 ----------

function renderPeers() {
  const devices = snapshot.devices
  const signature = JSON.stringify(devices.map((device) => [device.id, device.name, device.connection, device.trust, device.trusted, device.id === selectedId]))
  $('peerCount').textContent = devices.length ? `${devices.length} 台` : ''
  $('peerEmpty').classList.toggle('hidden', devices.length > 0)
  if (signature === lastPeerSignature) return
  lastPeerSignature = signature
  const list = $('peerList')
  list.innerHTML = ''
  for (const device of devices) {
    const card = document.createElement('div')
    card.className = `peer${device.id === selectedId ? ' selected' : ''}`
    const status = device.connection === 'connected' ? badge('已连接', 'ok')
      : device.connection === 'connecting' ? badge('连接中', 'warn')
        : device.connection === 'failed' ? badge('连接失败', 'bad')
          : badge('未连接')
    const trust = device.trusted ? badge('已信任', 'ok') : badge('未信任', 'warn')
    card.innerHTML = `
      <div class="peer-top"><span class="peer-name">${esc(device.name || short(device.id))}</span>${status}</div>
      <div class="peer-sub">${trust} ${device.endpoints.map(endpointLabel).map(esc).join(' · ')}</div>
      <div class="peer-code">${esc(device.id.slice(0, 16))}…</div>`
    card.onclick = () => selectDevice(device.id)
    list.append(card)
  }
}

function selectDevice(id) {
  if (id === selectedId) return
  selectedId = id
  lastPeerSignature = ''
  lastLogSignature = ''
  lastFileSignature = ''
  lastLinkSignature = ''
  $('transport').value = ''
  setStatus('linkError', '')
  render()
}

// ---------- 主区 ----------

function renderWork() {
  const device = selected()
  $('workEmpty').classList.toggle('hidden', Boolean(device))
  $('workBody').classList.toggle('hidden', !device)
  if (!device) return
  $('peerName').textContent = device.name || short(device.id)
  $('peerId').textContent = device.id

  const trust = device.trusted ? '本机已信任它' : '本机未信任它'
  const inbound = device.trust === 'allowed' ? '允许它连入'
    : device.trust === 'denied' || device.trust === 'revoked' ? '拒绝它连入' : '它尚未连入'
  const badges = $('peerBadges')
  const badgeSignature = `${trust}|${inbound}`
  if (badges.dataset.signature !== badgeSignature) {
    badges.dataset.signature = badgeSignature
    badges.innerHTML = `${badge(trust, device.trusted ? 'ok' : 'warn')}${badge(inbound, device.trust === 'allowed' ? 'ok' : device.trust === 'denied' || device.trust === 'revoked' ? 'bad' : '')}`
  }
  $('trustPeer').classList.toggle('hidden', device.trusted)
  $('revokePeer').classList.toggle('hidden', !device.trusted)

  renderLink(device)
  renderChat(device)
  renderFiles(device)
  renderSignaling(device)
}

function renderLink(device) {
  const mine = snapshot.connections.filter((connection) => connection.deviceId === device.id)
  const live = mine.filter((connection) => connection.state === 'connected')
  const connecting = device.connection === 'connecting' || mine.some((connection) => connection.state === 'pending')

  $('linkState').textContent = connecting ? '连接中…'
    : live.length ? `已连接（${live.length} 条）`
      : device.connection === 'failed' ? '连接失败' : '未连接'
  $('linkState').style.color = live.length ? 'var(--ok)' : device.connection === 'failed' ? 'var(--bad)' : ''
  $('connect').disabled = connecting || !device.trusted
  $('connect').textContent = connecting ? '连接中…' : device.trusted ? '连接' : '先信任设备'
  $('disconnect').disabled = mine.length === 0

  const detail = $('linkDetail')
  const signature = JSON.stringify(mine)
  if (signature !== lastLinkSignature) {
    lastLinkSignature = signature
    detail.innerHTML = ''
    if (mine.length === 0) {
      const hint = document.createElement('div')
      hint.className = 'muted'
      hint.textContent = '还没有到这台设备的连接。点"连接"会按对方连接信息里的地址发起。'
      detail.append(hint)
    }
    for (const connection of mine) {
      const row = document.createElement('div')
      row.className = 'conn'
      const path = connection.path?.kind === 'relay' ? '经中继' : connection.path?.kind === 'direct' ? '直连' : ''
      row.innerHTML = `<span><b>${esc(connection.transport.toUpperCase())}</b> · ${connection.direction === 'inbound' ? '对方连入' : '本机连出'}</span>
        <span class="mono">${esc(connection.state)}</span>
        <span class="mono">${esc(connection.usage)} · 组 ${esc(connection.group ?? 'default')}${path ? ` · ${path}` : ''}</span>`
      detail.append(row)
    }
  }

  const failure = [...snapshot.events].reverse().find((item) => item.event.type === 'connection-failed' && item.event.deviceId === device.id)
  const message = failure ? explain(failure.event.error.code, failure.event.error.message)
    : device.connection === 'failed' && device.lastError ? explain(device.lastError, '') : ''
  const errorEl = $('linkError')
  if (message !== errorEl.textContent) {
    errorEl.textContent = message
    errorEl.classList.toggle('hidden', !message)
  }
}

function renderChat(device) {
  const channels = snapshot.channels.filter((channel) => channel.deviceId === device.id && channel.protocol === '/example/message/1' && channel.state !== 'closed' && channel.state !== 'aborted')
  const open = channels[0]
  $('channelState').textContent = open ? `通道 ${short(open.id)} · ${open.state === 'open' ? '已打开' : '打开中'}` : '通道未打开'
  $('openChat').classList.toggle('hidden', Boolean(open) || !device.trusted)
  $('send').disabled = !open

  const entries = snapshot.events.filter(({ event }) => event.type === 'message' && event.deviceId === device.id)
  const awaiting = new Set(snapshot.awaitingReceipt)
  const signature = JSON.stringify([entries.map(({ at, event }) => [event.id, event.direction, at]), [...awaiting]])
  if (signature === lastLogSignature) return
  lastLogSignature = signature
  const log = $('log')
  const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 40
  log.innerHTML = ''
  if (entries.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'log-empty'
    empty.textContent = open ? '通道已打开，可以发送消息了。' : '还没有消息。打开通道后就可以发送。'
    log.append(empty)
  }
  for (const { at, event } of entries) {
    const bubble = document.createElement('div')
    const pending = event.direction === 'sent' && awaiting.has(event.id)
    bubble.className = `msg${event.direction === 'sent' ? ' out' : ''}`
    const meta = event.direction === 'sent' ? `${clock(at)} · ${pending ? '发送中' : '对方已收到'}` : clock(at)
    bubble.innerHTML = `${esc(event.text)}<span class="meta${pending ? ' pending' : ''}">${meta}</span>`
    log.append(bubble)
  }
  if (stick) log.scrollTop = log.scrollHeight
}

function renderFiles(device) {
  $('fileInput').disabled = !device.trusted
  const files = snapshot.files.filter((file) => file.deviceId === device.id)
  const signature = JSON.stringify(files)
  if (signature === lastFileSignature) return
  lastFileSignature = signature
  const list = $('fileList')
  list.innerHTML = ''
  if (files.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'muted'
    empty.textContent = '还没有文件传输记录。'
    list.append(empty)
    return
  }
  for (const file of [...files].reverse()) {
    const row = document.createElement('div')
    row.className = 'file'
    row.innerHTML = `<span><b>${esc(file.name)}</b> · ${file.bytes} 字节 · SHA-256 ${esc(file.sha256.slice(0, 12))}…</span>
      <span class="dir">${file.direction === 'sent' ? '本机发送' : '对方发来'} · ${clock(file.at)}</span>
      <a class="small" href="/api/files/${encodeURIComponent(file.id)}">下载</a>`
    list.append(row)
  }
}

function renderSignaling(device) {
  // 只在选了 WebRTC 且还没连上时出现
  const want = $('transport').value === 'webrtc'
  const connected = snapshot.connections.some((connection) => connection.deviceId === device.id && connection.state === 'connected')
  const show = want && !connected
  $('signaling').classList.toggle('hidden', !show)
  if (!show) return
  const outgoing = snapshot.signaling.join('\n\n')
  if ($('signalOut').value !== outgoing) $('signalOut').value = outgoing
}

// ---------- 网络事件 ----------

function renderEvents() {
  const rows = snapshot.events.slice(-200).reverse()
  const signature = `${rows.length}:${rows[0]?.seq ?? 0}`
  if (signature === lastEventSignature) return
  lastEventSignature = signature
  const list = $('eventList')
  list.innerHTML = ''
  for (const { seq, at, event } of rows) {
    const row = document.createElement('div')
    row.className = 'event'
    row.innerHTML = `<time>${clock(at)}</time><b>${esc(event.type)}</b><code>${esc(JSON.stringify(event))}</code>`
    list.append(row)
  }
}

function render() {
  if (!snapshot) return
  renderSelf()
  renderPeers()
  renderWork()
  renderEvents()
}

let refreshing = false
async function refresh() {
  if (refreshing) return
  refreshing = true
  try {
    snapshot = await api('/api/state')
    render()
  } catch (error) {
    $('selfId').textContent = `读取失败：${error.message}`
  } finally {
    refreshing = false
  }
}

// ---------- 动作 ----------

$('share').onclick = share

$('trustPeer').onclick = async () => {
  const device = selected()
  if (!device) return
  setStatus('linkError', '')
  try {
    await api('/api/peers/trust', { deviceId: device.id })
  } catch (error) {
    setStatus('linkError', error.message)
  }
  await refresh()
}

$('revokePeer').onclick = async () => {
  const device = selected()
  if (!device) return
  setStatus('linkError', '')
  try {
    await api('/api/peers/revoke', { deviceId: device.id })
  } catch (error) {
    setStatus('linkError', error.message)
  }
  await refresh()
}

$('toggleEvents').onclick = () => {
  const box = $('events')
  box.classList.toggle('hidden')
  $('toggleEvents').textContent = box.classList.contains('hidden') ? '查看网络事件' : '收起网络事件'
}
$('clearEvents').onclick = () => {
  $('events').classList.add('hidden')
  $('toggleEvents').textContent = '查看网络事件'
}

$('addForm').onsubmit = async (event) => {
  event.preventDefault()
  const value = $('addInput').value.trim()
  if (!value) return setStatus('addStatus', '先粘贴对方的连接信息')
  const button = $('addForm').querySelector('button')
  button.disabled = true
  setStatus('addStatus', '')
  try {
    const result = await api('/api/peers/add', { text: value })
    $('addInput').value = ''
    setStatus('addStatus', result.created ? '已添加并信任' : '已更新这台设备的信息')
    selectedId = result.id
    lastPeerSignature = ''
    await refresh()
  } catch (error) {
    setStatus('addStatus', error.message)
  } finally {
    button.disabled = false
  }
}

$('connect').onclick = async () => {
  const device = selected()
  if (!device) return
  setStatus('linkError', '')
  try {
    await api('/api/connect', { deviceId: device.id, transport: $('transport').value || undefined })
  } catch (error) {
    setStatus('linkError', error.message)
  }
  await refresh()
}

$('disconnect').onclick = async () => {
  const device = selected()
  if (!device) return
  try {
    await api('/api/disconnect', { deviceId: device.id })
  } catch (error) {
    setStatus('linkError', error.message)
  }
  await refresh()
}

$('removePeer').onclick = async () => {
  const device = selected()
  if (!device) return
  if (!window.confirm('移除这台设备？信任记录会保留。')) return
  try {
    await api('/api/peers/remove', { deviceId: device.id })
    selectedId = ''
    lastPeerSignature = ''
    await refresh()
  } catch (error) {
    setStatus('linkError', error.message)
  }
}

$('transport').onchange = () => render()

$('openChat').onclick = async () => {
  const device = selected()
  if (!device) return
  setStatus('channelState', '')
  try {
    await api('/api/chat/open', { deviceId: device.id, transport: $('transport').value || undefined })
  } catch (error) {
    setStatus('channelState', error.message)
  }
  await refresh()
}

$('chatForm').onsubmit = async (event) => {
  event.preventDefault()
  const device = selected()
  const value = $('chatInput').value.trim()
  if (!device || !value) return
  const channel = snapshot.channels.find((item) => item.deviceId === device.id && item.protocol === '/example/message/1' && item.state === 'open')
  if (!channel) return setStatus('channelState', '通道没有打开')
  $('send').disabled = true
  try {
    await api('/api/chat/send', { channelId: channel.id, text: value })
    $('chatInput').value = ''
  } catch (error) {
    setStatus('channelState', error.message)
  }
  await refresh()
}

$('chatInput').onkeydown = (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    $('chatForm').requestSubmit()
  }
}

$('signalCopy').onclick = async () => {
  const value = $('signalOut').value
  if (!value) return setStatus('signalStatus', '还没有可复制的信令')
  try {
    await navigator.clipboard.writeText(value)
    setStatus('signalStatus', '已复制')
  } catch {
    $('signalOut').focus()
    $('signalOut').select()
    setStatus('signalStatus', '已选中，请按 Ctrl+C 复制')
  }
}

$('signalForm').onsubmit = async (event) => {
  event.preventDefault()
  const value = $('signalIn').value.trim()
  if (!value) return setStatus('signalStatus', '先粘贴对方给的信令')
  try {
    await api('/api/signaling/import', { text: value })
    $('signalIn').value = ''
    setStatus('signalStatus', '已导入')
  } catch (error) {
    setStatus('signalStatus', error.message)
  }
  await refresh()
}

$('fileInput').onchange = async (event) => {
  const file = event.target.files[0]
  const device = selected()
  event.target.value = ''
  if (!file || !device) return
  setStatus('fileStatus', `正在发送 ${file.name}…`)
  try {
    const response = await fetch('/api/files/send', {
      method: 'POST',
      headers: { 'x-device-id': device.id, 'x-file-name': encodeURIComponent(file.name), 'content-length': String(file.size) },
      body: file,
    })
    const value = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(value.error || `发送失败（HTTP ${response.status}）`)
    setStatus('fileStatus', `已发送 ${file.name} · ${value.bytes} 字节`)
  } catch (error) {
    setStatus('fileStatus', error.message)
  }
  await refresh()
}

setInterval(refresh, 1500)
refresh()

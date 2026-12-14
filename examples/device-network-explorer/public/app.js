const $ = (selector) => document.querySelector(selector)
const $$ = (selector) => [...document.querySelectorAll(selector)]

let snapshot
let selectedId = ''
let activeTab = 'messages'
let peerFilter = 'all'
let peerSearch = ''
let refreshing = false
let toastTimer
let uploadRequest
let shareDescription
let shareFormat = 'encoded'
const busy = new Set()

const api = async (url, body, timeoutMs = 30_000) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store',
    })
    const value = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`)
    return value
  } finally {
    clearTimeout(timer)
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char])
}

function shortId(value, head = 12, tail = 8) {
  const text = String(value ?? '')
  return text.length > head + tail + 3 ? `${text.slice(0, head)}…${text.slice(-tail)}` : text
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KiB', 'MiB', 'GiB']
  let value = bytes / 1024
  let index = 0
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++ }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[index]}`
}

function formatTime(value) {
  if (!value) return '—'
  return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function showToast(message, error = false) {
  const node = $('#toast')
  node.textContent = message
  node.classList.toggle('error', error)
  node.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => node.classList.remove('show'), 3200)
}

async function copyText(value, success = '已复制') {
  if (!value) return showToast('没有可复制的内容', true)
  try {
    await navigator.clipboard.writeText(value)
  } catch {
    const textarea = document.createElement('textarea')
    textarea.value = value
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.append(textarea)
    textarea.select()
    const copied = document.execCommand('copy')
    textarea.remove()
    if (!copied) return showToast('复制失败，请手动选择文本', true)
  }
  showToast(success)
}

function setBusy(key, value) {
  if (value) busy.add(key)
  else busy.delete(key)
  render()
}

function currentDevice() {
  return snapshot?.devices?.find((device) => device.id === selectedId)
}

function selectedConnections() {
  return (snapshot?.connections ?? []).filter((item) => item.deviceId === selectedId && item.state !== 'closed')
}

function selectedChannels() {
  return (snapshot?.channels ?? []).filter((item) => item.deviceId === selectedId && item.state !== 'closed')
}

function activeChatChannel() {
  return selectedChannels().find((item) => item.protocol === '/example/message/1' && item.state === 'open')
}

function render() {
  if (!snapshot) return
  renderHeader()
  renderLocalDevice()
  renderPeers()
  const device = currentDevice()
  $('#workEmpty').classList.toggle('hidden', !!device)
  $('#workBody').classList.toggle('hidden', !device)
  if (!device) return
  renderDevice(device)
  renderConnection(device)
  renderSignaling(device)
  renderTabs()
  renderMessages(device)
  renderFiles(device)
  renderChannels(device)
  renderEvents(device)
}

function renderHeader() {
  const hub = snapshot.me.hub
  const hubState = hub?.state ?? '未配置'
  const hubClass = hubState === 'online' ? 'online' : hubState === 'rejected' ? 'error' : hub ? 'warn' : ''
  $('#runtimeStatus').className = 'status-pill online'
  $('#runtimeStatus').innerHTML = '<i></i>运行中'
  $('#hubStatus').className = `status-pill ${hubClass}`
  $('#hubStatus').innerHTML = `<i></i>Hub ${escapeHtml(hubState)}`
  $('#discoveryStatus').className = 'status-pill online'
  $('#discoveryStatus').innerHTML = `<i></i>${snapshot.me.discovery.mdns ? 'mDNS + Hub' : '设备发现'}`
}

function renderLocalDevice() {
  $('#selfName').textContent = snapshot.me.name || '本机设备'
  $('#selfId').textContent = snapshot.me.id
  $('#selfEndpoints').innerHTML = (snapshot.me.endpoints ?? []).map((endpoint) => {
    const label = endpoint.transport === 'tcp'
      ? `TCP ${endpoint.address?.host ?? ''}:${endpoint.address?.port ?? ''}`
      : endpoint.transport
    return `<span class="endpoint-chip">${escapeHtml(label)}</span>`
  }).join('') || '<span class="subtle">暂未发布连接端点</span>'
}

function renderPeers() {
  const query = peerSearch.trim().toLowerCase()
  let devices = [...snapshot.devices]
  if (peerFilter === 'connected') devices = devices.filter((device) => device.connection === 'connected')
  if (peerFilter === 'untrusted') devices = devices.filter((device) => !device.trusted)
  if (query) devices = devices.filter((device) => `${device.name ?? ''} ${device.id}`.toLowerCase().includes(query))
  devices.sort((a, b) => Number(b.connection === 'connected') - Number(a.connection === 'connected') || String(a.name ?? a.id).localeCompare(String(b.name ?? b.id)))

  $('#peerCount').textContent = `${snapshot.devices.length} 台设备`
  $('#peerList').innerHTML = devices.map((device) => {
    const connected = device.connection === 'connected'
    const connecting = device.connection === 'connecting'
    const source = (device.sources ?? []).map((item) => escapeHtml(item)).join(' · ')
    return `<button class="peer-card ${device.id === selectedId ? 'selected' : ''}" data-device-id="${escapeHtml(device.id)}">
      <span class="peer-card-top">
        <span class="peer-avatar-small">${escapeHtml((device.name || 'D').slice(0, 1).toUpperCase())}</span>
        <span class="peer-card-name">${escapeHtml(device.name || '未命名设备')}</span>
        <span class="peer-card-status ${connected ? 'connected' : connecting ? 'connecting' : ''}"></span>
      </span>
      <span class="peer-card-meta">
        <span>${escapeHtml(shortId(device.id, 9, 5))}</span>
        <span class="mini-tag ${device.trusted ? 'trusted' : 'pending'}">${device.trusted ? '已信任' : '待信任'}</span>
        ${source ? `<span>${source}</span>` : ''}
      </span>
    </button>`
  }).join('')

  $('#peerEmpty').classList.toggle('hidden', devices.length > 0)
  if (snapshot.devices.length === 0) {
    $('#peerEmpty').querySelector('strong').textContent = '还没有发现设备'
    $('#peerEmpty').querySelector('p').textContent = '启动另一台 DeviceNet Explorer，或导入对方分享的设备信息。'
  } else if (devices.length === 0) {
    $('#peerEmpty').querySelector('strong').textContent = '没有匹配的设备'
    $('#peerEmpty').querySelector('p').textContent = '尝试修改搜索内容或筛选条件。'
  }
}

function renderDevice(device) {
  $('#peerAvatar').textContent = (device.name || 'D').slice(0, 1).toUpperCase()
  $('#peerName').textContent = device.name || '未命名设备'
  $('#peerId').textContent = device.id
  $('#peerBadges').innerHTML = [
    device.trusted ? '<span class="badge ok">已信任</span>' : '<span class="badge warn">待信任</span>',
    device.connection === 'connected' ? '<span class="badge ok">已连接</span>' : '',
    device.connection === 'connecting' ? '<span class="badge warn">连接中</span>' : '',
    device.trust === 'denied' || device.trust === 'revoked' ? '<span class="badge bad">信任拒绝</span>' : '',
  ].join('')
  $('#peerSources').innerHTML = (device.sources ?? []).map((source) => `<span class="mini-tag">${escapeHtml(source)}</span>`).join('')
  $('#trustPeer').classList.toggle('hidden', !!device.trusted)
  $('#revokePeer').classList.toggle('hidden', !device.trusted)
  $('#trustNotice').classList.toggle('hidden', !!device.trusted)
  if (device.lastError) {
    $('#linkError').textContent = `最近连接错误：${device.lastError}`
    $('#linkError').classList.remove('hidden')
  } else {
    $('#linkError').classList.add('hidden')
  }
}

function renderConnection(device) {
  const connections = selectedConnections()
  const connected = connections.some((item) => item.state === 'connected')
  const pending = connections.some((item) => item.state === 'pending')
  $('#linkState').textContent = connected ? '已建立连接' : pending ? '连接建立中' : '未连接'
  $('#linkState').className = `state-label ${connected ? 'connected' : ''}`
  $('#connect').disabled = !device.trusted || pending || busy.has('connect')
  $('#connect').textContent = busy.has('connect') ? '正在连接…' : connected ? '再次预连接' : '预连接'
  $('#disconnect').disabled = connections.length === 0 || busy.has('disconnect')
  $('#connectionList').innerHTML = connections.map((item) => {
    const path = item.path?.kind === 'relay' ? `中继 · ${item.path.mechanism ?? ''}` : item.path?.kind === 'direct' ? '直连' : '路径未知'
    return `<div class="connection-row">
      <div class="connection-row-main">
        <strong>${escapeHtml(item.transport)} · ${escapeHtml(item.usage)}</strong>
        <small>Group: ${escapeHtml(item.group ?? 'default')} · ${escapeHtml(path)} · ${escapeHtml(item.direction)}</small>
        <code>${escapeHtml(shortId(item.id, 18, 8))}</code>
      </div>
      <span class="badge ${item.state === 'connected' ? 'ok' : 'warn'}">${escapeHtml(item.state)}</span>
    </div>`
  }).join('') || '<div class="subtle" style="font-size:11px;padding:7px 1px">尚无连接。预连接可提前建立共享连接，也可以直接打开业务通道。</div>'
}

function renderSignaling(device) {
  const wantWebrtc = $('#transport').value === 'webrtc'
  const connected = selectedConnections().some((item) => item.state === 'connected')
  const show = wantWebrtc && !connected
  $('#signalingPanel').classList.toggle('hidden', !show)
  if (!show) return

  const hubOnline = snapshot.me.hub?.state === 'online'
  $('#signalingMode').textContent = hubOnline ? 'Hub 自动转发' : '手动交换'
  $('#signalingHelp').textContent = hubOnline
    ? `Hub 已连接。Offer、Answer 和 ICE 协商信息会自动转发给 ${device.name || shortId(device.id)}，无需手工复制。`
    : '当前没有可用的 Hub 信令连接。发起连接后，将生成签名 Offer；应答方导入 Offer 后会生成 Answer，再复制回发起方。'

  const pending = (snapshot.signaling ?? [])
    .filter((item) => item.to === device.id && item.expiresAt > Date.now())
    .sort((a, b) => b.at - a.at)[0]
  $('#signalOutgoingCard').classList.toggle('hidden', !pending || hubOnline)
  if (pending && !hubOnline) {
    $('#signalOutgoingTitle').textContent = pending.type === 'offer' ? '待发送给对端的 Offer' : pending.type === 'answer' ? '待发送给对端的 Answer' : '待发送的取消通知'
    $('#signalExpiry').textContent = `有效期至 ${formatTime(pending.expiresAt)}`
    $('#signalOut').value = pending.text
  } else {
    $('#signalOut').value = ''
  }
  $('#signalForm').classList.toggle('hidden', hubOnline)
}

function renderTabs() {
  $$('.tabs button').forEach((button) => button.classList.toggle('active', button.dataset.tab === activeTab))
  $$('[data-panel]').forEach((panel) => panel.classList.toggle('hidden', panel.dataset.panel !== activeTab))
}

function renderMessages(device) {
  const channel = activeChatChannel()
  $('#channelState').textContent = channel ? `通道已打开 · ${shortId(channel.id, 12, 6)}` : '通道未打开'
  $('#channelState').className = `state-label ${channel ? 'connected' : ''}`
  $('#openChat').classList.toggle('hidden', !!channel)
  $('#closeChat').classList.toggle('hidden', !channel)
  $('#openChat').disabled = !device.trusted || busy.has('open-chat')
  $('#send').disabled = !channel || busy.has('send-message')
  $('#chatInput').disabled = !channel
  const awaiting = new Set(snapshot.awaitingReceipt ?? [])
  const messages = (snapshot.events ?? []).map((row) => row.event)
    .filter((event) => event.type === 'message' && event.deviceId === device.id)
  $('#log').innerHTML = messages.map((event) => {
    const outgoing = event.direction === 'sent'
    const pending = outgoing && awaiting.has(event.id)
    return `<div class="message ${outgoing ? 'outgoing' : ''}">
      ${escapeHtml(event.text)}
      <span class="message-meta ${pending ? 'pending' : ''}">${formatTime(event.at)} · ${outgoing ? (pending ? '等待对端回执' : '对端已收到') : '收到消息'}</span>
    </div>`
  }).join('') || '<div class="log-placeholder">打开消息通道后，可以在这里发送和接收消息。</div>'
  $('#log').scrollTop = $('#log').scrollHeight
}

function renderFiles(device) {
  const files = (snapshot.files ?? []).filter((file) => file.deviceId === device.id).sort((a, b) => b.at - a.at)
  $('#fileList').innerHTML = files.map((file) => `<div class="file-row">
    <div>
      <strong>${escapeHtml(file.name)}</strong>
      <small>${file.direction === 'sent' ? '发送' : '接收'} · ${formatBytes(file.bytes)} · ${formatTime(file.at)}</small>
      <small>SHA-256: <code>${escapeHtml(shortId(file.sha256, 18, 12))}</code></small>
    </div>
    <span class="badge ok">校验完成</span>
    <a href="/api/files/${encodeURIComponent(file.id)}">下载</a>
  </div>`).join('') || '<div class="log-placeholder">尚无文件传输记录。</div>'
}

function renderChannels(device) {
  const channels = selectedChannels()
  $('#channelCount').textContent = `${channels.length} 条`
  const connections = new Map((snapshot.connections ?? []).map((item) => [item.id, item]))
  $('#channelList').innerHTML = channels.map((channel) => {
    const connection = connections.get(channel.connectionId)
    const canClose = channel.protocol === '/example/message/1'
    return `<div class="table-row">
      <div>
        <strong>${escapeHtml(channel.protocol)}</strong>
        <small>${escapeHtml(channel.direction ?? '—')} · Group: ${escapeHtml(channel.group)} · ${escapeHtml(connection?.transport ?? '—')}</small>
        <small><code>${escapeHtml(shortId(channel.id, 20, 8))}</code></small>
      </div>
      <span class="badge ${channel.state === 'open' ? 'ok' : 'warn'}">${escapeHtml(channel.state)}</span>
      ${canClose ? `<button class="button secondary small" data-close-channel="${escapeHtml(channel.id)}">关闭</button>` : '<span></span>'}
    </div>`
  }).join('') || '<div class="log-placeholder">这台设备当前没有业务通道。</div>'
}

function renderEvents(device) {
  const events = (snapshot.events ?? []).filter(({ event }) => {
    const item = event
    return item.deviceId === device.id || item.to === device.id || item.connection?.deviceId === device.id || item.channel?.deviceId === device.id
  }).slice().reverse()
  $('#eventCount').textContent = `${events.length} 条`
  $('#eventList').innerHTML = events.map(({ at, event }) => {
    const detail = event.type === 'message' ? event.text
      : event.type === 'file' ? `${event.name} · ${formatBytes(event.bytes)}`
      : event.type === 'signaling-failed' ? event.reason
      : JSON.stringify(event)
    return `<div class="event-row">
      <time>${formatTime(at)}</time>
      <strong>${escapeHtml(event.type)}</strong>
      <code>${escapeHtml(detail)}</code>
    </div>`
  }).join('') || '<div class="log-placeholder">暂无与这台设备相关的网络事件。</div>'
}

async function refresh() {
  if (refreshing || document.hidden) return
  refreshing = true
  try {
    snapshot = await api('/api/state', undefined, 10_000)
    if (selectedId && !snapshot.devices.some((device) => device.id === selectedId)) selectedId = ''
    render()
  } catch (error) {
    if (!snapshot) showToast(`无法读取 Explorer 状态：${error.message}`, true)
  } finally {
    refreshing = false
  }
}

async function runAction(key, button, action, timeout = 30_000) {
  if (busy.has(key)) return
  setBusy(key, true)
  if (button) button.disabled = true
  try {
    await action()
  } catch (error) {
    showToast(error.message || String(error), true)
  } finally {
    setBusy(key, false)
    if (button) button.disabled = false
    await refresh()
  }
}

function openDialog(id) {
  const dialog = document.getElementById(id)
  if (dialog && !dialog.open) dialog.showModal()
}

function closeDialog(id) {
  const dialog = document.getElementById(id)
  if (dialog?.open) dialog.close()
}

function selectDevice(id) {
  selectedId = id
  activeTab = 'messages'
  render()
}

async function showShareDialog() {
  try {
    shareDescription = await api('/api/description')
    shareFormat = 'encoded'
    updateShareText()
    openDialog('shareDialog')
  } catch (error) {
    showToast(error.message, true)
  }
}

function updateShareText() {
  $('#shareText').value = shareFormat === 'encoded' ? shareDescription?.encoded ?? '' : shareDescription?.json ?? ''
  $$('[data-share-format]').forEach((button) => button.classList.toggle('active', button.dataset.shareFormat === shareFormat))
}

async function sendFile(file) {
  const device = currentDevice()
  if (!device || !file) return
  if (file.size > 256 * 1024 * 1024) return showToast('文件超过示例程序 256 MiB 的限制', true)
  if (!device.trusted) return showToast('请先信任目标设备', true)
  if (uploadRequest) return showToast('已有文件正在传输', true)

  const xhr = new XMLHttpRequest()
  uploadRequest = xhr
  $('#fileProgress').classList.remove('hidden')
  $('#fileProgressName').textContent = file.name
  $('#fileProgressText').textContent = '0%'
  $('#fileProgressBar').value = 0
  $('#fileStatus').textContent = '正在建立文件通道…'

  xhr.open('POST', '/api/files/send')
  xhr.setRequestHeader('x-device-id', device.id)
  xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name))
  xhr.setRequestHeader('x-file-size', String(file.size))
  xhr.setRequestHeader('x-transport', $('#transport').value)
  xhr.setRequestHeader('x-channel-group', $('#channelGroup').value || 'default')
  xhr.setRequestHeader('x-connection-policy', $('#channelPolicy').value)

  xhr.upload.onprogress = (event) => {
    if (!event.lengthComputable) return
    const percent = Math.min(100, Math.round(event.loaded / event.total * 100))
    $('#fileProgressBar').value = percent
    $('#fileProgressText').textContent = `${percent}% · ${formatBytes(event.loaded)} / ${formatBytes(event.total)}`
    $('#fileStatus').textContent = '文件正在通过业务通道发送…'
  }
  xhr.onload = () => {
    uploadRequest = undefined
    $('#fileProgress').classList.add('hidden')
    if (xhr.status < 200 || xhr.status >= 300) {
      let message = `HTTP ${xhr.status}`
      try { message = JSON.parse(xhr.responseText).error || message } catch { /* non-JSON error */ }
      $('#fileStatus').textContent = message
      showToast(message, true)
    } else {
      $('#fileStatus').textContent = `发送完成：${file.name}`
      showToast('文件发送完成')
      void refresh()
    }
  }
  xhr.onerror = () => {
    uploadRequest = undefined
    $('#fileProgress').classList.add('hidden')
    $('#fileStatus').textContent = '网络请求失败'
    showToast('文件传输请求失败', true)
  }
  xhr.onabort = () => {
    uploadRequest = undefined
    $('#fileProgress').classList.add('hidden')
    $('#fileStatus').textContent = '传输已取消'
    showToast('文件传输已取消')
  }
  xhr.send(file)
}

$('#peerList').addEventListener('click', (event) => {
  const card = event.target.closest('[data-device-id]')
  if (card) selectDevice(card.dataset.deviceId)
})
$$('[data-filter]').forEach((button) => button.addEventListener('click', () => {
  peerFilter = button.dataset.filter
  $$('[data-filter]').forEach((item) => item.classList.toggle('active', item === button))
  renderPeers()
}))
$('#peerSearch').addEventListener('input', (event) => { peerSearch = event.target.value; renderPeers() })
$('#refresh').addEventListener('click', () => { void refresh() })
$('#copyId').addEventListener('click', () => copyText(snapshot?.me.id, '已复制本机设备 ID'))
$('#share').addEventListener('click', () => { void showShareDialog() })
$('#shareCopy').addEventListener('click', () => copyText($('#shareText').value, '连接信息已复制'))
$$('[data-share-format]').forEach((button) => button.addEventListener('click', () => {
  shareFormat = button.dataset.shareFormat
  updateShareText()
}))
$('#add').addEventListener('click', () => openDialog('addDialog'))
$('#addEmpty').addEventListener('click', () => openDialog('addDialog'))
$('#addWelcome').addEventListener('click', () => openDialog('addDialog'))
$$('[data-close]').forEach((button) => button.addEventListener('click', () => closeDialog(button.dataset.close)))

$('#addForm').addEventListener('submit', (event) => {
  event.preventDefault()
  void runAction('add-device', $('#addSubmit'), async () => {
    const text = $('#addInput').value.trim()
    if (!text) throw new Error('请粘贴设备连接信息')
    const result = await api('/api/peers/add', { text })
    $('#addInput').value = ''
    closeDialog('addDialog')
    selectedId = result.id
    showToast(result.created ? '设备已导入并信任' : '设备信息已更新')
  })
})

$('#trustPeer').addEventListener('click', () => {
  const device = currentDevice()
  if (!device) return
  void runAction('trust', $('#trustPeer'), async () => {
    await api('/api/peers/trust', { deviceId: device.id })
    showToast('设备已加入本机信任列表')
  })
})
$('#trustNoticeAction').addEventListener('click', () => $('#trustPeer').click())
$('#revokePeer').addEventListener('click', () => {
  const device = currentDevice()
  if (!device || !confirm('撤销对这台设备的信任？现有连接将被重新验证并可能关闭。')) return
  void runAction('revoke', $('#revokePeer'), async () => {
    await api('/api/peers/revoke', { deviceId: device.id })
    showToast('已撤销设备信任')
  })
})
$('#removePeer').addEventListener('click', () => {
  const device = currentDevice()
  if (!device || !confirm('从本机设备列表移除这台设备？已保存的信任记录不会自动删除。')) return
  void runAction('remove', $('#removePeer'), async () => {
    await api('/api/peers/remove', { deviceId: device.id })
    selectedId = ''
    showToast('设备已从列表移除')
  })
})

$('#connect').addEventListener('click', () => {
  const device = currentDevice()
  if (!device) return
  void runAction('connect', $('#connect'), async () => {
    await api('/api/connect', {
      deviceId: device.id,
      transport: $('#transport').value || undefined,
      group: $('#channelGroup').value || 'default',
    }, 60_000)
    showToast('连接已建立')
  }, 60_000)
})
$('#disconnect').addEventListener('click', () => {
  const device = currentDevice()
  if (!device) return
  void runAction('disconnect', $('#disconnect'), async () => {
    await api('/api/disconnect', { deviceId: device.id })
    showToast('设备连接已断开')
  })
})
$('#transport').addEventListener('change', () => { if (snapshot) renderSignaling(currentDevice()) })

$('#openChat').addEventListener('click', () => {
  const device = currentDevice()
  if (!device) return
  void runAction('open-chat', $('#openChat'), async () => {
    await api('/api/chat/open', {
      deviceId: device.id,
      transport: $('#transport').value || undefined,
      connection: $('#channelPolicy').value,
      group: $('#channelGroup').value || 'default',
    }, 60_000)
    showToast('消息通道已打开')
  }, 60_000)
})
$('#closeChat').addEventListener('click', () => {
  const channel = activeChatChannel()
  if (!channel) return
  void runAction('close-chat', $('#closeChat'), async () => {
    await api('/api/chat/close', { channelId: channel.id })
    showToast('消息通道已关闭')
  })
})
$('#chatForm').addEventListener('submit', (event) => {
  event.preventDefault()
  const channel = activeChatChannel()
  const text = $('#chatInput').value
  if (!channel || !text.trim()) return
  void runAction('send-message', $('#send'), async () => {
    await api('/api/chat/send', { channelId: channel.id, text })
    $('#chatInput').value = ''
  })
})
$('#chatInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    $('#chatForm').requestSubmit()
  }
})

$('#fileInput').addEventListener('change', (event) => {
  const file = event.target.files?.[0]
  if (file) void sendFile(file)
  event.target.value = ''
})
$('#cancelFile').addEventListener('click', () => uploadRequest?.abort())
$('#channelList').addEventListener('click', (event) => {
  const button = event.target.closest('[data-close-channel]')
  if (!button) return
  void runAction('close-channel', button, async () => {
    await api('/api/chat/close', { channelId: button.dataset.closeChannel })
  })
})

$('#signalCopy').addEventListener('click', () => copyText($('#signalOut').value, '信令已复制'))
$('#signalForm').addEventListener('submit', (event) => {
  event.preventDefault()
  void runAction('import-signaling', $('#signalImport'), async () => {
    const text = $('#signalIn').value.trim()
    if (!text) throw new Error('请粘贴对端提供的信令')
    await api('/api/signaling/import', { text })
    $('#signalIn').value = ''
    $('#signalStatus').textContent = '信令已导入，正在处理协商…'
    showToast('信令已导入')
  }, 30_000)
})

$$('.tabs button').forEach((button) => button.addEventListener('click', () => {
  activeTab = button.dataset.tab
  renderTabs()
}))
$$('[data-tab]').forEach((button) => button.addEventListener('click', () => {
  activeTab = button.dataset.tab
  renderTabs()
}))

document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh() })
void refresh()
setInterval(() => { void refresh() }, 2_000)

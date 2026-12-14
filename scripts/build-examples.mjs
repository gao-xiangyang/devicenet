import { cp } from 'node:fs/promises'

await cp('examples/device-network-explorer/public', '.examples-dist/examples/device-network-explorer/public', { recursive: true })

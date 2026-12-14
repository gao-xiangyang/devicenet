import { rm } from 'node:fs/promises'

await rm('.examples-dist', { recursive: true, force: true })

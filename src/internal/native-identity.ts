import type { IdentityKeyHolder } from '../contracts/device.js'

const nativeKeys = new WeakMap<IdentityKeyHolder, unknown>()

export function attachNativeKey(holder: IdentityKeyHolder, key: unknown): void {
  nativeKeys.set(holder, key)
}

export function consumeNativeKey<T>(holder: IdentityKeyHolder, consumer: (key: unknown) => T): T | undefined {
  const key = nativeKeys.get(holder)
  return key === undefined ? undefined : consumer(key)
}

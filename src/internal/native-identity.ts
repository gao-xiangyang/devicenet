import type { DNIdentityKeyHolder } from '../contracts/device.js'

const nativeKeys = new WeakMap<DNIdentityKeyHolder, unknown>()

export function attachNativeKey(holder: DNIdentityKeyHolder, key: unknown): void {
  nativeKeys.set(holder, key)
}

export function consumeNativeKey<T>(holder: DNIdentityKeyHolder, consumer: (key: unknown) => T): T | undefined {
  const key = nativeKeys.get(holder)
  return key === undefined ? undefined : consumer(key)
}

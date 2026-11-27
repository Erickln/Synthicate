// A tiny bounded cache: least recently used entries go first. Keeps per-page caches (lyrics,
// search results) from growing for as long as a party page stays open.
export class LruCache<K, V> {
  private map = new Map<K, V>()
  private readonly max: number
  constructor(max: number) {
    this.max = max
  }

  has(key: K): boolean {
    return this.map.has(key)
  }

  get(key: K): V | undefined {
    if (!this.map.has(key)) return undefined
    const v = this.map.get(key) as V
    this.map.delete(key) // re-insert: most recently used last
    this.map.set(key, v)
    return v
  }

  set(key: K, value: V): void {
    this.map.delete(key)
    this.map.set(key, value)
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as K)
  }

  get size(): number {
    return this.map.size
  }
}

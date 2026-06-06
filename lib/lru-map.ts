/**
 * Bounded LRU cache — refreshes position on get/set,
 * evicts least-recently-used entries when at capacity.
 */
export class LRUMap<K, V> {
  #max: number;
  #map = new Map<K, V>();

  constructor(max: number) {
    this.#max = max;
  }

  get(key: K): V | undefined {
    if (!this.#map.has(key)) return undefined;
    const value = this.#map.get(key)!;
    // refresh position
    this.#map.delete(key);
    this.#map.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    if (this.#map.has(key)) {
      this.#map.delete(key);
    }
    while (this.#map.size >= this.#max) {
      const first = this.#map.keys().next().value;
      if (first === undefined) break;
      this.#map.delete(first);
    }
    this.#map.set(key, value);
  }

  delete(key: K): void {
    this.#map.delete(key);
  }

  get size(): number {
    return this.#map.size;
  }
}

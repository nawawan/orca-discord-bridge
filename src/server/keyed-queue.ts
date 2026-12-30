/** Runs tasks one at a time per key, in order; different keys run in parallel. */
export class KeyedQueue {
  private tails = new Map<string, Promise<void>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const result = prev.then(task);
    const tail = result.then(
      () => {},
      () => {},
    );
    this.tails.set(key, tail);
    // Forget an idle key so the map does not grow with every channel ever seen.
    // void: tail never rejects, because both of its handlers above only return.
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }

  /** Resolves when every task queued so far has finished. */
  async idle(): Promise<void> {
    await Promise.all(this.tails.values());
  }

  get size(): number {
    return this.tails.size;
  }
}

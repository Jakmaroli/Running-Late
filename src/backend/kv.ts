// Thin wrapper over Forge KVS so the storage logic can be unit-tested
// with an in-memory store. Only this file imports @forge/kvs.

import { kvs, ForgeKvsAPIError } from '@forge/kvs';

export interface Kv {
  get<T>(key: string): Promise<T | undefined>;
  /** Create `key` only if it does not exist. Returns false if someone else holds it. */
  tryLock(key: string, ttlSeconds: number): Promise<boolean>;
  unlock(key: string): Promise<void>;
  /** All-or-nothing write of several keys. */
  write(sets: Array<[string, unknown]>, deletes?: string[]): Promise<void>;
}

function isAlreadyExists(err: unknown): boolean {
  if (!(err instanceof ForgeKvsAPIError)) return false;
  return err.responseDetails?.status === 409 || /exist/i.test(err.code ?? '');
}

export const forgeKv: Kv = {
  get: <T>(key: string) => kvs.get<T>(key),

  async tryLock(key, ttlSeconds) {
    try {
      await kvs.set(key, Date.now(), {
        keyPolicy: 'FAIL_IF_EXISTS',
        ttl: { value: ttlSeconds, unit: 'SECONDS' },
      });
      return true;
    } catch (err) {
      if (isAlreadyExists(err)) return false;
      throw err;
    }
  },

  unlock: (key) => kvs.delete(key),

  async write(sets, deletes = []) {
    let tx = kvs.transact();
    for (const [key, value] of sets) tx = tx.set(key, value);
    for (const key of deletes) tx = tx.delete(key);
    await tx.execute();
  },
};

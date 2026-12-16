// The two Api implementations the UI can talk to: the in-page Store (state
// kept in localStorage) or the server's POST /api/op, chosen at start-up.
import { registry } from "./ontology.ts";
import { todayLocal } from "./days.ts";
import { Store } from "./store.ts";
import type { StoreState } from "./store.ts";
import type { Api, OpName, OpResult } from "./types.ts";

/** localStorage key of the saved StoreState; versioned by the registry. */
export const STORE_KEY = `careconnect.store.${registry.version}`;

/** Runs ops in the page and persists the state after each call. */
export class LocalApi implements Api {
  readonly mode = "local" as const;
  store: Store;

  constructor() {
    let saved: StoreState | undefined;
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) saved = JSON.parse(raw) as StoreState;
    } catch {
      // storage unavailable or corrupt: start fresh
    }
    this.store = new Store(todayLocal(), saved);
  }

  save(): void {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(this.store.s));
    } catch {
      // storage full or unavailable: keep running in memory
    }
  }

  async call<T>(op: OpName, args: Record<string, unknown>): Promise<OpResult<T>> {
    const result = this.store.dispatch(op, { today: todayLocal(), ...args });
    this.save();
    return result as OpResult<T>;
  }

  async reset(): Promise<void> {
    this.store = new Store(todayLocal());
    this.save();
  }
}

/** Sends ops to the server (same contract, POST /api/op). */
export class ServerApi implements Api {
  readonly mode = "server" as const;

  async call<T>(op: OpName, args: Record<string, unknown>): Promise<OpResult<T>> {
    const res = await fetch("/api/op", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op, args: { today: todayLocal(), ...args } }),
    });
    return (await res.json()) as OpResult<T>;
  }

  async reset(): Promise<void> {}
}

/**
 * Uses the server when the page is served over http(s) and /api/health
 * answers within 900 ms with the same registry version; else the local store.
 */
export async function connectApi(): Promise<Api> {
  if (location.protocol.startsWith("http"))
    try {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 900);
      const res = await fetch("/api/health", { signal: abort.signal });
      clearTimeout(timer);
      const health = res.ok ? ((await res.json()) as { ok?: boolean; registry_version?: string } | null) : null;
      if (health?.ok && health.registry_version === registry.version) return new ServerApi();
    } catch {
      // no server: fall back to the in-page store
    }
  return new LocalApi();
}

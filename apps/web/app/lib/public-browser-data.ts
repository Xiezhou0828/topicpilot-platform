const FRESH_MS = 3 * 60_000;
const STALE_MS = 15 * 60_000;
const UPDATE_PAUSE_MS = 30_000;
const MAX_ENTRIES = 64;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;

type Value = { data: unknown; receivedAt: number; bytes: number };
type Slot = {
  value?: Value;
  normal?: Promise<unknown>;
  refresh?: Promise<unknown>;
  generation: number;
  nextUpdateAt: number;
};

type PublicReadOptions<T> = {
  key: string;
  load: (signal?: AbortSignal) => Promise<T>;
  signal?: AbortSignal;
  refresh?: boolean;
  onUpdate?: (value: T) => void;
  canStore?: (value: T) => boolean;
};

const slots = new Map<string, Slot>();
let storedBytes = 0;

function remove(key: string) {
  storedBytes -= slots.get(key)?.value?.bytes ?? 0;
  slots.delete(key);
}

function limitSize() {
  for (const key of slots.keys()) {
    if (slots.size <= MAX_ENTRIES && storedBytes <= MAX_TOTAL_BYTES) break;
    remove(key);
  }
}

function store<T>(key: string, slot: Slot, data: T) {
  const encoded = JSON.stringify(data);
  const bytes = encoded === undefined ? Infinity : new TextEncoder().encode(encoded).length;
  storedBytes -= slot.value?.bytes ?? 0;
  slot.value = undefined;
  if (bytes > MAX_ENTRY_BYTES) return;
  slot.value = { data: structuredClone(data), bytes, receivedAt: Date.now() };
  storedBytes += bytes;
  slots.delete(key);
  slots.set(key, slot);
  limitSize();
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

function forConsumer<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise.then((data) => structuredClone(data));
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(abortReason(signal));
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (data) => {
        signal.removeEventListener("abort", abort);
        if (!signal.aborted) resolve(structuredClone(data));
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    ).catch(reject);
  });
}

function begin<T>(options: PublicReadOptions<T>, slot: Slot, lane: "normal" | "refresh"): Promise<T> {
  const { key, load } = options;
  const generation = ++slot.generation;
  const promise: Promise<T> = Promise.resolve().then(() => load()).then((data) => {
    if (slots.get(key) === slot && slot.generation === generation) {
      if (!options.canStore || options.canStore(data)) {
        store(key, slot, data);
      } else {
        storedBytes -= slot.value?.bytes ?? 0;
        slot.value = undefined;
      }
    }
    return data;
  }).finally(() => {
    if (slot[lane] === promise) slot[lane] = undefined;
    if (!slot.value && !slot.normal && !slot.refresh && slots.get(key) === slot) remove(key);
  });
  slot[lane] = promise;
  return promise;
}

/** Only call for public, credential-free reads whose loader validates the response. */
export async function readPublicBrowserData<T>(options: PublicReadOptions<T>): Promise<T> {
  const { key, load, signal, refresh, onUpdate } = options;
  if (signal?.aborted) throw abortReason(signal);
  if (typeof window === "undefined") return load(signal);

  let slot = slots.get(key);
  if (!slot) slot = { generation: 0, nextUpdateAt: 0 };
  slots.delete(key);
  slots.set(key, slot);
  limitSize();

  if (refresh) {
    return forConsumer((slot.refresh as Promise<T> | undefined) ?? begin(options, slot, "refresh"), signal);
  }

  const value = slot.value;
  const now = Date.now();
  const age = value ? Math.max(0, now - value.receivedAt) : Infinity;
  if (value && age < FRESH_MS) return structuredClone(value.data as T);

  const pending = (slot.refresh ?? slot.normal) as Promise<T> | undefined;
  if (value && age < FRESH_MS + STALE_MS) {
    let update = pending;
    if (!update && now >= slot.nextUpdateAt) {
      slot.nextUpdateAt = now + UPDATE_PAUSE_MS;
      update = begin(options, slot, "normal");
    }
    if (update) {
      const generation = slot.generation;
      void (onUpdate ? forConsumer(update, signal).then((data) => {
        if (!signal?.aborted && slot.generation === generation) onUpdate(data);
      }) : update).catch(() => {});
    }
    return structuredClone(value.data as T);
  }

  return forConsumer(pending ?? begin(options, slot, "normal"), signal);
}

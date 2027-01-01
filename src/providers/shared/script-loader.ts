/**
 * Singleton external SDK script loader with deduplication, timeout protection, and retry on error.
 */

export interface ScriptLoadOptions {
  id?: string;
  timeoutMs?: number;
  attributes?: Record<string, string>;
}

const inflightScripts = new Map<string, Promise<void>>();
const loadedScripts = new Set<string>();

/**
 * Load an external browser script once. Concurrent callers share the same promise.
 * Failed loads are evicted from cache so subsequent calls can retry cleanly.
 */
export function loadExternalScript(src: string, options: ScriptLoadOptions = {}): Promise<void> {
  if (typeof document === 'undefined') {
    return Promise.reject(new Error(`Cannot load script "${src}" outside a browser DOM.`));
  }

  if (loadedScripts.has(src)) {
    return Promise.resolve();
  }

  const existingPromise = inflightScripts.get(src);
  if (existingPromise) {
    return existingPromise;
  }

  const timeoutMs = options.timeoutMs ?? 15_000;

  const promise = new Promise<void>((resolve, reject) => {
    // Check if script tag already exists in DOM
    const existingEl = Array.from(document.getElementsByTagName('script')).find(
      (el) => el.src === src || (options.id ? el.id === options.id : false),
    );

    if (existingEl && existingEl.getAttribute('data-kadr-loaded') === 'true') {
      loadedScripts.add(src);
      resolve();
      return;
    }

    const script = existingEl ?? document.createElement('script');
    let settled = false;

    const cleanup = (): void => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      script.removeEventListener('load', onLoad);
      script.removeEventListener('error', onError);
    };

    const onLoad = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      script.setAttribute('data-kadr-loaded', 'true');
      loadedScripts.add(src);
      inflightScripts.delete(src);
      resolve();
    };

    const onError = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      script.remove();
      inflightScripts.delete(src);
      reject(new Error(`Failed to load external SDK script: ${src}`));
    };

    let timer: number | null = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      script.remove();
      inflightScripts.delete(src);
      reject(new Error(`Timed out loading external SDK script (${timeoutMs}ms): ${src}`));
    }, timeoutMs);

    script.addEventListener('load', onLoad, { once: true });
    script.addEventListener('error', onError, { once: true });

    if (!existingEl) {
      script.src = src;
      script.async = true;
      if (options.id) {
        script.id = options.id;
      }
      if (options.attributes) {
        for (const [key, value] of Object.entries(options.attributes)) {
          script.setAttribute(key, value);
        }
      }
      (document.head || document.documentElement).appendChild(script);
    }
  });

  inflightScripts.set(src, promise);
  return promise;
}

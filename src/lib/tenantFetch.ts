import { getTenantId } from './tenants';

// In-memory SaaS Bearer token (never persisted in localStorage/sessionStorage for security)
let inMemorySaasToken: string | null = null;

export function setSaasToken(token: string | null) {
  inMemorySaasToken = token;
}

export function getSaasToken(): string | null {
  return inMemorySaasToken;
}

export function clearSaasToken() {
  inMemorySaasToken = null;
}

export function getSaasAuthHeaders(): Record<string, string> {
  if (!inMemorySaasToken) return {};
  return { Authorization: `Bearer ${inMemorySaasToken}` };
}

export function buildTenantHeaders(existing?: HeadersInit): Headers {
  const headers = new Headers(existing);
  if (!headers.has('X-Tenant-Id')) {
    headers.set('X-Tenant-Id', getTenantId());
  }
  if (inMemorySaasToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemorySaasToken}`);
  }
  return headers;
}

/**
 * Explicit tenant-aware fetch wrapper that always attaches X-Tenant-Id and Bearer token,
 * even in sandboxed iframes where window.fetch is read-only / getter-only.
 */
export function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const isSameOriginApi =
    urlStr.startsWith('/api/') ||
    (typeof window !== 'undefined' && urlStr.startsWith(`${window.location.origin}/api/`));

  if (isSameOriginApi) {
    const headers = buildTenantHeaders(
      init?.headers || (input instanceof Request ? input.headers : undefined)
    );
    return globalThis.fetch(input, { ...init, headers });
  }
  return globalThis.fetch(input, init);
}

let isInstalled = false;

/**
 * Safely attempts to wrap window.fetch to tag same-origin /api/* calls with X-Tenant-Id.
 * Never throws in sandboxed preview environments where window.fetch is getter-only;
 * backend Referer fallback + explicit apiFetch guarantee tenant isolation regardless.
 */
export function installTenantFetchInterceptor() {
  if (isInstalled || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  isInstalled = true;

  try {
    const originalFetch = window.fetch.bind(window);
    const wrappedFetch: typeof window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      try {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const isSameOriginApi =
          urlStr.startsWith('/api/') ||
          urlStr.startsWith(`${window.location.origin}/api/`);

        if (isSameOriginApi) {
          const headers = buildTenantHeaders(
            init?.headers || (input instanceof Request ? input.headers : undefined)
          );
          return originalFetch(input, { ...init, headers });
        }
      } catch {
        // Fall back cleanly
      }
      return originalFetch(input, init);
    };

    const desc = Object.getOwnPropertyDescriptor(window, 'fetch');
    if (desc && desc.configurable === false && !desc.writable) {
      // Host environment locked window.fetch — rely on apiFetch + server Referer tenant resolution
      return;
    }

    if (desc && desc.get && !desc.set) {
      if (desc.configurable) {
        Object.defineProperty(window, 'fetch', {
          value: wrappedFetch,
          writable: true,
          configurable: true,
          enumerable: desc.enumerable ?? true,
        });
      }
      return;
    }

    window.fetch = wrappedFetch;
  } catch {
    // Gracefully skip overriding window.fetch in locked iframes; server Referer resolution handles tenant context
  }
}

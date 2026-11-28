/**
 * Multi-tenant URL & context resolver for Eu Adoro Isso SaaS.
 * Supports clean tenant paths (/s/:slug, /s/:slug/admin, /s/:slug/totem, /s/:slug/tv, /s/:slug/motoboy)
 * as well as ?tenant=:slug query override, falling back to 'default'.
 */

export function extractTenantSlugFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/s\/([a-z0-9][a-z0-9-]{1,39})(?:\/|$)/i);
  if (match && match[1]) {
    return match[1].toLowerCase();
  }
  return null;
}

export const getTenantId = (): string => {
  if (typeof window === 'undefined') return 'default';

  const fromPath = extractTenantSlugFromPath(window.location.pathname);
  if (fromPath) return fromPath;

  const urlParams = new URLSearchParams(window.location.search);
  const tenantParam = urlParams.get('tenant');
  if (tenantParam && /^[a-z0-9_-]{2,64}$/i.test(tenantParam.trim())) {
    return tenantParam.trim().toLowerCase();
  }

  return 'default';
};

export const getTenantBasePath = (slug?: string): string => {
  const tid = (slug || getTenantId()).toLowerCase();
  if (!tid || tid === 'default' || tid === 'main') return '';
  return `/s/${tid}`;
};

export const buildTenantUrl = (subpath: string, slug?: string): string => {
  const base = getTenantBasePath(slug);
  const cleanSub = subpath.startsWith('/') ? subpath : `/${subpath}`;
  if (!base) return cleanSub;
  if (cleanSub === '/' || cleanSub === '/cardapio' || cleanSub === '/menu') return base;
  return `${base}${cleanSub}`;
};

export const getCollectionPath = (basePath: string) => {
  const tenantId = getTenantId();
  if (tenantId === 'default' || tenantId === 'main') {
    return basePath;
  }
  return `tenants/${tenantId}/${basePath}`;
};

export const getDocPath = (basePath: string, docId: string) => {
  const tenantId = getTenantId();
  if (tenantId === 'default' || tenantId === 'main') {
    return `${basePath}/${docId}`;
  }
  return `tenants/${tenantId}/${basePath}/${docId}`;
};

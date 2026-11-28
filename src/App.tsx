/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import Menu from './pages/Menu';
import { PwaInstallPrompt } from './components/PwaInstallPrompt';
import { CookieConsentBanner } from './components/CookieConsentBanner';
import { FirebaseProvider } from './components/FirebaseProvider';
import { SaasAuthProvider } from './saas/SaasAuthContext';
import { TenantRouteGuard } from './components/TenantRouteGuard';
import { ErrorBoundary } from './components/ErrorBoundary';
import { useStore } from './store/useStore';
import { getTenantId } from './lib/tenants';

const SaasLanding = lazy(() => import('./pages/SaasLanding'));
const SaasSignup = lazy(() => import('./pages/SaasSignup'));
const SaasLogin = lazy(() => import('./pages/SaasLogin'));
const SuperAdmin = lazy(() => import('./pages/SuperAdmin'));
const Admin = lazy(() => import('./pages/Admin'));
const TvDisplay = lazy(() => import('./pages/TvDisplay'));
const Proposal = lazy(() => import('./pages/Proposal'));
const HardwareQuote = lazy(() => import('./pages/HardwareQuote'));
const DocumentoEntrega = lazy(() => import('./pages/DocumentoEntrega'));
const PrivacyPolicy = lazy(() => import('./pages/PrivacyPolicy'));
const MotoboyPortal = lazy(() => import('./components/MotoboyPortal').then(m => ({ default: m.MotoboyPortal })));

function StoreMeta() {
  const { storeInfo } = useStore();
  const location = useLocation();

  useEffect(() => {
    const pathname = location.pathname.toLowerCase();
    const search = location.search.toLowerCase();

    const isSaasPortal =
      pathname === '/' ||
      pathname === '/cadastro' ||
      pathname === '/signup' ||
      pathname === '/login' ||
      pathname === '/superadmin';

    if (isSaasPortal) {
      document.documentElement.classList.remove('totem-mode');
      document.body.classList.remove('totem-mode');
      return;
    }

    const isTotem =
      pathname.startsWith('/totem') ||
      pathname.endsWith('/totem') ||
      pathname.startsWith('/kiosk') ||
      pathname.endsWith('/kiosk') ||
      search.includes('totem') ||
      search.includes('kiosk') ||
      search.includes('autoatendimento');

    const isMotoboy = pathname.startsWith('/motoboy') || pathname.endsWith('/motoboy') || search.includes('motoboy');

    const isDeliveryPath =
      pathname.startsWith('/delivery') ||
      pathname.endsWith('/delivery') ||
      pathname.startsWith('/entrega') ||
      search.includes('delivery') ||
      search.includes('entrega');

    const isTv = pathname.startsWith('/tv') || pathname.endsWith('/tv') || search.includes('tv');

    if (isTotem) {
      document.documentElement.classList.add('totem-mode');
      document.body.classList.add('totem-mode');
      document.title = `Totem Autoatendimento | ${storeInfo?.name || 'Eu Adoro Isso'}`;
    } else if (isMotoboy) {
      document.documentElement.classList.remove('totem-mode');
      document.body.classList.remove('totem-mode');
      document.title = `Portal do Motoboy | ${storeInfo?.name || 'Eu Adoro Isso'}`;
    } else if (isDeliveryPath) {
      document.documentElement.classList.remove('totem-mode');
      document.body.classList.remove('totem-mode');
      document.title = `Delivery / Entrega | ${storeInfo?.name || 'Eu Adoro Isso'}`;
    } else if (isTv) {
      document.documentElement.classList.remove('totem-mode');
      document.body.classList.remove('totem-mode');
      document.title = `Smart TV & Painel de Vídeos | ${storeInfo?.name || 'Eu Adoro Isso'}`;
    } else {
      document.documentElement.classList.remove('totem-mode');
      document.body.classList.remove('totem-mode');
      if (storeInfo?.name) {
        document.title = storeInfo.name;
      }
    }

    let manifestLink = document.getElementById('manifest-link') as HTMLLinkElement;
    if (!manifestLink) {
      manifestLink = document.querySelector("link[rel='manifest']") as HTMLLinkElement;
    }
    if (manifestLink) {
      manifestLink.href = isTotem ? '/manifest-totem.json' : isMotoboy ? '/manifest-motoboy.json' : isTv ? '/manifest-tv.json' : '/manifest.json';
    }

    const logo = storeInfo?.logoUrl || '/logo.svg';
    const updateLink = (rel: string) => {
      let link = document.querySelector(`link[rel='${rel}']`) as HTMLLinkElement;
      if (!link) {
        link = document.createElement('link');
        link.rel = rel;
        document.head.appendChild(link);
      }
      link.href = logo;
    };

    updateLink('icon');
    updateLink('shortcut icon');
    updateLink('apple-touch-icon');
    updateLink('apple-touch-icon-precomposed');
  }, [storeInfo?.name, storeInfo?.logoUrl, location.pathname, location.search]);

  return null;
}

function AutoUpdater() {
  useEffect(() => {
    try {
      if (window.self !== window.top) {
        return;
      }
    } catch {
      return;
    }

    const host = window.location.hostname;
    if (host.includes('ais-dev') || host.includes('ais-pre') || host.includes('localhost') || host.includes('127.0.0.1')) {
      return;
    }

    let initialVersion: number | null = null;

    const purgeAndReload = async () => {
      try {
        if ('caches' in window) {
          const cacheNames = await caches.keys();
          for (const name of cacheNames) {
            await caches.delete(name);
          }
        }
      } catch (err) {
        console.error('Erro ao limpar caches:', err);
      }
      window.location.replace(window.location.pathname + '?v=' + Date.now());
    };

    const checkVersion = async () => {
      try {
        const res = await fetch('/api/version', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (initialVersion === null) {
            initialVersion = data.version;
          } else if (data.version && data.version !== initialVersion) {
            await purgeAndReload();
          }
        }
      } catch {
        // ignore network errors
      }
    };

    checkVersion();
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        checkVersion();
      }
    }, 5 * 60 * 1000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        checkVersion();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        checkVersion();
      }
    };
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, []);

  return null;
}

function MotoboyRoute() {
  const { storeInfo } = useStore();
  const navigate = useNavigate();
  const tid = getTenantId();
  return (
    <MotoboyPortal
      storeInfo={storeInfo}
      onBack={() => navigate(tid === 'default' ? '/cardapio' : `/s/${tid}`)}
    />
  );
}

function ConditionalPrompts() {
  const location = useLocation();
  const p = location.pathname.toLowerCase();
  const isSaasPortal =
    p === '/' || p === '/cadastro' || p === '/signup' || p === '/login' || p === '/superadmin';
  if (isSaasPortal) return null;
  return (
    <>
      <PwaInstallPrompt />
      <CookieConsentBanner />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <FirebaseProvider>
        <SaasAuthProvider>
          <AutoUpdater />
          <Router>
            <StoreMeta />
            <ConditionalPrompts />
            <Suspense
              fallback={
                <div className="min-h-screen flex flex-col items-center justify-center bg-[#FAF9F6] text-stone-800">
                  <div className="w-8 h-8 border-2 border-[#C2410C] border-t-transparent rounded-full animate-spin mb-3" />
                  <span className="text-sm font-medium text-stone-600">Carregando...</span>
                </div>
              }
            >
              <Routes>
                {/* SaaS Platform Portal Routes */}
                <Route path="/" element={<SaasLanding />} />
                <Route path="/cadastro" element={<SaasSignup />} />
                <Route path="/signup" element={<SaasSignup />} />
                <Route path="/login" element={<SaasLogin />} />
                <Route path="/superadmin" element={<SuperAdmin />} />

                {/* Multi-Tenant Storefront & Operation Routes (/s/:slug/*) */}
                <Route path="/s/:slug" element={<TenantRouteGuard><Menu /></TenantRouteGuard>} />
                <Route path="/s/:slug/cardapio" element={<TenantRouteGuard><Menu /></TenantRouteGuard>} />
                <Route path="/s/:slug/menu" element={<TenantRouteGuard><Menu /></TenantRouteGuard>} />
                <Route path="/s/:slug/delivery" element={<TenantRouteGuard><Menu /></TenantRouteGuard>} />
                <Route path="/s/:slug/entrega" element={<TenantRouteGuard><Menu /></TenantRouteGuard>} />
                <Route path="/s/:slug/totem" element={<TenantRouteGuard><Menu /></TenantRouteGuard>} />
                <Route path="/s/:slug/kiosk" element={<TenantRouteGuard><Menu /></TenantRouteGuard>} />
                <Route path="/s/:slug/admin" element={<TenantRouteGuard showAdminBar><Admin /></TenantRouteGuard>} />
                <Route path="/s/:slug/tv" element={<TenantRouteGuard><TvDisplay /></TenantRouteGuard>} />
                <Route path="/s/:slug/motoboy" element={<TenantRouteGuard><MotoboyRoute /></TenantRouteGuard>} />

                {/* Default Demo Store Routes (Backward Compatible) */}
                <Route path="/cardapio" element={<TenantRouteGuard forcedTenantId="default"><Menu /></TenantRouteGuard>} />
                <Route path="/menu" element={<TenantRouteGuard forcedTenantId="default"><Menu /></TenantRouteGuard>} />
                <Route path="/totem" element={<TenantRouteGuard forcedTenantId="default"><Menu /></TenantRouteGuard>} />
                <Route path="/kiosk" element={<TenantRouteGuard forcedTenantId="default"><Menu /></TenantRouteGuard>} />
                <Route path="/delivery" element={<TenantRouteGuard forcedTenantId="default"><Menu /></TenantRouteGuard>} />
                <Route path="/entrega" element={<TenantRouteGuard forcedTenantId="default"><Menu /></TenantRouteGuard>} />
                <Route path="/admin" element={<TenantRouteGuard forcedTenantId="default" showAdminBar><Admin /></TenantRouteGuard>} />
                <Route path="/motoboy" element={<TenantRouteGuard forcedTenantId="default"><MotoboyRoute /></TenantRouteGuard>} />
                <Route path="/tv" element={<TenantRouteGuard forcedTenantId="default"><TvDisplay /></TenantRouteGuard>} />

                {/* Legal & Proposal Routes */}
                <Route path="/privacidade" element={<PrivacyPolicy />} />
                <Route path="/politica-de-privacidade" element={<PrivacyPolicy />} />
                <Route path="/cookies" element={<PrivacyPolicy />} />
                <Route path="/proposta" element={<Proposal />} />
                <Route path="/orcamento" element={<Proposal />} />
                <Route path="/orcamento-ti" element={<HardwareQuote />} />
                <Route path="/orcamento-hardware" element={<HardwareQuote />} />
                <Route path="/documento-entrega" element={<DocumentoEntrega />} />
                <Route path="/termo-entrega" element={<DocumentoEntrega />} />
                <Route path="*" element={<SaasLanding />} />
              </Routes>
            </Suspense>
          </Router>
        </SaasAuthProvider>
      </FirebaseProvider>
    </ErrorBoundary>
  );
}

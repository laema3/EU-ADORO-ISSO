import React, { useEffect, useState, useRef } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from '../firebase';
import { useStore } from '../store/useStore';
import { BakeryLoader } from './BakeryLoader';
import { sseManager } from '../utils/sseClient';

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const { fetchData, fetchOrdersOnly, fetchUsers, setIsOnline } = useStore();
  const [isReady] = useState(true);
  const consecutiveFailuresRef = useRef<number>(0);

  useEffect(() => {
    console.log('FirebaseProvider mounted');

    fetchData().catch((err) => {
      console.error('Initial data fetch error:', err);
    });

    const isOperationalRoute = () => {
      if (typeof window === 'undefined') return false;
      const p = window.location.pathname;
      return (
        p.startsWith('/admin') ||
        p.startsWith('/tv') ||
        p.startsWith('/caixa') ||
        p.startsWith('/balcao') ||
        p.startsWith('/pedidos')
      );
    };

    // Subscribe to singleton shared SSE manager (avoids multiple parallel EventSource connections)
    const unsubscribeSSE = sseManager.subscribe((data) => {
      if (data.type === 'sync') {
        consecutiveFailuresRef.current = 0;
        setIsOnline(true);
        if (data.target === 'orders') {
          if (isOperationalRoute()) {
            fetchOrdersOnly().catch(() => {});
          }
        } else if (data.target === 'users') {
          if (typeof window !== 'undefined' && window.location.pathname.startsWith('/admin')) {
            fetchUsers().catch(() => {});
          }
        } else if (data.target === 'catalog' || data.target === 'restore' || data.target === 'tv') {
          fetchData().catch(() => {});
        }
        // For lightweight targeted events (fresh_batch, table_calls, etc.), do NOT trigger full fetchData()!
      }
    });

    // Sincronização leve de backup a cada 90 segundos (apenas em rotas operacionais; tempo real vem via SSE + ETag/304)
    const ordersInterval = setInterval(() => {
      if (document.visibilityState === 'visible' && isOperationalRoute()) {
        fetchOrdersOnly().catch(() => {});
      }
    }, 90000);

    const fullCatalogInterval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchData().catch(() => {});
      }
    }, 30 * 60 * 1000);

    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        console.log('[PageShow] Restored from bfcache, refreshing data...');
        fetchData().catch(() => {});
        if (isOperationalRoute()) {
          fetchOrdersOnly().catch(() => {});
        }
      }
    };

    window.addEventListener('pageshow', handlePageShow);

    // Auth state listener
    const unsubAuth = onAuthStateChanged(auth, (_user) => {
      setIsOnline(true);
    });

    return () => {
      unsubscribeSSE();
      clearInterval(ordersInterval);
      clearInterval(fullCatalogInterval);
      window.removeEventListener('pageshow', handlePageShow);
      unsubAuth();
    };
  }, [fetchData, fetchOrdersOnly, fetchUsers, setIsOnline]);

  if (!isReady) {
    return <BakeryLoader isLoading={true} />;
  }

  return <>{children}</>;
}

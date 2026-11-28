import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { onAuthStateChanged, signInWithPopup, GoogleAuthProvider, signOut as fbSignOut, User as FirebaseUser } from 'firebase/auth';
import { auth } from '../firebase';
import { setSaasToken, getSaasToken, clearSaasToken } from '../lib/tenantFetch';

export interface SaasUser {
  uid: string;
  email: string;
  name: string;
  role: 'master' | 'admin' | 'padrao' | 'operator';
  tenantId: string;
  isSuperAdmin: boolean;
}

export interface SaasTenantSummary {
  id: string;
  slug: string;
  name: string;
  segment: string;
  plan: 'starter' | 'pro' | 'enterprise';
  status: 'trial' | 'active' | 'suspended';
  monthlyPrice: number;
  trialEndsAt: number;
  maxProducts: number;
  logoUrl?: string;
  themeColor?: string;
  customDomain?: string;
  ownerEmail?: string;
  ownerName?: string;
  createdAt?: number;
}

interface SaasAuthContextValue {
  saasUser: SaasUser | null;
  saasTenant: SaasTenantSummary | null;
  isLoading: boolean;
  getAuthHeader: () => Promise<Record<string, string>>;
  loginWithEmail: (email: string, password: string) => Promise<{ user: SaasUser; tenant: SaasTenantSummary | null }>;
  loginWithGoogle: () => Promise<{ user: SaasUser; tenant: SaasTenantSummary | null }>;
  setSessionFromRegister: (token: string, user: SaasUser, tenant: SaasTenantSummary) => void;
  logout: () => Promise<void>;
}

const SaasAuthContext = createContext<SaasAuthContextValue>({
  saasUser: null,
  saasTenant: null,
  isLoading: true,
  getAuthHeader: async () => ({}),
  loginWithEmail: async () => {
    throw new Error('Auth provider not initialized');
  },
  loginWithGoogle: async () => {
    throw new Error('Auth provider not initialized');
  },
  setSessionFromRegister: () => {},
  logout: async () => {},
});

export function SaasAuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [saasUser, setSaasUser] = useState<SaasUser | null>(null);
  const [saasTenant, setSaasTenant] = useState<SaasTenantSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      setFirebaseUser(fbUser);
      setIsAuthReady(true);
    });
    return unsub;
  }, []);

  const getAuthHeader = useCallback(async (): Promise<Record<string, string>> => {
    const memToken = getSaasToken();
    if (memToken) {
      return { Authorization: `Bearer ${memToken}` };
    }
    if (auth.currentUser) {
      try {
        const idToken = await auth.currentUser.getIdToken();
        return { Authorization: `Bearer ${idToken}` };
      } catch {
        return {};
      }
    }
    return {};
  }, []);

  // Sync Firebase Google Auth session into SaaS session automatically
  useEffect(() => {
    if (!isAuthReady) return;
    if (getSaasToken()) {
      setIsLoading(false);
      return;
    }

    if (!firebaseUser) {
      setSaasUser(null);
      setSaasTenant(null);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const idToken = await firebaseUser.getIdToken();
        const res = await fetch('/api/saas/me', {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (!cancelled && res.ok) {
          const data = await res.json();
          setSaasUser(data.user || null);
          setSaasTenant(data.tenant || null);
        }
      } catch {
        // ignore network errors
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [firebaseUser, isAuthReady]);

  const loginWithEmail = useCallback(async (email: string, password: string) => {
    const res = await fetch('/api/saas/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Falha ao autenticar.');
    }
    setSaasToken(data.token);
    setSaasUser(data.user);
    setSaasTenant(data.tenant || null);
    return { user: data.user, tenant: data.tenant || null };
  }, []);

  const loginWithGoogle = useCallback(async () => {
    const provider = new GoogleAuthProvider();
    const cred = await signInWithPopup(auth, provider);
    const idToken = await cred.user.getIdToken();
    const res = await fetch('/api/saas/me', {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Falha ao validar conta Google.');
    }
    clearSaasToken();
    setSaasUser(data.user);
    setSaasTenant(data.tenant || null);
    return { user: data.user, tenant: data.tenant || null };
  }, []);

  const setSessionFromRegister = useCallback((token: string, user: SaasUser, tenant: SaasTenantSummary) => {
    setSaasToken(token);
    setSaasUser(user);
    setSaasTenant(tenant);
  }, []);

  const logout = useCallback(async () => {
    clearSaasToken();
    setSaasUser(null);
    setSaasTenant(null);
    try {
      if (auth.currentUser) {
        await fbSignOut(auth);
      }
    } catch {
      // ignore
    }
  }, []);

  return (
    <SaasAuthContext.Provider
      value={{
        saasUser,
        saasTenant,
        isLoading,
        getAuthHeader,
        loginWithEmail,
        loginWithGoogle,
        setSessionFromRegister,
        logout,
      }}
    >
      {children}
    </SaasAuthContext.Provider>
  );
}

export const useSaasAuth = () => useContext(SaasAuthContext);

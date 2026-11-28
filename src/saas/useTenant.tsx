import React, { createContext, useContext, useEffect, useState } from 'react';
import { getAuth, onAuthStateChanged, User } from 'firebase/auth';
import { getFirestore, doc, getDoc } from 'firebase/firestore';

interface TenantContextType {
  user: User | null;
  tenantId: string | null;
  trialStatus: 'active' | 'expired' | 'trial' | null;
  isLoading: boolean;
}

export const TenantContext = createContext<TenantContextType>({
  user: null,
  tenantId: null,
  trialStatus: null,
  isLoading: true,
});

export const TenantProvider = ({ children }: { children: React.ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [trialStatus, setTrialStatus] = useState<TenantContextType['trialStatus']>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const auth = getAuth();
    const db = getFirestore();

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setUser(user);
      if (user) {
        setTenantId(user.uid);
        const tenantDoc = await getDoc(doc(db, 'tenants', user.uid));
        if (tenantDoc.exists()) {
          const data = tenantDoc.data();
          const now = Date.now();
          if (data.status === 'active') {
            setTrialStatus('active');
          } else if (now > data.trialExpiresAt) {
            setTrialStatus('expired');
          } else {
            setTrialStatus('trial');
          }
        }
      } else {
        setTenantId(null);
        setTrialStatus(null);
      }
      setIsLoading(false);
    });

    return unsubscribe;
  }, []);

  const value = { user, tenantId, trialStatus, isLoading };

  return (
    <TenantContext.Provider value={value}>
      {children}
    </TenantContext.Provider>
  );
};

export const useTenant = () => useContext(TenantContext);

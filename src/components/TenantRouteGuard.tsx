import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ExternalLink, Copy, Check, Shield, Store, AlertTriangle, ArrowLeft } from 'lucide-react';
import { useStore } from '../store/useStore';
import { useSaasAuth } from '../saas/SaasAuthContext';

interface PublicTenantInfo {
  id: string;
  slug: string;
  name: string;
  segment: string;
  plan: 'starter' | 'pro' | 'enterprise';
  status: 'trial' | 'active' | 'suspended';
  trialExpired: boolean;
  daysRemaining: number;
  themeColor: string;
  logoUrl: string;
}

interface TenantRouteGuardProps {
  children: React.ReactNode;
  forcedTenantId?: string;
  showAdminBar?: boolean;
}

const PLAN_LABELS: Record<string, string> = {
  starter: 'Essencial',
  pro: 'Profissional',
  enterprise: 'Rede & Franquias',
};

export function TenantRouteGuard({ children, forcedTenantId, showAdminBar = false }: TenantRouteGuardProps) {
  const { slug } = useParams<{ slug?: string }>();
  const tenantId = (forcedTenantId || slug || 'default').toLowerCase();
  const switchTenant = useStore((s) => s.switchTenant);
  const { saasUser } = useSaasAuth();

  const [tenantMeta, setTenantMeta] = useState<PublicTenantInfo | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'not_found' | 'suspended'>('loading');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');

    (async () => {
      try {
        const res = await fetch(`/api/saas/tenants/${encodeURIComponent(tenantId)}/public`);
        if (cancelled) return;

        if (res.status === 404 && tenantId !== 'default') {
          setStatus('not_found');
          return;
        }

        if (res.ok) {
          const data: PublicTenantInfo = await res.json();
          setTenantMeta(data);
          if ((data.status === 'suspended' || data.trialExpired) && !saasUser?.isSuperAdmin) {
            setStatus('suspended');
            return;
          }
        }

        await switchTenant(tenantId);
        if (!cancelled) setStatus('ready');
      } catch {
        await switchTenant(tenantId);
        if (!cancelled) setStatus('ready');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [tenantId, switchTenant, saasUser?.isSuperAdmin]);

  const menuUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${tenantId === 'default' ? '/cardapio' : `/s/${tenantId}`}`
      : '';

  const handleCopyLink = () => {
    if (!menuUrl || !navigator.clipboard) return;
    navigator.clipboard.writeText(menuUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  if (status === 'loading') {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#FAF9F6] text-stone-800 font-[var(--font-saas-body)]">
        <div className="w-8 h-8 border-2 border-[#C2410C] border-t-transparent rounded-full animate-spin mb-3" />
        <p className="text-sm text-stone-500">Carregando ambiente da loja...</p>
      </div>
    );
  }

  if (status === 'not_found') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAF9F6] px-6 font-[var(--font-saas-body)]">
        <div className="max-w-md w-full bg-white border border-stone-200 rounded-xl p-8 text-center">
          <div className="w-12 h-12 mx-auto mb-4 rounded-lg bg-stone-100 flex items-center justify-center text-stone-600">
            <Store className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-stone-900 font-[var(--font-saas-display)] mb-2">
            Estabelecimento não encontrado
          </h1>
          <p className="text-sm text-stone-600 mb-6 leading-relaxed">
            O endereço <span className="font-mono text-stone-900">/s/{tenantId}</span> não corresponde a nenhuma loja ativa na plataforma.
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
            <Link
              to="/"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-stone-700 bg-stone-100 hover:bg-stone-200 rounded-lg transition-colors whitespace-nowrap"
            >
              <ArrowLeft className="w-4 h-4" />
              Voltar ao início
            </Link>
            <Link
              to="/cadastro"
              className="w-full sm:w-auto inline-flex items-center justify-center px-4 py-2.5 text-sm font-semibold text-white bg-[#C2410C] hover:bg-[#9A3412] rounded-lg transition-colors whitespace-nowrap"
            >
              Criar minha loja
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (status === 'suspended') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAF9F6] px-6 font-[var(--font-saas-body)]">
        <div className="max-w-md w-full bg-white border border-stone-200 rounded-xl p-8 text-center">
          <div className="w-12 h-12 mx-auto mb-4 rounded-lg bg-amber-50 flex items-center justify-center text-amber-700">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-stone-900 font-[var(--font-saas-display)] mb-2">
            {tenantMeta?.trialExpired ? 'Período de teste encerrado' : 'Estabelecimento temporariamente suspenso'}
          </h1>
          <p className="text-sm text-stone-600 mb-6 leading-relaxed">
            A loja <strong className="text-stone-900">{tenantMeta?.name}</strong> está aguardando regularização da assinatura para retomar os pedidos online.
          </p>
          <div className="flex items-center justify-center gap-3">
            <Link
              to="/"
              className="inline-flex items-center justify-center px-4 py-2.5 text-sm font-medium text-stone-700 bg-stone-100 hover:bg-stone-200 rounded-lg transition-colors whitespace-nowrap"
            >
              Ir para Eu Adoro Isso
            </Link>
            <Link
              to="/login"
              className="inline-flex items-center justify-center px-4 py-2.5 text-sm font-semibold text-white bg-[#C2410C] hover:bg-[#9A3412] rounded-lg transition-colors whitespace-nowrap"
            >
              Acessar conta
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      {showAdminBar && (
        <div className="bg-slate-950 text-slate-200 border-b border-slate-800 px-4 sm:px-6 h-11 flex items-center justify-between gap-4 text-xs font-[var(--font-saas-body)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <Link
              to="/"
              className="font-semibold text-white hover:text-amber-400 transition-colors whitespace-nowrap shrink-0 font-[var(--font-saas-display)]"
            >
              Eu Adoro Isso
            </Link>
            <span className="text-slate-600" aria-hidden="true">/</span>
            <span className="font-medium text-slate-100 truncate">
              {tenantMeta?.name || tenantId}
            </span>
            {tenantMeta && (
              <>
                <span className="hidden md:inline text-slate-600" aria-hidden="true">·</span>
                <span className="hidden md:inline text-slate-400 whitespace-nowrap">
                  Plano {PLAN_LABELS[tenantMeta.plan] || tenantMeta.plan}
                </span>
                {tenantMeta.status === 'trial' && (
                  <>
                    <span className="hidden sm:inline text-slate-600" aria-hidden="true">·</span>
                    <span className="hidden sm:inline text-amber-400 font-mono tabular-nums whitespace-nowrap">
                      {tenantMeta.daysRemaining}d de teste
                    </span>
                  </>
                )}
              </>
            )}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={handleCopyLink}
              className="inline-flex items-center gap-1.5 text-slate-300 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Link copiado' : 'Copiar link'}</span>
            </button>
            <Link
              to={tenantId === 'default' ? '/cardapio' : `/s/${tenantId}`}
              className="inline-flex items-center gap-1 text-slate-300 hover:text-white transition-colors whitespace-nowrap"
            >
              <span>Cardápio</span>
              <ExternalLink className="w-3 h-3" />
            </Link>
            <Link
              to="/superadmin"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded transition-colors whitespace-nowrap"
            >
              <Shield className="w-3 h-3 text-amber-400" />
              <span>Super Admin</span>
            </Link>
          </div>
        </div>
      )}
      {children}
    </>
  );
}

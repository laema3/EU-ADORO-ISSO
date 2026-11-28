import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  LayoutDashboard,
  Store,
  CreditCard,
  Plus,
  Search,
  ExternalLink,
  LogOut,
  Shield,
  Loader2,
  Trash2,
  X,
  RefreshCw,
} from 'lucide-react';
import { useSaasAuth } from '../saas/SaasAuthContext';

interface TenantWithStats {
  id: string;
  slug: string;
  name: string;
  segment: string;
  ownerName: string;
  ownerEmail: string;
  ownerPhone: string;
  plan: 'starter' | 'pro' | 'enterprise';
  status: 'trial' | 'active' | 'suspended';
  monthlyPrice: number;
  trialEndsAt: number;
  maxProducts: number;
  themeColor: string;
  customDomain: string;
  createdAt: number;
  stats: {
    orders: number;
    revenue: number;
    products: number;
    customers: number;
  };
}

interface OverviewKpis {
  totalTenants: number;
  activeTenants: number;
  trialTenants: number;
  suspendedTenants: number;
  mrr: number;
  totalOrders: number;
  totalGmv: number;
  totalProducts: number;
  totalCustomers: number;
}

interface PlanDef {
  id: 'starter' | 'pro' | 'enterprise';
  name: string;
  audience: string;
  monthlyPrice: number;
  maxProducts: number;
  maxTables: number;
  modules: string[];
}

const SEGMENT_LABELS: Record<string, string> = {
  padaria: 'Padaria',
  cafeteria: 'Cafeteria',
  hamburgueria: 'Hamburgueria',
  pizzaria: 'Pizzaria',
  restaurante: 'Restaurante',
  confeitaria: 'Confeitaria',
};

const PLAN_LABELS: Record<string, string> = {
  starter: 'Essencial',
  pro: 'Profissional',
  enterprise: 'Rede',
};

const STATUS_DISPLAY: Record<string, { label: string; color: string }> = {
  active: { label: 'Ativa', color: 'text-emerald-700' },
  trial: { label: 'Em teste', color: 'text-amber-700' },
  suspended: { label: 'Suspensa', color: 'text-red-700' },
};

const formatBRL = (val: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val || 0);

function toSlug(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
}

export default function SuperAdmin() {
  const { saasUser, isLoading: authLoading, getAuthHeader, loginWithEmail, loginWithGoogle, logout } = useSaasAuth();

  const [activeTab, setActiveTab] = useState<'overview' | 'tenants' | 'plans'>('overview');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [kpis, setKpis] = useState<OverviewKpis | null>(null);
  const [tenants, setTenants] = useState<TenantWithStats[]>([]);
  const [plans, setPlans] = useState<PlanDef[]>([]);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'trial' | 'suspended'>('all');

  // Create Tenant Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [newName, setNewName] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [newSegment, setNewSegment] = useState('padaria');
  const [newOwnerName, setNewOwnerName] = useState('');
  const [newOwnerEmail, setNewOwnerEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPlan, setNewPlan] = useState<'starter' | 'pro' | 'enterprise'>('pro');
  const [newStatus, setNewStatus] = useState<'trial' | 'active'>('active');

  // Inline Login form for unauthenticated visitors
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  // Action busy tracker & inline delete confirmation (iframe-safe)
  const [busyTenantId, setBusyTenantId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    document.title = 'Super Admin | Eu Adoro Isso SaaS';
  }, []);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const headers = await getAuthHeader();
      const res = await fetch('/api/saas/superadmin/overview', { headers });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Sem permissão para carregar dados do Super Admin.');
      }
      setKpis(data.kpis);
      setTenants(data.tenants || []);
      setPlans(data.plans || []);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar dados.');
    } finally {
      setLoading(false);
    }
  }, [getAuthHeader]);

  useEffect(() => {
    if (!authLoading && saasUser?.isSuperAdmin) {
      loadOverview();
    }
  }, [authLoading, saasUser?.isSuperAdmin, loadOverview]);

  const handleUpdateTenant = async (id: string, patch: Record<string, any>) => {
    setBusyTenantId(id);
    try {
      const headers = await getAuthHeader();
      const res = await fetch(`/api/saas/superadmin/tenants/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || 'Erro ao atualizar loja.');
      }
      await loadOverview();
    } catch (err: any) {
      setError(err?.message || 'Erro ao atualizar loja.');
    } finally {
      setBusyTenantId(null);
    }
  };

  const handleDeleteTenant = async (t: TenantWithStats) => {
    if (t.id === 'default') return;
    setConfirmDeleteId(null);
    setBusyTenantId(t.id);
    try {
      const headers = await getAuthHeader();
      const res = await fetch(`/api/saas/superadmin/tenants/${encodeURIComponent(t.id)}`, {
        method: 'DELETE',
        headers,
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || 'Erro ao excluir loja.');
      }
      await loadOverview();
    } catch (err: any) {
      setError(err?.message || 'Erro ao excluir loja.');
    } finally {
      setBusyTenantId(null);
    }
  };

  const handleCreateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError('');
    setCreating(true);
    try {
      const headers = await getAuthHeader();
      const res = await fetch('/api/saas/superadmin/tenants', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName,
          slug: toSlug(newSlug || newName),
          segment: newSegment,
          ownerName: newOwnerName || newName,
          ownerEmail: newOwnerEmail,
          password: newPassword,
          plan: newPlan,
          status: newStatus,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Erro ao provisionar loja.');
      }
      setShowCreateModal(false);
      setNewName('');
      setNewSlug('');
      setNewOwnerName('');
      setNewOwnerEmail('');
      setNewPassword('');
      await loadOverview();
    } catch (err: any) {
      setCreateError(err?.message || 'Falha ao criar loja.');
    } finally {
      setCreating(false);
    }
  };

  const handleMasterLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setLoginBusy(true);
    try {
      const res = await loginWithEmail(loginEmail, loginPassword);
      if (!res.user.isSuperAdmin) {
        setLoginError('Esta conta não possui permissão de Super Admin da plataforma.');
      }
    } catch (err: any) {
      setLoginError(err?.message || 'Falha na autenticação.');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleGoogleMasterLogin = async () => {
    setLoginError('');
    setLoginBusy(true);
    try {
      const res = await loginWithGoogle();
      if (!res.user.isSuperAdmin) {
        setLoginError('Apenas o administrador master da plataforma pode acessar o Super Admin.');
      }
    } catch (err: any) {
      setLoginError(err?.message || 'Falha ao autenticar com Google.');
    } finally {
      setLoginBusy(false);
    }
  };

  // Auth Gate for Super Admin Console
  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-600 font-[var(--font-saas-body)]">
        <Loader2 className="w-6 h-6 animate-spin mr-2" />
        <span className="text-sm">Verificando credenciais...</span>
      </div>
    );
  }

  if (!saasUser?.isSuperAdmin) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col font-[var(--font-saas-body)]">
        <header className="border-b border-slate-200 bg-white px-6 h-14 flex items-center justify-between">
          <Link to="/" className="text-base font-extrabold tracking-tight text-slate-950 font-[var(--font-saas-display)]">
            Eu Adoro Isso
          </Link>
          <Link to="/" className="text-xs font-medium text-slate-600 hover:text-slate-950">
            Voltar ao início
          </Link>
        </header>
        <main className="flex-1 flex items-center justify-center px-6 py-12">
          <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8">
            <div className="w-10 h-10 rounded-lg bg-slate-900 text-amber-400 flex items-center justify-center mb-4">
              <Shield className="w-5 h-5" />
            </div>
            <h1 className="text-xl font-bold text-slate-950 font-[var(--font-saas-display)] mb-1">
              Console Super Admin
            </h1>
            <p className="text-sm text-slate-600 mb-6">
              Acesso exclusivo ao proprietário da plataforma SaaS para gerenciar lojas assinantes, planos e faturamento.
            </p>

            {loginError && (
              <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {loginError}
              </div>
            )}

            <button
              type="button"
              onClick={handleGoogleMasterLogin}
              disabled={loginBusy}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer mb-5"
            >
              {loginBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4 text-amber-400" />}
              <span>Entrar com Google Master</span>
            </button>

            <div className="my-5 flex items-center gap-3 text-xs text-slate-400">
              <div className="flex-1 h-px bg-slate-200" />
              <span>ou credenciais master</span>
              <div className="flex-1 h-px bg-slate-200" />
            </div>

            <form onSubmit={handleMasterLogin} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">E-mail master</label>
                <input
                  type="email"
                  required
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="camillasites@gmail.com"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Senha</label>
                <input
                  type="password"
                  required
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
                />
              </div>
              <button
                type="submit"
                disabled={loginBusy}
                className="w-full py-2.5 px-4 text-sm font-semibold text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
              >
                Acessar com e-mail
              </button>
            </form>
          </div>
        </main>
      </div>
    );
  }

  const filteredTenants = tenants.filter((t) => {
    if (statusFilter !== 'all' && t.status !== statusFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        t.name.toLowerCase().includes(q) ||
        t.slug.toLowerCase().includes(q) ||
        t.ownerEmail.toLowerCase().includes(q) ||
        t.segment.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const breadcrumbLabel =
    activeTab === 'overview'
      ? 'Visão Geral'
      : activeTab === 'tenants'
      ? 'Lojas Assinantes'
      : 'Planos e Limites';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-[var(--font-saas-body)] flex">
      {/* Left Sidebar (256px desktop) */}
      <aside className="hidden md:flex w-64 shrink-0 flex-col bg-slate-950 text-slate-300 border-r border-slate-800">
        <div className="h-14 px-5 flex items-center border-b border-slate-800">
          <Link
            to="/"
            className="text-base font-extrabold tracking-tight text-white font-[var(--font-saas-display)] whitespace-nowrap"
          >
            Eu Adoro Isso
          </Link>
        </div>

        <nav className="flex-1 p-3 space-y-1 text-sm">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left transition-colors cursor-pointer ${
              activeTab === 'overview'
                ? 'bg-slate-800 text-white font-semibold'
                : 'text-slate-400 hover:text-white hover:bg-slate-900'
            }`}
          >
            <LayoutDashboard className="w-4 h-4 shrink-0" />
            <span>Visão Geral</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('tenants')}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left transition-colors cursor-pointer ${
              activeTab === 'tenants'
                ? 'bg-slate-800 text-white font-semibold'
                : 'text-slate-400 hover:text-white hover:bg-slate-900'
            }`}
          >
            <Store className="w-4 h-4 shrink-0" />
            <span>Lojas Assinantes</span>
            {kpis && (
              <span className="ml-auto text-xs font-mono tabular-nums text-slate-400">
                {kpis.totalTenants}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('plans')}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left transition-colors cursor-pointer ${
              activeTab === 'plans'
                ? 'bg-slate-800 text-white font-semibold'
                : 'text-slate-400 hover:text-white hover:bg-slate-900'
            }`}
          >
            <CreditCard className="w-4 h-4 shrink-0" />
            <span>Planos e Limites</span>
          </button>

          <div className="pt-4 mt-4 border-t border-slate-800 space-y-1">
            <Link
              to="/"
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-900 transition-colors"
            >
              <span>Landing Page SaaS</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
            <Link
              to="/cardapio"
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-900 transition-colors"
            >
              <span>Loja Demo</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </div>
        </nav>

        <div className="p-4 border-t border-slate-800 text-xs">
          <p className="font-semibold text-white truncate">{saasUser.name}</p>
          <p className="text-slate-400 truncate mb-3">{saasUser.email}</p>
          <button
            type="button"
            onClick={() => logout()}
            className="inline-flex items-center gap-1.5 text-slate-400 hover:text-white transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Encerrar sessão</span>
          </button>
        </div>
      </aside>

      {/* Main Content Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Breadcrumb Bar */}
        <header className="h-14 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="text-slate-500 whitespace-nowrap">Plataforma</span>
            <span className="text-slate-300" aria-hidden="true">/</span>
            <span className="font-semibold text-slate-950 truncate">{breadcrumbLabel}</span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={loadOverview}
              disabled={loading}
              className="p-2 text-slate-600 hover:text-slate-950 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
              title="Atualizar dados"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#C2410C] hover:bg-[#9A3412] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Nova Loja</span>
            </button>
          </div>
        </header>

        {/* Mobile Tab Switcher */}
        <div className="md:hidden bg-white border-b border-slate-200 px-4 py-2 flex items-center gap-2">
          {(['overview', 'tenants', 'plans'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveTab(tab)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
                activeTab === tab ? 'bg-slate-900 text-white' : 'text-slate-600'
              }`}
            >
              {tab === 'overview' ? 'Visão Geral' : tab === 'tenants' ? 'Lojas' : 'Planos'}
            </button>
          ))}
        </div>

        <main className="flex-1 p-6 max-w-7xl w-full mx-auto space-y-6">
          {error && (
            <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex items-center justify-between">
              <span>{error}</span>
              <button type="button" onClick={() => setError('')} className="text-red-500 hover:text-red-800">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* KPI Strip */}
          {(activeTab === 'overview' || activeTab === 'tenants') && (
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <p className="text-xs text-slate-500 mb-1">Receita Recorrente (MRR)</p>
                <p className="text-2xl font-bold text-slate-950 font-mono tabular-nums">
                  {kpis ? formatBRL(kpis.mrr) : '—'}
                </p>
                <p className="text-xs text-slate-500 mt-1.5 font-mono tabular-nums">
                  {kpis ? `${kpis.activeTenants} ativas · ${kpis.trialTenants} em teste` : 'Carregando'}
                </p>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <p className="text-xs text-slate-500 mb-1">Total de Estabelecimentos</p>
                <p className="text-2xl font-bold text-slate-950 font-mono tabular-nums">
                  {kpis ? kpis.totalTenants : '—'}
                </p>
                <p className="text-xs text-slate-500 mt-1.5 font-mono tabular-nums">
                  {kpis ? `${kpis.suspendedTenants} suspensas` : 'Carregando'}
                </p>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <p className="text-xs text-slate-500 mb-1">Pedidos na Plataforma</p>
                <p className="text-2xl font-bold text-slate-950 font-mono tabular-nums">
                  {kpis ? kpis.totalOrders : '—'}
                </p>
                <p className="text-xs text-slate-500 mt-1.5 font-mono tabular-nums">
                  {kpis ? `${kpis.totalProducts} produtos ativos` : 'Carregando'}
                </p>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <p className="text-xs text-slate-500 mb-1">Volume Transacionado (GMV)</p>
                <p className="text-2xl font-bold text-slate-950 font-mono tabular-nums">
                  {kpis ? formatBRL(kpis.totalGmv) : '—'}
                </p>
                <p className="text-xs text-slate-500 mt-1.5 font-mono tabular-nums">
                  {kpis ? `${kpis.totalCustomers} clientes finais` : 'Carregando'}
                </p>
              </div>
            </section>
          )}

          {/* Tenants Table */}
          {(activeTab === 'overview' || activeTab === 'tenants') && (
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
                  {(
                    [
                      { id: 'all', label: 'Todas' },
                      { id: 'active', label: 'Ativas' },
                      { id: 'trial', label: 'Em teste' },
                      { id: 'suspended', label: 'Suspensas' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setStatusFilter(f.id)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                        statusFilter === f.id
                          ? 'bg-white text-slate-950 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Buscar loja, slug ou e-mail..."
                    className="w-full pl-9 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-slate-400"
                  />
                </div>
              </div>

              {loading && tenants.length === 0 ? (
                <div className="p-6 space-y-3">
                  {[1, 2, 3].map((i) => (
                    <div key={i} className="h-11 bg-slate-100 rounded animate-pulse" />
                  ))}
                </div>
              ) : filteredTenants.length === 0 ? (
                <div className="p-10 text-center">
                  <p className="text-sm text-slate-600 mb-3">Nenhuma loja encontrada com os filtros atuais.</p>
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(true)}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#C2410C] hover:bg-[#9A3412] rounded-lg cursor-pointer"
                  >
                    Provisionar primeira loja
                  </button>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-500">
                        <th className="py-3 px-4">Estabelecimento</th>
                        <th className="py-3 px-4">Plano</th>
                        <th className="py-3 px-4">Situação</th>
                        <th className="py-3 px-4 text-right">Itens</th>
                        <th className="py-3 px-4 text-right">Pedidos</th>
                        <th className="py-3 px-4 text-right">GMV</th>
                        <th className="py-3 px-4">Acessos Rápidos</th>
                        <th className="py-3 px-4 text-right">Controles</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredTenants.map((t) => {
                        const isBusy = busyTenantId === t.id;
                        const menuUrl = t.id === 'default' ? '/cardapio' : `/s/${t.slug}`;
                        const adminUrl = t.id === 'default' ? '/admin' : `/s/${t.slug}/admin`;
                        const totemUrl = t.id === 'default' ? '/totem' : `/s/${t.slug}/totem`;
                        const tvUrl = t.id === 'default' ? '/tv' : `/s/${t.slug}/tv`;
                        const st = STATUS_DISPLAY[t.status] || { label: t.status, color: 'text-slate-600' };
                        const daysLeft = Math.max(0, Math.ceil((t.trialEndsAt - Date.now()) / (24 * 60 * 60 * 1000)));

                        return (
                          <tr key={t.id} className="hover:bg-slate-50/80 transition-colors">
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-2.5">
                                <div
                                  className="w-7 h-7 rounded flex items-center justify-center text-white font-bold text-[11px] shrink-0"
                                  style={{ backgroundColor: t.themeColor || '#c2410c' }}
                                >
                                  {t.name.slice(0, 2).toUpperCase()}
                                </div>
                                <div className="min-w-0">
                                  <p className="font-semibold text-slate-950 truncate max-w-[200px]">{t.name}</p>
                                  <p className="text-[11px] text-slate-500 font-mono truncate max-w-[200px]">
                                    {menuUrl} · {SEGMENT_LABELS[t.segment] || t.segment}
                                  </p>
                                </div>
                              </div>
                            </td>

                            <td className="py-3 px-4">
                              <select
                                disabled={isBusy}
                                value={t.plan}
                                onChange={(e) => handleUpdateTenant(t.id, { plan: e.target.value })}
                                className="text-xs bg-white border border-slate-200 rounded px-2 py-1 text-slate-800 focus:outline-none focus:border-slate-400"
                              >
                                <option value="starter">Essencial (R$ 97)</option>
                                <option value="pro">Profissional (R$ 197)</option>
                                <option value="enterprise">Rede (R$ 397)</option>
                              </select>
                            </td>

                            <td className="py-3 px-4">
                              <span className={`font-semibold ${st.color}`}>{st.label}</span>
                              {t.status === 'trial' && (
                                <span className="block text-[11px] text-slate-500 font-mono tabular-nums">
                                  {daysLeft}d restantes
                                </span>
                              )}
                            </td>

                            <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                              {t.stats.products}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                              {t.stats.orders}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900 font-medium">
                              {formatBRL(t.stats.revenue)}
                            </td>

                            <td className="py-3 px-4">
                              <div className="flex items-center gap-2.5 text-slate-700">
                                <Link to={menuUrl} className="hover:text-[#C2410C] hover:underline whitespace-nowrap">
                                  Cardápio
                                </Link>
                                <Link to={adminUrl} className="hover:text-[#C2410C] hover:underline whitespace-nowrap">
                                  Admin
                                </Link>
                                <Link to={totemUrl} className="hover:text-[#C2410C] hover:underline whitespace-nowrap">
                                  Totem
                                </Link>
                                <Link to={tvUrl} className="hover:text-[#C2410C] hover:underline whitespace-nowrap">
                                  TV
                                </Link>
                              </div>
                            </td>

                            <td className="py-3 px-4 text-right">
                              <div className="inline-flex items-center gap-2">
                                {t.status !== 'active' ? (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleUpdateTenant(t.id, { status: 'active' })}
                                    className="px-2.5 py-1 text-[11px] font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded transition-colors whitespace-nowrap cursor-pointer"
                                  >
                                    Ativar
                                  </button>
                                ) : (
                                  t.id !== 'default' && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => handleUpdateTenant(t.id, { status: 'suspended' })}
                                      className="px-2.5 py-1 text-[11px] font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 rounded transition-colors whitespace-nowrap cursor-pointer"
                                    >
                                      Suspender
                                    </button>
                                  )
                                )}

                                {t.status === 'trial' && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleUpdateTenant(t.id, { extendTrialDays: 14 })}
                                    className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded transition-colors whitespace-nowrap cursor-pointer"
                                  >
                                    +14d
                                  </button>
                                )}

                                {t.id !== 'default' && (
                                  confirmDeleteId === t.id ? (
                                    <div className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleDeleteTenant(t)}
                                        className="px-2 py-1 text-[11px] font-semibold text-white bg-red-600 hover:bg-red-700 rounded transition-colors cursor-pointer"
                                      >
                                        Confirmar
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteId(null)}
                                        className="px-2 py-1 text-[11px] font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded transition-colors cursor-pointer"
                                      >
                                        Cancelar
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => setConfirmDeleteId(t.id)}
                                      className="p-1 text-slate-400 hover:text-red-600 transition-colors cursor-pointer"
                                      title="Excluir loja"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {/* Plans Reference View */}
          {activeTab === 'plans' && (
            <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              {plans.map((p) => (
                <div key={p.id} className="bg-white border border-slate-200 rounded-lg p-6">
                  <div className="flex items-baseline justify-between mb-1">
                    <h3 className="text-lg font-bold text-slate-950 font-[var(--font-saas-display)]">{p.name}</h3>
                    <span className="text-lg font-bold font-mono tabular-nums text-slate-950">
                      {formatBRL(p.monthlyPrice)}/mês
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mb-5">{p.audience}</p>
                  <div className="text-xs text-slate-700 space-y-2 pt-4 border-t border-slate-100">
                    <div className="flex justify-between">
                      <span className="text-slate-500">Limite de produtos</span>
                      <span className="font-mono tabular-nums font-medium">{p.maxProducts}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Limite de mesas</span>
                      <span className="font-mono tabular-nums font-medium">{p.maxTables}</span>
                    </div>
                  </div>
                  <ul className="mt-4 pt-4 border-t border-slate-100 space-y-1.5 text-xs text-slate-600">
                    {p.modules.map((m) => (
                      <li key={m}>· {m}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          )}
        </main>
      </div>

      {/* Create Tenant Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-slate-950 font-[var(--font-saas-display)]">
                Provisionar Nova Loja
              </h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {createError && (
              <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {createError}
              </div>
            )}

            <form onSubmit={handleCreateTenant} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Nome da loja</label>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => {
                      setNewName(e.target.value);
                      setNewSlug(toSlug(e.target.value));
                    }}
                    placeholder="Padaria Central"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Slug (/s/...)</label>
                  <input
                    type="text"
                    required
                    value={newSlug}
                    onChange={(e) => setNewSlug(toSlug(e.target.value))}
                    placeholder="padaria-central"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Segmento</label>
                  <select
                    value={newSegment}
                    onChange={(e) => setNewSegment(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {Object.entries(SEGMENT_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Plano</label>
                  <select
                    value={newPlan}
                    onChange={(e) => setNewPlan(e.target.value as any)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="starter">Essencial</option>
                    <option value="pro">Profissional</option>
                    <option value="enterprise">Rede</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Status inicial</label>
                  <select
                    value={newStatus}
                    onChange={(e) => setNewStatus(e.target.value as any)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="active">Ativa</option>
                    <option value="trial">Teste 14 dias</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">E-mail do proprietário</label>
                  <input
                    type="email"
                    required
                    value={newOwnerEmail}
                    onChange={(e) => setNewOwnerEmail(e.target.value)}
                    placeholder="dono@loja.com.br"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Senha inicial</label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Mínimo 6 caracteres"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="pt-3 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#C2410C] hover:bg-[#9A3412] disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Criar e Provisionar</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

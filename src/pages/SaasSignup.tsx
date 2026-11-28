import React, { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, ArrowRight, ExternalLink, Loader2, Store, LayoutDashboard, Monitor, Tv, Bike } from 'lucide-react';
import { useSaasAuth, SaasTenantSummary } from '../saas/SaasAuthContext';

const SEGMENTS = [
  { id: 'padaria', label: 'Padaria & Confeitaria' },
  { id: 'cafeteria', label: 'Cafeteria Especial' },
  { id: 'hamburgueria', label: 'Hamburgueria' },
  { id: 'pizzaria', label: 'Pizzaria' },
  { id: 'restaurante', label: 'Restaurante' },
  { id: 'confeitaria', label: 'Confeitaria & Doceria' },
];

const BRAND_COLORS = [
  { hex: '#c2410c', label: 'Terracota' },
  { hex: '#b45309', label: 'Âmbar' },
  { hex: '#0f766e', label: 'Esmeralda' },
  { hex: '#1d4ed8', label: 'Azul Royal' },
  { hex: '#9f1239', label: 'Vinho' },
  { hex: '#18181b', label: 'Obsidiana' },
];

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

export default function SaasSignup() {
  const [searchParams] = useSearchParams();
  const initialPlan = (searchParams.get('plan') as 'starter' | 'pro' | 'enterprise') || 'pro';
  const { setSessionFromRegister } = useSaasAuth();

  const [companyName, setCompanyName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEditedManually, setSlugEditedManually] = useState(false);
  const [slugStatus, setSlugStatus] = useState<'idle' | 'checking' | 'available' | 'taken'>('idle');
  const [slugError, setSlugError] = useState('');

  const [segment, setSegment] = useState('padaria');
  const [plan, setPlan] = useState<'starter' | 'pro' | 'enterprise'>(
    ['starter', 'pro', 'enterprise'].includes(initialPlan) ? initialPlan : 'pro'
  );
  const [themeColor, setThemeColor] = useState('#c2410c');
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');
  const [password, setPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [createdTenant, setCreatedTenant] = useState<SaasTenantSummary | null>(null);

  useEffect(() => {
    document.title = 'Criar minha loja | Eu Adoro Isso SaaS';
  }, []);

  useEffect(() => {
    if (!slugEditedManually) {
      setSlug(toSlug(companyName));
    }
  }, [companyName, slugEditedManually]);

  useEffect(() => {
    const clean = toSlug(slug);
    if (!clean || clean.length < 3) {
      setSlugStatus('idle');
      setSlugError('');
      return;
    }

    let cancelled = false;
    setSlugStatus('checking');
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/saas/check-slug/${encodeURIComponent(clean)}`);
        const data = await res.json();
        if (cancelled) return;
        if (data.available) {
          setSlugStatus('available');
          setSlugError('');
        } else {
          setSlugStatus('taken');
          setSlugError(data.error || 'Endereço indisponível.');
        }
      } catch {
        if (!cancelled) setSlugStatus('idle');
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [slug]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      const res = await fetch('/api/saas/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName,
          slug: toSlug(slug),
          segment,
          plan,
          themeColor,
          ownerName,
          ownerEmail,
          ownerPhone,
          password,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Erro ao criar estabelecimento.');
      }

      setSessionFromRegister(data.token, data.user, data.tenant);
      setCreatedTenant(data.tenant);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível concluir o cadastro.');
    } finally {
      setSubmitting(false);
    }
  };

  if (createdTenant) {
    const base = `/s/${createdTenant.slug}`;
    return (
      <div className="min-h-screen bg-[#FAF9F6] text-stone-900 font-[var(--font-saas-body)] flex flex-col">
        <header className="border-b border-stone-200 bg-white">
          <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
            <Link to="/" className="text-lg font-extrabold tracking-tight text-stone-950 font-[var(--font-saas-display)] whitespace-nowrap">
              Eu Adoro Isso
            </Link>
            <Link
              to={`${base}/admin`}
              className="px-4 py-2 text-sm font-semibold text-white bg-[#C2410C] hover:bg-[#9A3412] rounded-lg transition-colors whitespace-nowrap"
            >
              Ir para o Painel Admin
            </Link>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center px-6 py-12">
          <div className="max-w-2xl w-full bg-white border border-stone-200 rounded-xl p-8 sm:p-10">
            <div className="w-11 h-11 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center mb-5">
              <Check className="w-6 h-6" />
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-stone-950 font-[var(--font-saas-display)] mb-2">
              {createdTenant.name} está no ar.
            </h1>
            <p className="text-sm text-stone-600 mb-6 leading-relaxed">
              Provisionamos seu banco de dados isolado, cardápio inicial do seu segmento, mesas com QR Code e 14 dias gratuitos de teste. Escolha por onde começar:
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-8">
              <Link
                to={`${base}/admin`}
                className="flex items-center justify-between p-4 rounded-lg border border-stone-900 bg-stone-950 text-white hover:bg-stone-900 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <LayoutDashboard className="w-5 h-5 text-amber-400" />
                  <div>
                    <p className="text-sm font-semibold">Painel Administrativo</p>
                    <p className="text-xs text-stone-400 font-mono">{base}/admin</p>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4" />
              </Link>

              <Link
                to={base}
                className="flex items-center justify-between p-4 rounded-lg border border-stone-200 bg-[#FAF9F6] hover:border-stone-400 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <Store className="w-5 h-5 text-[#C2410C]" />
                  <div>
                    <p className="text-sm font-semibold text-stone-950">Cardápio & Delivery</p>
                    <p className="text-xs text-stone-500 font-mono">{base}</p>
                  </div>
                </div>
                <ExternalLink className="w-4 h-4 text-stone-500" />
              </Link>

              <Link
                to={`${base}/totem`}
                className="flex items-center justify-between p-4 rounded-lg border border-stone-200 bg-[#FAF9F6] hover:border-stone-400 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <Monitor className="w-5 h-5 text-stone-700" />
                  <div>
                    <p className="text-sm font-semibold text-stone-950">Totem Autoatendimento</p>
                    <p className="text-xs text-stone-500 font-mono">{base}/totem</p>
                  </div>
                </div>
                <ExternalLink className="w-4 h-4 text-stone-500" />
              </Link>

              <Link
                to={`${base}/tv`}
                className="flex items-center justify-between p-4 rounded-lg border border-stone-200 bg-[#FAF9F6] hover:border-stone-400 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <Tv className="w-5 h-5 text-stone-700" />
                  <div>
                    <p className="text-sm font-semibold text-stone-950">Smart TV Indoor</p>
                    <p className="text-xs text-stone-500 font-mono">{base}/tv</p>
                  </div>
                </div>
                <ExternalLink className="w-4 h-4 text-stone-500" />
              </Link>
            </div>

            <div className="pt-5 border-t border-stone-200 flex items-center justify-between text-xs text-stone-500">
              <span>Portal do Motoboy disponível em <Link to={`${base}/motoboy`} className="font-mono text-stone-800 underline">{base}/motoboy</Link></span>
              <Link to="/" className="hover:text-stone-900">Voltar ao site</Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FAF9F6] text-stone-900 font-[var(--font-saas-body)]">
      <header className="border-b border-stone-200 bg-[#FAF9F6]">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <Link to="/" className="text-lg font-extrabold tracking-tight text-stone-950 font-[var(--font-saas-display)] whitespace-nowrap">
            Eu Adoro Isso
          </Link>
          <div className="flex items-center gap-6 text-sm">
            <span className="hidden sm:inline text-stone-500">Já possui uma loja?</span>
            <Link to="/login" className="font-semibold text-stone-900 hover:text-[#C2410C] transition-colors whitespace-nowrap">
              Entrar na conta
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-6 py-12 lg:py-16">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
          {/* Left column: Value & What gets provisioned */}
          <div className="lg:col-span-5">
            <p className="text-xs font-medium text-stone-500 mb-2">14 dias gratuitos · Sem cartão</p>
            <h1
              className="text-3xl sm:text-4xl font-bold tracking-tight text-stone-950 font-[var(--font-saas-display)] mb-4"
              style={{ textWrap: 'balance' }}
            >
              Crie o ambiente digital da sua loja agora.
            </h1>
            <p className="text-sm sm:text-base text-stone-600 leading-relaxed mb-8">
              Em segundos o sistema cria seu espaço multi-tenant isolado em Cloud SQL com tudo pronto para receber pedidos.
            </p>

            <div className="space-y-5 pt-6 border-t border-stone-200 text-sm">
              <div>
                <p className="font-semibold text-stone-950">01. Banco de dados isolado por loja</p>
                <p className="text-stone-600 mt-0.5">Produtos, pedidos, clientes e configurações pertencem exclusivamente à sua conta.</p>
              </div>
              <div>
                <p className="font-semibold text-stone-950">02. Catálogo inicial sob medida</p>
                <p className="text-stone-600 mt-0.5">Categorias, produtos, 6 mesas com QR Code e áreas de entrega já configurados para o seu ramo.</p>
              </div>
              <div>
                <p className="font-semibold text-stone-950">03. Todos os canais no mesmo endereço</p>
                <p className="text-stone-600 mt-0.5">Cardápio online, Totem touch, Smart TV indoor, Portal do Motoboy e Painel Admin liberados imediatamente.</p>
              </div>
            </div>
          </div>

          {/* Right column: Registration Form */}
          <div className="lg:col-span-7 bg-white border border-stone-200 rounded-xl p-6 sm:p-8">
            <form onSubmit={handleSubmit} className="space-y-5">
              {error && (
                <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
                  {error}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1.5">
                    Nome do estabelecimento
                  </label>
                  <input
                    type="text"
                    required
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="Ex: Café Aurora"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C2410C]/20 focus:border-[#C2410C]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1.5">
                    Segmento
                  </label>
                  <select
                    value={segment}
                    onChange={(e) => setSegment(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C2410C]/20 focus:border-[#C2410C]"
                  >
                    {SEGMENTS.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1.5">
                  Endereço personalizado da loja
                </label>
                <div className="flex items-center border border-stone-300 rounded-lg overflow-hidden focus-within:ring-2 focus-within:ring-[#C2410C]/20 focus-within:border-[#C2410C]">
                  <span className="px-3 py-2.5 text-xs font-mono text-stone-500 bg-stone-50 border-r border-stone-200 shrink-0">
                    /s/
                  </span>
                  <input
                    type="text"
                    required
                    value={slug}
                    onChange={(e) => {
                      setSlugEditedManually(true);
                      setSlug(toSlug(e.target.value));
                    }}
                    placeholder="cafe-aurora"
                    className="w-full px-3 py-2.5 text-sm font-mono text-stone-900 focus:outline-none"
                  />
                </div>
                <div className="mt-1.5 min-h-[18px] text-xs">
                  {slugStatus === 'checking' && <span className="text-stone-500">Verificando disponibilidade...</span>}
                  {slugStatus === 'available' && (
                    <span className="text-emerald-700 font-medium">Endereço disponível para uso imediato.</span>
                  )}
                  {slugStatus === 'taken' && <span className="text-red-600">{slugError}</span>}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1.5">
                    Plano inicial (14 dias grátis)
                  </label>
                  <div className="grid grid-cols-3 gap-1.5 p-1 bg-stone-100 rounded-lg">
                    {[
                      { id: 'starter', label: 'Essencial' },
                      { id: 'pro', label: 'Pro' },
                      { id: 'enterprise', label: 'Rede' },
                    ].map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setPlan(p.id as any)}
                        className={`py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                          plan === p.id
                            ? 'bg-white text-stone-950 shadow-sm'
                            : 'text-stone-600 hover:text-stone-900'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1.5">
                    Cor principal da marca
                  </label>
                  <div className="flex items-center gap-2.5 h-10">
                    {BRAND_COLORS.map((c) => (
                      <button
                        key={c.hex}
                        type="button"
                        title={c.label}
                        onClick={() => setThemeColor(c.hex)}
                        className={`w-7 h-7 rounded-full transition-transform cursor-pointer ${
                          themeColor === c.hex ? 'ring-2 ring-offset-2 ring-stone-900 scale-110' : 'opacity-80 hover:opacity-100'
                        }`}
                        style={{ backgroundColor: c.hex }}
                        aria-label={c.label}
                      />
                    ))}
                  </div>
                </div>
              </div>

              <div className="pt-4 border-t border-stone-200 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1.5">
                    Seu nome
                  </label>
                  <input
                    type="text"
                    required
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    placeholder="Nome completo"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C2410C]/20 focus:border-[#C2410C]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1.5">
                    WhatsApp (opcional)
                  </label>
                  <input
                    type="tel"
                    value={ownerPhone}
                    onChange={(e) => setOwnerPhone(e.target.value)}
                    placeholder="(11) 99999-9999"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C2410C]/20 focus:border-[#C2410C]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1.5">
                    E-mail de acesso ao painel
                  </label>
                  <input
                    type="email"
                    required
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                    placeholder="voce@sualoja.com.br"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C2410C]/20 focus:border-[#C2410C]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1.5">
                    Senha (mín. 6 caracteres)
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C2410C]/20 focus:border-[#C2410C]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || slugStatus === 'taken'}
                className="w-full py-3 px-4 text-sm font-semibold text-white bg-[#C2410C] hover:bg-[#9A3412] disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Provisionando sua loja...</span>
                  </>
                ) : (
                  <>
                    <span>Criar minha loja gratuitamente</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          </div>
        </div>
      </main>
    </div>
  );
}

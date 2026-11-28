import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  ExternalLink,
  Monitor,
  Smartphone,
  Tv,
  QrCode,
  Bike,
  Bot,
  LayoutDashboard,
  Store,
} from 'lucide-react';
import heroBakeryImg from '../assets/images/saas_hero_bakery_counter_1795807564899.jpg';
import tableQrImg from '../assets/images/saas_table_qr_experience_1795807566016.jpg';

interface PublicStore {
  id: string;
  slug: string;
  name: string;
  segment: string;
  plan: string;
  status: string;
  themeColor: string;
  logoUrl: string;
  productsCount: number;
  menuPath: string;
  adminPath: string;
  totemPath: string;
  tvPath: string;
}

interface SaasPlan {
  id: 'starter' | 'pro' | 'enterprise';
  name: string;
  audience: string;
  monthlyPrice: number;
  maxProducts: number;
  maxTables: number;
  modules: string[];
  limits: {
    products: string;
    channels: string;
    tvAndKiosk: string;
    aiAssistant: string;
    customDomain: string;
  };
}

const SEGMENT_LABELS: Record<string, string> = {
  padaria: 'Padaria & Confeitaria',
  cafeteria: 'Cafeteria Especial',
  hamburgueria: 'Hamburgueria',
  pizzaria: 'Pizzaria',
  restaurante: 'Restaurante',
  confeitaria: 'Confeitaria',
};

const PLAN_LABELS: Record<string, string> = {
  starter: 'Essencial',
  pro: 'Profissional',
  enterprise: 'Rede & Franquias',
};

const CAPABILITIES = [
  {
    num: '01',
    title: 'Cardápio Digital & Delivery Próprio',
    description:
      'Receba pedidos direto no seu endereço exclusivo sem pagar comissão por venda. Cálculo automático de frete por faixa de CEP, cupons de desconto e agendamento de entrega.',
    icon: Smartphone,
    span: 'lg:col-span-2',
  },
  {
    num: '02',
    title: 'Totem de Autoatendimento',
    description:
      'Interface touch ampliada para tablets e totens de balcão com impressão térmica automática e zero fila no caixa.',
    icon: Monitor,
    span: 'lg:col-span-1',
  },
  {
    num: '03',
    title: 'Mesas com QR Code e Chamada',
    description:
      'Gere QR Codes individuais por mesa, acompanhe conta aberta em tempo real e receba alertas de chamada de atendente ou fechamento.',
    icon: QrCode,
    span: 'lg:col-span-1',
  },
  {
    num: '04',
    title: 'Smart TV Indoor & Fornada Quentinha',
    description:
      'Transforme qualquer TV da loja em painel digital de vitrine, chamada de senhas por voz e avisos programados de fornada saindo do forno.',
    icon: Tv,
    span: 'lg:col-span-2',
  },
  {
    num: '05',
    title: 'Portal do Motoboy com Rastreamento',
    description:
      'Despacho direto para entregadores próprios com aceite por PIN, atualização de status em tempo real e rastreamento ao vivo para o cliente.',
    icon: Bike,
    span: 'lg:col-span-1',
  },
  {
    num: '06',
    title: 'Assistente Virtual com IA do Seu Cardápio',
    description:
      'Atendimento automatizado treinado exclusivamente com os produtos, preços e horários reais do seu estabelecimento.',
    icon: Bot,
    span: 'lg:col-span-2',
  },
];

export default function SaasLanding() {
  const [stores, setStores] = useState<PublicStore[]>([]);
  const [plans, setPlans] = useState<SaasPlan[]>([]);
  const [loadingStores, setLoadingStores] = useState(true);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [tableImgFailed, setTableImgFailed] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');

  useEffect(() => {
    document.title = 'Eu Adoro Isso — Plataforma SaaS de Cardápio Digital, Delivery, Totem e Smart TV';

    fetch('/api/saas/public-stores')
      .then((r) => (r.ok ? r.json() : { stores: [] }))
      .then((d) => setStores(Array.isArray(d.stores) ? d.stores : []))
      .catch(() => {})
      .finally(() => setLoadingStores(false));

    fetch('/api/saas/plans')
      .then((r) => (r.ok ? r.json() : { plans: [] }))
      .then((d) => setPlans(Array.isArray(d.plans) ? d.plans : []))
      .catch(() => {});
  }, []);

  const filteredStores = selectedCategory === 'all'
    ? stores
    : stores.filter((s) => s.segment === selectedCategory);

  return (
    <div className="min-h-screen bg-[#FAF9F6] text-stone-900 font-[var(--font-saas-body)]">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-40 bg-[#FAF9F6]/95 backdrop-blur-sm border-b border-stone-200/80">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <Link
            to="/"
            className="text-lg font-extrabold tracking-tight text-stone-950 whitespace-nowrap shrink-0 font-[var(--font-saas-display)]"
          >
            Eu Adoro Isso
          </Link>

          {/* Zone 2: 4-5 concise single-line text nav links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-stone-600">
            <a href="#recursos" className="hover:text-stone-950 transition-colors whitespace-nowrap shrink-0">
              Recursos
            </a>
            <a href="#lojas" className="hover:text-stone-950 transition-colors whitespace-nowrap shrink-0">
              Lojas ao vivo
            </a>
            <a href="#planos" className="hover:text-stone-950 transition-colors whitespace-nowrap shrink-0">
              Planos
            </a>
            <Link to="/login" className="hover:text-stone-950 transition-colors whitespace-nowrap shrink-0">
              Entrar
            </Link>
            <Link to="/superadmin" className="hover:text-stone-950 transition-colors whitespace-nowrap shrink-0">
              Super Admin
            </Link>
          </nav>

          {/* Zone 3: 1 primary CTA action */}
          <div className="flex items-center shrink-0">
            <Link
              to="/cadastro"
              className="px-4 py-2 text-sm font-semibold text-white bg-[#C2410C] hover:bg-[#9A3412] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Criar minha loja
            </Link>
          </div>
        </div>
      </header>

      <main>
        {/* Hero Section: Balanced 2-column editorial split */}
        <section className="max-w-7xl mx-auto px-6 pt-12 pb-16 lg:pt-16 lg:pb-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-xs font-medium text-stone-500 mb-4">
                Plataforma Multi-Lojas · Padarias, Cafeterias, Restaurantes e Delivery
              </p>

              <h1
                className="font-extrabold tracking-tight text-stone-950 font-[var(--font-saas-display)] leading-[1.08] mb-5"
                style={{ fontSize: 'clamp(2.25rem, 4vw, 3.65rem)', textWrap: 'balance' }}
              >
                Toda a operação do seu salão e delivery em um único sistema.
              </h1>

              <p className="text-base sm:text-lg text-stone-600 leading-relaxed max-w-xl mb-8">
                Crie o ambiente exclusivo da sua marca em menos de dois minutos. Cardápio digital sem comissão, totem de autoatendimento, mesas com QR Code, Smart TV indoor e gestão de motoboys totalmente isolados no seu banco de dados.
              </p>

              <div className="flex flex-wrap items-center gap-5">
                <Link
                  to="/cadastro"
                  className="inline-flex items-center gap-2 px-6 py-3.5 text-sm font-semibold text-white bg-[#C2410C] hover:bg-[#9A3412] rounded-lg transition-colors whitespace-nowrap"
                >
                  <span>Criar minha loja grátis</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
                <Link
                  to="/cardapio"
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-stone-800 hover:text-[#C2410C] transition-colors whitespace-nowrap"
                >
                  <span>Abrir cardápio de demonstração</span>
                  <ExternalLink className="w-4 h-4" />
                </Link>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="w-full h-full min-h-[280px] sm:min-h-[360px] rounded-xl overflow-hidden border border-stone-200 bg-stone-100">
                {!heroImgFailed ? (
                  <img
                    src={heroBakeryImg}
                    alt="Balcão moderno de padaria e cafeteria com totem de autoatendimento digital e vitrine artesanal"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center bg-gradient-to-br from-stone-100 to-stone-200">
                    <Store className="w-10 h-10 text-stone-500 mb-3" />
                    <p className="text-sm font-semibold text-stone-700">Operação Omnichannel Eu Adoro Isso</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Full-width 4-column proof strip cleanly positioned below the hero split */}
          <div className="mt-12 pt-8 border-t border-stone-200 grid grid-cols-2 lg:grid-cols-4 gap-8">
            <div>
              <p className="text-2xl sm:text-3xl font-bold text-stone-950 font-mono tabular-nums">0%</p>
              <p className="text-sm text-stone-600 mt-1">Comissão sobre pedidos do seu delivery e balcão</p>
            </div>
            <div>
              <p className="text-2xl sm:text-3xl font-bold text-stone-950 font-mono tabular-nums">6 canais</p>
              <p className="text-sm text-stone-600 mt-1">Cardápio, Delivery, Mesas QR, Totem, TV e Motoboy</p>
            </div>
            <div>
              <p className="text-2xl sm:text-3xl font-bold text-stone-950 font-mono tabular-nums">14 dias</p>
              <p className="text-sm text-stone-600 mt-1">Teste gratuito completo sem cartão de crédito</p>
            </div>
            <div>
              <p className="text-2xl sm:text-3xl font-bold text-stone-950 font-mono tabular-nums">100%</p>
              <p className="text-sm text-stone-600 mt-1">Isolamento de catálogo, pedidos e clientes por loja</p>
            </div>
          </div>
        </section>

        {/* Capabilities Asymmetric Bento Grid */}
        <section id="recursos" className="border-t border-stone-200 bg-white py-20">
          <div className="max-w-7xl mx-auto px-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-end mb-14">
              <div className="lg:col-span-7">
                <p className="text-xs font-medium text-stone-500 mb-2">Arquitetura completa</p>
                <h2
                  className="text-3xl sm:text-4xl font-bold tracking-tight text-stone-950 font-[var(--font-saas-display)]"
                  style={{ textWrap: 'balance' }}
                >
                  Um painel administrativo controlando todos os pontos de venda.
                </h2>
              </div>
              <div className="lg:col-span-5">
                <p className="text-sm sm:text-base text-stone-600 leading-relaxed">
                  Cada estabelecimento recebe endereço próprio, identidade visual personalizada e sincronização instantânea entre cozinha, caixa, mesas e tela da TV.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              {CAPABILITIES.map((cap) => {
                const Icon = cap.icon;
                return (
                  <div
                    key={cap.num}
                    className={`${cap.span} bg-[#FAF9F6] border border-stone-200 rounded-xl p-7 flex flex-col justify-between`}
                  >
                    <div>
                      <div className="flex items-center justify-between mb-6">
                        <span className="text-xs font-mono text-stone-500 tabular-nums">{cap.num}.</span>
                        <Icon className="w-5 h-5 text-[#C2410C]" />
                      </div>
                      <h3 className="text-lg font-bold text-stone-950 font-[var(--font-saas-display)] mb-2.5">
                        {cap.title}
                      </h3>
                      <p className="text-sm text-stone-600 leading-relaxed">{cap.description}</p>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Editorial Visual Feature Split */}
            <div className="mt-14 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center pt-14 border-t border-stone-200">
              <div className="lg:col-span-5">
                <div className="aspect-[4/3] rounded-xl overflow-hidden border border-stone-200 bg-stone-100">
                  {!tableImgFailed ? (
                    <img
                      src={tableQrImg}
                      alt="Mesa de cafeteria com placa minimalista de QR Code ao lado de café especial e croissant"
                      referrerPolicy="no-referrer"
                      onError={() => setTableImgFailed(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-stone-100 text-stone-500">
                      <QrCode className="w-10 h-10" />
                    </div>
                  )}
                </div>
              </div>
              <div className="lg:col-span-7">
                <p className="text-xs font-medium text-stone-500 mb-2">Do cadastro ao primeiro pedido</p>
                <h3
                  className="text-2xl sm:text-3xl font-bold tracking-tight text-stone-950 font-[var(--font-saas-display)] mb-4"
                  style={{ textWrap: 'balance' }}
                >
                  Provisionamento instantâneo por segmento de negócio.
                </h3>
                <p className="text-sm sm:text-base text-stone-600 leading-relaxed mb-6">
                  Ao escolher o ramo do seu negócio — Padaria, Cafeteria, Hamburgueria, Pizzaria, Restaurante ou Confeitaria — o sistema já provisiona categorias, produtos de exemplo, mesas numeradas e faixas de entrega prontos para editar e publicar na hora.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 pt-6 border-t border-stone-200">
                  <div>
                    <p className="text-sm font-semibold text-stone-950">01. Escolha seu slug</p>
                    <p className="text-xs text-stone-600 mt-1">Endereço limpo no formato /s/sua-loja com cores e logo próprios.</p>
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-stone-950">02. Personalize itens</p>
                    <p className="text-xs text-stone-600 mt-1">Edite preços, adicionais, horários e taxas de bairro pelo Admin.</p>
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-stone-950">03. Opere nos canais</p>
                    <p className="text-xs text-stone-600 mt-1">Imprima os QR Codes das mesas, ligue a TV e divulgue o link.</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Live Multi-Tenant Directory with iFood-style Category Filter Bar */}
        <section id="lojas" className="border-t border-stone-200 bg-[#FAF9F6] py-20">
          <div className="max-w-7xl mx-auto px-6">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
              <div>
                <p className="text-xs font-medium text-stone-500 mb-2">Ambiente Multi-Tenant Real</p>
                <h2 className="text-3xl font-bold tracking-tight text-stone-950 font-[var(--font-saas-display)]">
                  Lojas ativas na plataforma
                </h2>
              </div>
              <Link
                to="/cadastro"
                className="text-sm font-semibold text-[#C2410C] hover:text-[#9A3412] transition-colors whitespace-nowrap"
              >
                Cadastrar nova loja →
              </Link>
            </div>

            {/* iFood-style Horizontal Category Filter Bar */}
            <div className="flex items-center gap-2 overflow-x-auto pb-4 mb-8 custom-scrollbar">
              <button
                type="button"
                onClick={() => setSelectedCategory('all')}
                className={`px-4 py-2.5 rounded-full text-xs font-bold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedCategory === 'all'
                    ? 'bg-stone-950 text-white shadow-md'
                    : 'bg-white text-stone-700 border border-stone-200 hover:border-stone-400'
                }`}
              >
                Todas as Lojas ({stores.length})
              </button>
              {Object.entries(SEGMENT_LABELS).map(([key, label]) => {
                const count = stores.filter((s) => s.segment === key).length;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSelectedCategory(key)}
                    className={`px-4 py-2.5 rounded-full text-xs font-bold transition-all whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-2 ${
                      selectedCategory === key
                        ? 'bg-[#C2410C] text-white shadow-md'
                        : 'bg-white text-stone-700 border border-stone-200 hover:border-stone-400'
                    }`}
                  >
                    <span>{label}</span>
                    <span className={`px-1.5 py-0.5 rounded-full text-[10px] ${selectedCategory === key ? 'bg-white/20 text-white' : 'bg-stone-100 text-stone-600'}`}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            {loadingStores ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-44 rounded-xl bg-white border border-stone-200 animate-pulse" />
                ))}
              </div>
            ) : filteredStores.length === 0 ? (
              <div className="bg-white border border-stone-200 rounded-xl p-10 text-center">
                <p className="text-sm text-stone-600 mb-4">Nenhuma loja encontrada nesta categoria no momento.</p>
                <button
                  type="button"
                  onClick={() => setSelectedCategory('all')}
                  className="inline-flex items-center px-4 py-2 text-sm font-semibold text-white bg-[#C2410C] hover:bg-[#9A3412] rounded-lg cursor-pointer"
                >
                  Ver todas as lojas
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {filteredStores.map((store) => (
                  <div
                    key={store.id}
                    className="bg-white border border-stone-200 rounded-xl p-6 flex flex-col justify-between hover:shadow-lg transition-shadow"
                  >
                    <div>
                      <div className="flex items-center gap-3 mb-3">
                        <div
                          className="w-10 h-10 rounded-lg flex items-center justify-center text-white font-bold text-sm shrink-0 shadow-sm"
                          style={{ backgroundColor: store.themeColor || '#c2410c' }}
                        >
                          {store.name.slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <h3 className="text-base font-bold text-stone-950 truncate font-[var(--font-saas-display)]">
                            {store.name}
                          </h3>
                          <p className="text-xs text-stone-500 font-mono truncate">{store.menuPath}</p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 text-xs text-stone-500 mb-5">
                        <span className="font-semibold text-stone-700 bg-stone-100 px-2 py-0.5 rounded-md">{SEGMENT_LABELS[store.segment] || store.segment}</span>
                        <span aria-hidden="true">·</span>
                        <span>{PLAN_LABELS[store.plan] || store.plan}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{store.productsCount} itens</span>
                      </div>
                    </div>

                    <div className="pt-4 border-t border-stone-100 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-semibold">
                      <Link
                        to={store.menuPath}
                        className="text-[#C2410C] hover:underline whitespace-nowrap"
                      >
                        Cardápio
                      </Link>
                      <Link
                        to={store.totemPath}
                        className="text-stone-700 hover:text-stone-950 hover:underline whitespace-nowrap"
                      >
                        Totem
                      </Link>
                      <Link
                        to={store.tvPath}
                        className="text-stone-700 hover:text-stone-950 hover:underline whitespace-nowrap"
                      >
                        Smart TV
                      </Link>
                      <Link
                        to={store.adminPath}
                        className="text-stone-700 hover:text-stone-950 hover:underline whitespace-nowrap ml-auto inline-flex items-center gap-1"
                      >
                        <LayoutDashboard className="w-3.5 h-3.5" />
                        <span>Admin</span>
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Pricing Section */}
        <section id="planos" className="border-t border-stone-200 bg-white py-20">
          <div className="max-w-7xl mx-auto px-6">
            <div className="max-w-2xl mb-12">
              <p className="text-xs font-medium text-stone-500 mb-2">Assinatura fixa mensal</p>
              <h2
                className="text-3xl sm:text-4xl font-bold tracking-tight text-stone-950 font-[var(--font-saas-display)] mb-3"
                style={{ textWrap: 'balance' }}
              >
                Preços transparentes, sem taxas escondidas por pedido.
              </h2>
              <p className="text-sm sm:text-base text-stone-600">
                Comece com 14 dias grátis em qualquer plano e mude de faixa conforme sua operação crescer.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {(plans.length > 0 ? plans : []).map((plan) => {
                const isFeatured = plan.id === 'pro';
                return (
                  <div
                    key={plan.id}
                    className={`rounded-xl p-7 flex flex-col justify-between border ${
                      isFeatured
                        ? 'bg-stone-950 text-stone-100 border-stone-900'
                        : 'bg-[#FAF9F6] text-stone-900 border-stone-200'
                    }`}
                  >
                    <div>
                      <div className="flex items-baseline justify-between gap-4 mb-2">
                        <h3 className="text-xl font-bold font-[var(--font-saas-display)]">{plan.name}</h3>
                        {isFeatured && (
                          <span className="text-xs font-medium text-amber-400 whitespace-nowrap">Mais escolhido</span>
                        )}
                      </div>
                      <p className={`text-sm mb-6 ${isFeatured ? 'text-stone-400' : 'text-stone-600'}`}>
                        {plan.audience}
                      </p>

                      <div className="flex items-baseline gap-1.5 pb-6 mb-6 border-b border-current/10">
                        <span className="text-sm font-medium opacity-75">R$</span>
                        <span className="text-4xl font-bold font-mono tabular-nums">{plan.monthlyPrice}</span>
                        <span className="text-sm opacity-70">/mês</span>
                      </div>

                      <dl className="space-y-3 text-sm mb-8">
                        <div className="flex items-center justify-between gap-4">
                          <dt className={isFeatured ? 'text-stone-400' : 'text-stone-500'}>Catálogo</dt>
                          <dd className="font-medium font-mono tabular-nums text-right">{plan.limits.products}</dd>
                        </div>
                        <div className="flex items-center justify-between gap-4">
                          <dt className={isFeatured ? 'text-stone-400' : 'text-stone-500'}>Canais</dt>
                          <dd className="font-medium text-right">{plan.limits.channels}</dd>
                        </div>
                        <div className="flex items-center justify-between gap-4">
                          <dt className={isFeatured ? 'text-stone-400' : 'text-stone-500'}>TV & Totem</dt>
                          <dd className="font-medium text-right">{plan.limits.tvAndKiosk}</dd>
                        </div>
                        <div className="flex items-center justify-between gap-4">
                          <dt className={isFeatured ? 'text-stone-400' : 'text-stone-500'}>Assistente IA</dt>
                          <dd className="font-medium text-right">{plan.limits.aiAssistant}</dd>
                        </div>
                        <div className="flex items-center justify-between gap-4">
                          <dt className={isFeatured ? 'text-stone-400' : 'text-stone-500'}>Endereço</dt>
                          <dd className="font-medium text-right">{plan.limits.customDomain}</dd>
                        </div>
                      </dl>
                    </div>

                    <Link
                      to={`/cadastro?plan=${plan.id}`}
                      className={`w-full inline-flex items-center justify-center px-4 py-3 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap ${
                        isFeatured
                          ? 'bg-[#C2410C] hover:bg-[#EA580C] text-white'
                          : 'bg-stone-900 hover:bg-stone-800 text-white'
                      }`}
                    >
                      Começar 14 dias grátis
                    </Link>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-stone-200 bg-[#FAF9F6] py-10">
        <div className="max-w-7xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-stone-500">
          <div className="flex items-center gap-3">
            <span className="font-bold text-stone-900 font-[var(--font-saas-display)]">Eu Adoro Isso</span>
            <span aria-hidden="true">·</span>
            <span>© {new Date().getFullYear()} Plataforma SaaS Multi-Lojas</span>
          </div>
          <div className="flex items-center gap-6">
            <Link to="/cardapio" className="hover:text-stone-900 transition-colors">
              Loja Demo
            </Link>
            <Link to="/login" className="hover:text-stone-900 transition-colors">
              Login
            </Link>
            <Link to="/superadmin" className="hover:text-stone-900 transition-colors">
              Super Admin
            </Link>
            <Link to="/privacidade" className="hover:text-stone-900 transition-colors">
              Privacidade
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}

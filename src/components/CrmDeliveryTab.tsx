import React, { useEffect, useMemo, useState } from 'react';
import {
  Users,
  Crown,
  Repeat,
  Clock,
  Gift,
  Send,
  Search,
  Download,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  TicketPercent,
  Sparkles,
  MessageCircle,
  TrendingUp,
} from 'lucide-react';
import { apiFetch } from '../lib/tenantFetch';
import { formatCurrency } from '../lib/utils';

interface CrmCustomer {
  id: string;
  name: string;
  phone: string;
  email: string;
  neighborhood: string;
  source: string;
  totalOrders: number;
  totalSpent: number;
  avgTicket: number;
  lastOrderAt: number | null;
  daysSinceLastOrder: number | null;
  createdAt: number;
  favoriteProduct: string;
  loyaltyPoints: number;
  loyaltyLifetimePoints: number;
  segments: string[];
}

interface CrmCampaign {
  id: string;
  name: string;
  segment: string;
  messageTemplate: string;
  couponCode: string;
  targetCount: number;
  sentCount: number;
  status: string;
  createdAt: number;
}

interface CrmCoupon {
  id: string;
  code: string;
  description?: string;
  discountType: string;
  discountValue: number;
}

interface CrmSummary {
  tenantId: string;
  storeName: string;
  storeSlug: string;
  kpis: {
    totalCustomers: number;
    totalRevenue: number;
    avgTicket: number;
    repeatRate: number;
    vipCount: number;
    inactiveCount: number;
    newCount: number;
    loyaltyReadyCount: number;
    noOrdersCount: number;
    frequentCount: number;
  };
  customers: CrmCustomer[];
  coupons: CrmCoupon[];
  campaigns: CrmCampaign[];
  loyaltyConfig: any;
}

const SEGMENT_META: Array<{ id: string; label: string; description: string }> = [
  { id: 'all', label: 'Todos', description: 'Base completa de clientes' },
  { id: 'vip', label: 'VIPs', description: '5+ pedidos ou R$ 150+ gastos' },
  { id: 'frequent', label: 'Frequentes', description: '2 ou mais pedidos' },
  { id: 'inactive', label: 'Sumidos (15+ dias)', description: 'Ideais para reativação' },
  { id: 'loyalty_ready', label: 'Prontos p/ Resgate', description: 'Já atingiram a meta de fidelidade' },
  { id: 'new', label: 'Novos', description: 'Cadastrados nos últimos 14 dias' },
  { id: 'no_orders', label: 'Leads sem Pedido', description: 'Cadastrados que ainda não pediram' },
];

const MESSAGE_PRESETS: Array<{ id: string; label: string; segment: string; text: string }> = [
  {
    id: 'reactivate',
    label: 'Reativar Sumidos',
    segment: 'inactive',
    text: 'Olá {nome}! 😊 Sentimos sua falta aqui na *{loja}*! Que tal matar a saudade de *{produto_favorito}* hoje? {cupom_frase} Peça rapidinho no nosso cardápio: {link}',
  },
  {
    id: 'vip',
    label: 'Mimo para VIPs',
    segment: 'vip',
    text: 'Oi {nome}, você é cliente VIP da *{loja}*! 🌟 Como agradecimento pela preferência, liberamos uma condição especial para o seu próximo pedido. {cupom_frase} Acesse: {link}',
  },
  {
    id: 'loyalty',
    label: 'Aviso de Resgate Fidelidade',
    segment: 'loyalty_ready',
    text: '🎉 Olá {nome}! Você já acumulou *{pontos} pontos* na *{loja}* e desbloqueou sua recompensa de fidelidade! Peça hoje mesmo e resgate direto no carrinho: {link}',
  },
  {
    id: 'first_order',
    label: 'Converter Lead (1º Pedido)',
    segment: 'no_orders',
    text: 'Olá {nome}! 👋 Vi que você se cadastrou na *{loja}*. Que tal fazer seu primeiro pedido hoje? {cupom_frase} Confira nosso cardápio fresquinho: {link}',
  },
];

function formatWhatsAppPhone(phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.startsWith('55') ? digits : `55${digits}`;
}

export const CrmDeliveryTab: React.FC = () => {
  const [summary, setSummary] = useState<CrmSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedSegment, setSelectedSegment] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');

  // Campaign Builder
  const [campaignName, setCampaignName] = useState('Campanha de Reativação Delivery');
  const [campaignCoupon, setCampaignCoupon] = useState('');
  const [messageTemplate, setMessageTemplate] = useState(MESSAGE_PRESETS[0].text);
  const [activeCampaignId, setActiveCampaignId] = useState<string | null>(null);
  const [savingCampaign, setSavingCampaign] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [sentToIds, setSentToIds] = useState<Record<string, boolean>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadSummary = async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/growth/crm/summary', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setSummary(data);
      }
    } catch (err) {
      console.error('Erro ao carregar CRM:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSummary();
  }, []);

  const storeMenuUrl = useMemo(() => {
    if (typeof window === 'undefined') return '';
    const slug = summary?.storeSlug;
    return slug ? `${window.location.origin}/s/${slug}` : window.location.origin;
  }, [summary?.storeSlug]);

  const filteredCustomers = useMemo(() => {
    const list = summary?.customers || [];
    const q = searchTerm.trim().toLowerCase();
    return list.filter((c) => {
      if (selectedSegment !== 'all' && !c.segments.includes(selectedSegment)) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        (c.neighborhood || '').toLowerCase().includes(q) ||
        (c.favoriteProduct || '').toLowerCase().includes(q)
      );
    });
  }, [summary?.customers, selectedSegment, searchTerm]);

  const segmentCounts: Record<string, number> = useMemo(() => {
    const k = summary?.kpis;
    return {
      all: k?.totalCustomers || 0,
      vip: k?.vipCount || 0,
      frequent: k?.frequentCount || 0,
      inactive: k?.inactiveCount || 0,
      loyalty_ready: k?.loyaltyReadyCount || 0,
      new: k?.newCount || 0,
      no_orders: k?.noOrdersCount || 0,
    };
  }, [summary?.kpis]);

  const buildPersonalizedMessage = (customer: CrmCustomer): string => {
    const firstName = (customer.name || 'Cliente').trim().split(/\s+/)[0];
    const storeName = summary?.storeName || 'Nossa Loja';
    const fav = customer.favoriteProduct || 'nossos destaques fresquinhos';
    const couponPhrase = campaignCoupon
      ? `Use o cupom *${campaignCoupon}* para garantir desconto especial!`
      : '';
    return messageTemplate
      .replace(/\{nome\}/gi, firstName)
      .replace(/\{loja\}/gi, storeName)
      .replace(/\{produto_favorito\}/gi, fav)
      .replace(/\{cupom\}/gi, campaignCoupon || '')
      .replace(/\{cupom_frase\}/gi, couponPhrase)
      .replace(/\{pontos\}/gi, String(customer.loyaltyPoints || 0))
      .replace(/\{link\}/gi, storeMenuUrl)
      .replace(/\s{2,}/g, ' ')
      .trim();
  };

  const handleApplyPreset = (preset: (typeof MESSAGE_PRESETS)[number]) => {
    setSelectedSegment(preset.segment);
    setCampaignName(preset.label);
    setMessageTemplate(preset.text);
    setActiveCampaignId(null);
  };

  const handleSaveCampaign = async () => {
    if (!campaignName.trim() || !messageTemplate.trim()) {
      setFeedback({ type: 'error', text: 'Preencha o nome e o texto da campanha antes de salvar.' });
      return;
    }
    setSavingCampaign(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/growth/crm/campaigns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: campaignName.trim(),
          segment: selectedSegment,
          messageTemplate: messageTemplate.trim(),
          couponCode: campaignCoupon,
          targetCount: filteredCustomers.length,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao salvar campanha');
      setActiveCampaignId(data.campaign?.id || null);
      setFeedback({ type: 'success', text: `Campanha "${campaignName.trim()}" salva! Agora envie pelo WhatsApp para os clientes abaixo.` });
      await loadSummary();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Falha ao salvar campanha.' });
    } finally {
      setSavingCampaign(false);
    }
  };

  const handleTrackWhatsappClick = async (customerId: string) => {
    setSentToIds((prev) => ({ ...prev, [customerId]: true }));
    if (activeCampaignId) {
      try {
        await apiFetch(`/api/growth/crm/campaigns/${activeCampaignId}/sent`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ increment: 1 }),
        });
        setSummary((prev) =>
          prev
            ? {
                ...prev,
                campaigns: prev.campaigns.map((c) =>
                  c.id === activeCampaignId ? { ...c, sentCount: Number(c.sentCount || 0) + 1 } : c
                ),
              }
            : prev
        );
      } catch {}
    }
  };

  const handleDeleteCampaign = async (id: string) => {
    try {
      const res = await apiFetch(`/api/growth/crm/campaigns/${id}`, { method: 'DELETE' });
      if (res.ok) {
        setConfirmDeleteId(null);
        if (activeCampaignId === id) setActiveCampaignId(null);
        await loadSummary();
      }
    } catch {}
  };

  const handleExportCsv = () => {
    const rows = [
      ['Nome', 'WhatsApp', 'Bairro', 'Pedidos', 'Total Gasto (R$)', 'Ticket Medio (R$)', 'Produto Favorito', 'Pontos Fidelidade', 'Segmentos'],
      ...filteredCustomers.map((c) => [
        c.name,
        c.phone,
        c.neighborhood || '',
        String(c.totalOrders),
        c.totalSpent.toFixed(2).replace('.', ','),
        c.avgTicket.toFixed(2).replace('.', ','),
        c.favoriteProduct || '',
        String(c.loyaltyPoints || 0),
        c.segments.join(' | '),
      ]),
    ];
    const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `crm_clientes_${selectedSegment}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading && !summary) {
    return (
      <div className="bg-white rounded-2xl border border-stone-200 p-10 text-center text-stone-500">
        <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-3 text-orange-600" />
        <p className="text-sm font-semibold">Carregando inteligência de CRM e base de clientes...</p>
      </div>
    );
  }

  const kpis = summary?.kpis;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-stone-900 tracking-tight">CRM para Delivery & Remarketing</h2>
          <p className="text-sm text-stone-500 mt-0.5">
            Acesso direto à sua base de clientes, segmentação automática por comportamento e campanhas via WhatsApp.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadSummary}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-stone-200 bg-white hover:bg-stone-50 text-stone-700 text-xs font-bold cursor-pointer transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredCustomers.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-bold cursor-pointer transition-colors disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Exportar CSV ({filteredCustomers.length})
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
        <div className="bg-white rounded-2xl border border-stone-200 p-4 shadow-xs">
          <div className="flex items-center justify-between text-stone-500 text-xs font-bold mb-1">
            <span>Base de Clientes</span>
            <Users className="w-4 h-4 text-orange-600" />
          </div>
          <p className="text-2xl font-black text-stone-900">{kpis?.totalCustomers || 0}</p>
          <p className="text-[11px] text-stone-400 mt-0.5">100% seus, sem intermediários</p>
        </div>
        <div className="bg-white rounded-2xl border border-stone-200 p-4 shadow-xs">
          <div className="flex items-center justify-between text-stone-500 text-xs font-bold mb-1">
            <span>Taxa de Recompra</span>
            <Repeat className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-2xl font-black text-emerald-700">{kpis?.repeatRate || 0}%</p>
          <p className="text-[11px] text-stone-400 mt-0.5">{kpis?.frequentCount || 0} clientes recorrentes</p>
        </div>
        <div className="bg-white rounded-2xl border border-stone-200 p-4 shadow-xs">
          <div className="flex items-center justify-between text-stone-500 text-xs font-bold mb-1">
            <span>Clientes VIP</span>
            <Crown className="w-4 h-4 text-amber-500" />
          </div>
          <p className="text-2xl font-black text-stone-900">{kpis?.vipCount || 0}</p>
          <p className="text-[11px] text-stone-400 mt-0.5">Maior faturamento da loja</p>
        </div>
        <div className="bg-white rounded-2xl border border-stone-200 p-4 shadow-xs">
          <div className="flex items-center justify-between text-stone-500 text-xs font-bold mb-1">
            <span>Sumidos (+15d)</span>
            <Clock className="w-4 h-4 text-rose-500" />
          </div>
          <p className="text-2xl font-black text-rose-600">{kpis?.inactiveCount || 0}</p>
          <p className="text-[11px] text-stone-400 mt-0.5">Oportunidade de reativação</p>
        </div>
        <div className="bg-white rounded-2xl border border-stone-200 p-4 shadow-xs col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between text-stone-500 text-xs font-bold mb-1">
            <span>Ticket Médio CRM</span>
            <TrendingUp className="w-4 h-4 text-indigo-600" />
          </div>
          <p className="text-2xl font-black text-stone-900">{formatCurrency(kpis?.avgTicket || 0)}</p>
          <p className="text-[11px] text-stone-400 mt-0.5">Total: {formatCurrency(kpis?.totalRevenue || 0)}</p>
        </div>
      </div>

      {/* Segment Filter Bar */}
      <div className="bg-white rounded-2xl border border-stone-200 p-4 shadow-xs">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-black text-stone-800 uppercase tracking-wide">Segmentação Inteligente (RFM)</h3>
          <span className="text-xs text-stone-500 font-medium">
            Clique em um público para filtrar e disparar remarketing
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2">
          {SEGMENT_META.map((seg) => {
            const active = selectedSegment === seg.id;
            const count = segmentCounts[seg.id] || 0;
            return (
              <button
                key={seg.id}
                type="button"
                onClick={() => setSelectedSegment(seg.id)}
                className={`text-left p-3 rounded-xl border transition-all cursor-pointer ${
                  active
                    ? 'bg-orange-600 border-orange-600 text-white shadow-sm'
                    : 'bg-stone-50 border-stone-200 text-stone-700 hover:border-orange-300 hover:bg-orange-50/40'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-bold truncate">{seg.label}</span>
                  <span
                    className={`text-[11px] font-black px-1.5 py-0.5 rounded-md ${
                      active ? 'bg-white/20 text-white' : 'bg-stone-200 text-stone-700'
                    }`}
                  >
                    {count}
                  </span>
                </div>
                <p className={`text-[10px] mt-1 line-clamp-1 ${active ? 'text-orange-100' : 'text-stone-400'}`}>
                  {seg.description}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Remarketing Campaign Composer + Saved Campaigns */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white rounded-2xl border border-stone-200 p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                <Send className="w-4 h-4 text-orange-600" />
                Construtor de Campanha de Remarketing
              </h3>
              <p className="text-xs text-stone-500">
                Personalize sua oferta. Cada botão do WhatsApp abaixo preenche automaticamente o nome e produto favorito do cliente.
              </p>
            </div>
          </div>

          {/* Ready-made templates */}
          <div className="flex flex-wrap gap-2">
            {MESSAGE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleApplyPreset(preset)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-xs font-bold cursor-pointer transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                {preset.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-stone-600 mb-1">Nome da Campanha</label>
              <input
                type="text"
                value={campaignName}
                onChange={(e) => setCampaignName(e.target.value)}
                placeholder="Ex: Reativação Fim de Semana"
                className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-600 mb-1 flex items-center gap-1">
                <TicketPercent className="w-3.5 h-3.5 text-orange-600" />
                Anexar Cupom Ativo (Opcional)
              </label>
              <select
                value={campaignCoupon}
                onChange={(e) => setCampaignCoupon(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-500"
              >
                <option value="">Sem cupom anexado</option>
                {(summary?.coupons || []).map((cpn) => (
                  <option key={cpn.id} value={cpn.code}>
                    {cpn.code} ({cpn.discountType === 'fixed' ? formatCurrency(cpn.discountValue) : `${cpn.discountValue}%`})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-bold text-stone-600">Mensagem Personalizada (WhatsApp)</label>
              <span className="text-[11px] text-stone-400">
                Variáveis: {'{nome}'}, {'{loja}'}, {'{produto_favorito}'}, {'{cupom_frase}'}, {'{pontos}'}, {'{link}'}
              </span>
            </div>
            <textarea
              rows={4}
              value={messageTemplate}
              onChange={(e) => setMessageTemplate(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
            />
          </div>

          {feedback && (
            <div
              className={`p-3 rounded-xl text-xs font-bold flex items-center gap-2 ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  : 'bg-red-50 text-red-700 border border-red-200'
              }`}
            >
              {feedback.type === 'success' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
              <span>{feedback.text}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-xs text-stone-500 font-medium">
              Público atual: <strong className="text-stone-900">{filteredCustomers.length} cliente(s)</strong>
            </span>
            <button
              type="button"
              disabled={savingCampaign}
              onClick={handleSaveCampaign}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-black cursor-pointer transition-colors disabled:opacity-50"
            >
              <Plus className="w-4 h-4" />
              {savingCampaign ? 'Salvando...' : 'Salvar Campanha no Histórico'}
            </button>
          </div>
        </div>

        {/* Saved Campaigns History */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-stone-200 p-5 shadow-xs flex flex-col">
          <h3 className="text-base font-black text-stone-900 mb-1">Campanhas Salvas</h3>
          <p className="text-xs text-stone-500 mb-4">
            Clique em uma campanha para reutilizá-la e contabilizar os disparos no WhatsApp.
          </p>

          <div className="space-y-2.5 flex-1 overflow-y-auto max-h-72 pr-1">
            {(summary?.campaigns || []).length === 0 ? (
              <div className="border border-dashed border-stone-200 rounded-xl p-6 text-center text-stone-400 text-xs">
                Nenhuma campanha salva ainda. Crie sua primeira campanha de remarketing ao lado.
              </div>
            ) : (
              (summary?.campaigns || []).map((camp) => {
                const isSelected = activeCampaignId === camp.id;
                return (
                  <div
                    key={camp.id}
                    className={`p-3 rounded-xl border transition-all ${
                      isSelected ? 'border-orange-500 bg-orange-50/50' : 'border-stone-200 bg-stone-50/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveCampaignId(camp.id);
                          setCampaignName(camp.name);
                          setSelectedSegment(camp.segment || 'all');
                          setMessageTemplate(camp.messageTemplate);
                          setCampaignCoupon(camp.couponCode || '');
                        }}
                        className="text-left flex-1 cursor-pointer"
                      >
                        <div className="font-bold text-sm text-stone-900">{camp.name}</div>
                        <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] text-stone-500">
                          <span>Público: {SEGMENT_META.find((s) => s.id === camp.segment)?.label || camp.segment}</span>
                          <span>•</span>
                          <span className="font-bold text-emerald-700">{camp.sentCount || 0} enviado(s)</span>
                          {camp.couponCode && (
                            <>
                              <span>•</span>
                              <span className="font-mono font-bold text-orange-700">{camp.couponCode}</span>
                            </>
                          )}
                        </div>
                      </button>

                      {confirmDeleteId === camp.id ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDeleteCampaign(camp.id)}
                            className="px-2 py-1 rounded-lg bg-red-600 text-white text-[11px] font-bold cursor-pointer"
                          >
                            Excluir
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 rounded-lg bg-stone-200 text-stone-700 text-[11px] font-bold cursor-pointer"
                          >
                            Não
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(camp.id)}
                          className="p-1.5 text-stone-400 hover:text-red-600 rounded-lg cursor-pointer"
                          title="Excluir campanha"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Customer Action Table */}
      <div className="bg-white rounded-2xl border border-stone-200 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-stone-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-black text-stone-900">
              Clientes do Segmento: {SEGMENT_META.find((s) => s.id === selectedSegment)?.label}
            </h3>
            <p className="text-xs text-stone-500">
              {filteredCustomers.length} cliente(s) pronto(s) para relacionamento direto.
            </p>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar nome, telefone ou produto..."
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-stone-200 text-xs focus:outline-none focus:ring-2 focus:ring-orange-500"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-stone-50 text-[11px] uppercase tracking-wider text-stone-500 border-b border-stone-200">
                <th className="py-3 px-4 font-bold">Cliente</th>
                <th className="py-3 px-4 font-bold">Pedidos & LTV</th>
                <th className="py-3 px-4 font-bold">Última Compra</th>
                <th className="py-3 px-4 font-bold">Item Favorito</th>
                <th className="py-3 px-4 font-bold">Fidelidade</th>
                <th className="py-3 px-4 font-bold text-right">Disparo WhatsApp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 text-sm">
              {filteredCustomers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 px-4 text-center text-stone-400 text-sm">
                    Nenhum cliente encontrado neste segmento. Assim que seus clientes fizerem pedidos ou cadastros no cardápio, eles aparecerão aqui automaticamente.
                  </td>
                </tr>
              ) : (
                filteredCustomers.map((c) => {
                  const cleanWa = formatWhatsAppPhone(c.phone);
                  const personalizedMsg = buildPersonalizedMessage(c);
                  const waHref = cleanWa
                    ? `https://wa.me/${cleanWa}?text=${encodeURIComponent(personalizedMsg)}`
                    : '';
                  const alreadySent = Boolean(sentToIds[c.id]);

                  return (
                    <tr key={c.id} className="hover:bg-stone-50/70 transition-colors">
                      <td className="py-3 px-4">
                        <div className="font-bold text-stone-900">{c.name}</div>
                        <div className="text-xs text-stone-500">{c.phone || 'Sem telefone'}{c.neighborhood ? ` • ${c.neighborhood}` : ''}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-black text-stone-900">{formatCurrency(c.totalSpent)}</div>
                        <div className="text-xs text-stone-500">{c.totalOrders} pedido(s) • TM {formatCurrency(c.avgTicket)}</div>
                      </td>
                      <td className="py-3 px-4">
                        {c.daysSinceLastOrder === null ? (
                          <span className="text-xs text-stone-400 font-medium">Sem pedidos ainda</span>
                        ) : c.daysSinceLastOrder === 0 ? (
                          <span className="text-xs font-bold text-emerald-700">Hoje</span>
                        ) : (
                          <span className={`text-xs font-bold ${c.daysSinceLastOrder >= 15 ? 'text-rose-600' : 'text-stone-700'}`}>
                            Há {c.daysSinceLastOrder} dia(s)
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <span className="text-xs text-stone-700 font-medium">
                          {c.favoriteProduct || '—'}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="inline-flex items-center gap-1 text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-lg">
                          <Gift className="w-3.5 h-3.5 text-amber-600" />
                          <span>{c.loyaltyPoints} pts</span>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right">
                        {waHref ? (
                          <a
                            href={waHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => handleTrackWhatsappClick(c.id)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                              alreadySent
                                ? 'bg-stone-100 text-stone-600 border border-stone-200'
                                : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs'
                            }`}
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>{alreadySent ? 'Enviado (Reenviar)' : 'Enviar Oferta'}</span>
                          </a>
                        ) : (
                          <span className="text-xs text-stone-400">Sem WhatsApp</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default CrmDeliveryTab;

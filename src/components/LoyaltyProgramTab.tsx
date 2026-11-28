import React, { useEffect, useState } from 'react';
import {
  Gift,
  Award,
  Sparkles,
  Save,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Plus,
  Minus,
  History,
  MessageCircle,
  Trophy,
  Users,
} from 'lucide-react';
import { apiFetch } from '../lib/tenantFetch';
import { formatCurrency } from '../lib/utils';

interface LoyaltyConfig {
  id: string;
  enabled: boolean;
  programName: string;
  mode: 'points' | 'stamps';
  pointsPerReal: number;
  minOrderValue: number;
  rewardThreshold: number;
  rewardType: 'fixed' | 'percent';
  rewardValue: number;
  rewardDescription: string;
  welcomeBonus: number;
}

interface LoyaltyMember {
  id: string;
  name: string;
  phone: string;
  totalOrders: number;
  totalSpent: number;
  loyaltyPoints: number;
  loyaltyLifetimePoints: number;
  progressPercent: number;
  canRedeem: boolean;
}

interface LoyaltyTx {
  id: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  orderId: string;
  type: 'earn' | 'redeem' | 'bonus' | 'adjust';
  points: number;
  description: string;
  createdAt: number;
}

interface LedgerResponse {
  config: LoyaltyConfig;
  kpis: {
    activeMembers: number;
    totalCustomers: number;
    readyToRedeem: number;
    totalPointsInCirculation: number;
    totalIssued: number;
    totalRedeemed: number;
    redemptionsCount: number;
  };
  members: LoyaltyMember[];
  transactions: LoyaltyTx[];
}

export const LoyaltyProgramTab: React.FC = () => {
  const [ledger, setLedger] = useState<LedgerResponse | null>(null);
  const [config, setConfig] = useState<LoyaltyConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Manual point adjustment state
  const [adjustCustomerId, setAdjustCustomerId] = useState<string | null>(null);
  const [adjustAmount, setAdjustAmount] = useState<string>('10');
  const [adjustReason, setAdjustReason] = useState<string>('Bônus especial de fidelidade');
  const [adjusting, setAdjusting] = useState(false);

  const loadData = async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/growth/loyalty/ledger', { cache: 'no-store' });
      if (res.ok) {
        const data: LedgerResponse = await res.json();
        setLedger(data);
        setConfig(data.config);
      }
    } catch (err) {
      console.error('Erro ao carregar fidelidade:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/growth/loyalty/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao salvar configuração');
      setConfig(data.config);
      setFeedback({ type: 'success', text: 'Regras do Programa de Fidelidade salvas e ativas no cardápio!' });
      await loadData();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Falha ao salvar.' });
    } finally {
      setSaving(false);
    }
  };

  const handleAdjustPoints = async (customerId: string, sign: 1 | -1) => {
    const qty = Math.abs(Math.round(Number(adjustAmount || 0)));
    if (!qty) return;
    setAdjusting(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/growth/loyalty/adjust', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId,
          pointsDelta: sign * qty,
          description: adjustReason.trim() || (sign > 0 ? 'Crédito manual pelo painel' : 'Débito manual pelo painel'),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao ajustar saldo');
      setAdjustCustomerId(null);
      setFeedback({
        type: 'success',
        text: `Saldo atualizado com sucesso (${sign > 0 ? '+' : '-'}${qty} ${config?.mode === 'stamps' ? 'selos' : 'pontos'}).`,
      });
      await loadData();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Erro ao ajustar pontos.' });
    } finally {
      setAdjusting(false);
    }
  };

  if (loading && !config) {
    return (
      <div className="bg-white rounded-2xl border border-stone-200 p-10 text-center text-stone-500">
        <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-3 text-orange-600" />
        <p className="text-sm font-semibold">Carregando Programa de Fidelidade...</p>
      </div>
    );
  }

  const unitLabel = config?.mode === 'stamps' ? 'selos' : 'pontos';
  const kpis = ledger?.kpis;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-stone-900 tracking-tight">Programa de Fidelidade para Delivery</h2>
          <p className="text-sm text-stone-500 mt-0.5">
            Recompense clientes recorrentes automaticamente a cada pedido e incentive a recompra direto no cardápio digital.
          </p>
        </div>
        <button
          type="button"
          onClick={loadData}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-stone-200 bg-white hover:bg-stone-50 text-stone-700 text-xs font-bold cursor-pointer transition-colors self-start"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Atualizar Dados
        </button>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-stone-200 p-4 shadow-xs">
          <div className="flex items-center justify-between text-stone-500 text-xs font-bold mb-1">
            <span>Membros Ativos</span>
            <Users className="w-4 h-4 text-orange-600" />
          </div>
          <p className="text-2xl font-black text-stone-900">{kpis?.activeMembers || 0}</p>
          <p className="text-[11px] text-stone-400 mt-0.5">de {kpis?.totalCustomers || 0} clientes cadastrados</p>
        </div>
        <div className="bg-white rounded-2xl border border-stone-200 p-4 shadow-xs">
          <div className="flex items-center justify-between text-stone-500 text-xs font-bold mb-1">
            <span>Prontos p/ Resgate</span>
            <Gift className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-2xl font-black text-emerald-700">{kpis?.readyToRedeem || 0}</p>
          <p className="text-[11px] text-stone-400 mt-0.5">Clientes com meta batida</p>
        </div>
        <div className="bg-white rounded-2xl border border-stone-200 p-4 shadow-xs">
          <div className="flex items-center justify-between text-stone-500 text-xs font-bold mb-1">
            <span>Saldo em Circulação</span>
            <Award className="w-4 h-4 text-amber-500" />
          </div>
          <p className="text-2xl font-black text-stone-900">
            {kpis?.totalPointsInCirculation || 0} <span className="text-sm font-bold text-stone-400">{unitLabel}</span>
          </p>
          <p className="text-[11px] text-stone-400 mt-0.5">+{kpis?.totalIssued || 0} emitidos no histórico</p>
        </div>
        <div className="bg-white rounded-2xl border border-stone-200 p-4 shadow-xs">
          <div className="flex items-center justify-between text-stone-500 text-xs font-bold mb-1">
            <span>Resgates Feitos</span>
            <Trophy className="w-4 h-4 text-indigo-600" />
          </div>
          <p className="text-2xl font-black text-stone-900">{kpis?.redemptionsCount || 0}</p>
          <p className="text-[11px] text-stone-400 mt-0.5">{kpis?.totalRedeemed || 0} {unitLabel} convertidos em vendas</p>
        </div>
      </div>

      {/* Config Form + Live Card Preview */}
      {config && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form onSubmit={handleSaveConfig} className="lg:col-span-7 bg-white rounded-2xl border border-stone-200 p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-4 border-b border-stone-100 pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900">Regras do Clube Fidelidade</h3>
                <p className="text-xs text-stone-500">Defina como seus clientes acumulam e resgatam descontos no checkout.</p>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(config.enabled)}
                  onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
                  className="w-4 h-4 accent-orange-600 rounded"
                />
                <span className={`text-xs font-black ${config.enabled ? 'text-emerald-700' : 'text-stone-400'}`}>
                  {config.enabled ? 'Ativo na Loja' : 'Desativado'}
                </span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-bold text-stone-600 mb-1">Nome do Programa</label>
                <input
                  type="text"
                  value={config.programName}
                  onChange={(e) => setConfig({ ...config, programName: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-stone-600 mb-1">Modalidade de Acúmulo</label>
                <select
                  value={config.mode}
                  onChange={(e) => {
                    const nextMode = e.target.value === 'stamps' ? 'stamps' : 'points';
                    setConfig({
                      ...config,
                      mode: nextMode,
                      rewardThreshold: nextMode === 'stamps' ? 10 : 100,
                      welcomeBonus: nextMode === 'stamps' ? 1 : 10,
                    });
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-500"
                >
                  <option value="points">Pontos por Real gasto (ex: R$ 1 = 1 ponto)</option>
                  <option value="stamps">Cartela de Selos por Pedido (ex: 10 pedidos = prêmio)</option>
                </select>
              </div>

              {config.mode === 'points' && (
                <div>
                  <label className="block text-xs font-bold text-stone-600 mb-1">Pontos por R$ 1,00 gasto</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    value={config.pointsPerReal}
                    onChange={(e) => setConfig({ ...config, pointsPerReal: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-stone-600 mb-1">Pedido Mínimo para Pontuar (R$)</label>
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={config.minOrderValue}
                  onChange={(e) => setConfig({ ...config, minOrderValue: Number(e.target.value) })}
                  className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-600 mb-1">
                  Meta para Resgate ({unitLabel})
                </label>
                <input
                  type="number"
                  min="1"
                  value={config.rewardThreshold}
                  onChange={(e) => setConfig({ ...config, rewardThreshold: Math.max(1, Number(e.target.value)) })}
                  className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-600 mb-1">
                  Bônus de Boas-Vindas (1º pedido)
                </label>
                <input
                  type="number"
                  min="0"
                  value={config.welcomeBonus}
                  onChange={(e) => setConfig({ ...config, welcomeBonus: Math.max(0, Number(e.target.value)) })}
                  className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-600 mb-1">Tipo da Recompensa</label>
                <select
                  value={config.rewardType}
                  onChange={(e) => {
                    const rt = e.target.value === 'percent' ? 'percent' : 'fixed';
                    setConfig({
                      ...config,
                      rewardType: rt,
                      rewardDescription:
                        rt === 'percent'
                          ? `${config.rewardValue}% de desconto no próximo pedido`
                          : `${formatCurrency(config.rewardValue)} de desconto no próximo pedido`,
                    });
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-500"
                >
                  <option value="fixed">Desconto Fixo em Reais (R$)</option>
                  <option value="percent">Desconto Percentual (%)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-600 mb-1">
                  Valor da Recompensa ({config.rewardType === 'percent' ? '%' : 'R$'})
                </label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={config.rewardValue}
                  onChange={(e) => {
                    const val = Math.max(1, Number(e.target.value));
                    setConfig({
                      ...config,
                      rewardValue: val,
                      rewardDescription:
                        config.rewardType === 'percent'
                          ? `${val}% de desconto no próximo pedido`
                          : `${formatCurrency(val)} de desconto no próximo pedido`,
                    });
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-stone-600 mb-1">Descrição exibida ao cliente</label>
              <input
                type="text"
                value={config.rewardDescription}
                onChange={(e) => setConfig({ ...config, rewardDescription: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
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

            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-black cursor-pointer transition-colors disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              {saving ? 'Salvando...' : 'Salvar Programa de Fidelidade'}
            </button>
          </form>

          {/* Live Customer Loyalty Card Preview */}
          <div className="lg:col-span-5 flex flex-col justify-between bg-stone-900 text-white rounded-2xl p-6 shadow-md relative overflow-hidden">
            <div className="absolute -right-10 -top-10 w-44 h-44 bg-orange-500/20 rounded-full blur-2xl pointer-events-none" />
            <div className="relative z-10 space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] uppercase tracking-widest text-orange-400 font-black flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  Prévia no Cardápio do Cliente
                </span>
                <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${config.enabled ? 'bg-emerald-500/20 text-emerald-300' : 'bg-stone-700 text-stone-300'}`}>
                  {config.enabled ? 'Ativo' : 'Pausado'}
                </span>
              </div>

              <div>
                <h4 className="text-xl font-black text-white">{config.programName || 'Clube Fidelidade'}</h4>
                <p className="text-xs text-stone-300 mt-1">
                  {config.mode === 'stamps'
                    ? `Ganhe 1 selo a cada pedido acima de ${formatCurrency(config.minOrderValue)}. Complete ${config.rewardThreshold} selos!`
                    : `Ganhe ${config.pointsPerReal} ponto(s) por R$ 1 gasto (pedidos acima de ${formatCurrency(config.minOrderValue)}).`}
                </p>
              </div>

              {/* Simulated progress */}
              <div className="bg-stone-800/90 border border-stone-700 rounded-xl p-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-stone-300 font-medium">Progresso exemplo</span>
                  <span className="font-black text-orange-400">
                    {Math.round(config.rewardThreshold * 0.7)} / {config.rewardThreshold} {unitLabel}
                  </span>
                </div>
                <div className="w-full h-2.5 bg-stone-700 rounded-full overflow-hidden">
                  <div className="h-full bg-gradient-to-r from-orange-500 to-amber-400 rounded-full" style={{ width: '70%' }} />
                </div>
                <p className="text-[11px] text-stone-300">
                  🎁 Recompensa: <strong className="text-white">{config.rewardDescription}</strong>
                </p>
              </div>
            </div>

            <div className="relative z-10 mt-5 pt-4 border-t border-stone-800 flex items-center justify-between text-xs text-stone-400">
              <span>Bônus 1º pedido: <strong className="text-white">+{config.welcomeBonus} {unitLabel}</strong></span>
              <span>Resgate em 1 clique no carrinho</span>
            </div>
          </div>
        </div>
      )}

      {/* Ranking de Clientes + Extrato */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Members Ranking & Manual Adjustment */}
        <div className="lg:col-span-7 bg-white rounded-2xl border border-stone-200 shadow-xs overflow-hidden">
          <div className="p-4 border-b border-stone-200 flex items-center justify-between">
            <div>
              <h3 className="text-base font-black text-stone-900">Ranking de Fidelidade dos Clientes</h3>
              <p className="text-xs text-stone-500">Acompanhe saldos, notifique ganhadores ou ajuste pontos manualmente.</p>
            </div>
          </div>

          <div className="divide-y divide-stone-100 max-h-[420px] overflow-y-auto">
            {(ledger?.members || []).length === 0 ? (
              <div className="p-8 text-center text-stone-400 text-sm">
                Nenhum cliente cadastrado ainda. Assim que os clientes fizerem pedidos, os pontos serão acumulados automaticamente.
              </div>
            ) : (
              (ledger?.members || []).map((m, idx) => {
                const cleanWa = String(m.phone || '').replace(/\D/g, '');
                const waPhone = cleanWa ? (cleanWa.startsWith('55') ? cleanWa : `55${cleanWa}`) : '';
                const waText = encodeURIComponent(
                  `🎉 Olá ${m.name.split(' ')[0]}! Você tem ${m.loyaltyPoints} ${unitLabel} no ${config?.programName || 'Clube Fidelidade'} e já pode resgatar: ${config?.rewardDescription || 'seu desconto'}!`
                );

                return (
                  <div key={m.id} className="p-4 hover:bg-stone-50/70 transition-colors space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-black shrink-0 ${
                          idx < 3 ? 'bg-amber-100 text-amber-800' : 'bg-stone-100 text-stone-600'
                        }`}>
                          #{idx + 1}
                        </div>
                        <div className="min-w-0">
                          <div className="font-bold text-sm text-stone-900 truncate flex items-center gap-2">
                            <span>{m.name}</span>
                            {m.canRedeem && (
                              <span className="text-[10px] font-black uppercase bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-md">
                                Pronto p/ Resgate
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-stone-500">
                            {m.phone || 'Sem WhatsApp'} • {m.totalOrders} pedido(s) • Acumulado total: {m.loyaltyLifetimePoints}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div className="text-right">
                          <div className="text-base font-black text-orange-600">
                            {m.loyaltyPoints} <span className="text-xs font-bold text-stone-400">{unitLabel}</span>
                          </div>
                          <div className="text-[10px] text-stone-400">{m.progressPercent}% da meta</div>
                        </div>

                        <button
                          type="button"
                          onClick={() => setAdjustCustomerId(adjustCustomerId === m.id ? null : m.id)}
                          className="px-2.5 py-1.5 rounded-lg border border-stone-200 bg-white hover:bg-stone-100 text-stone-700 text-xs font-bold cursor-pointer"
                        >
                          Ajustar
                        </button>

                        {m.canRedeem && waPhone && (
                          <a
                            href={`https://wa.me/${waPhone}?text=${waText}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
                            title="Avisar no WhatsApp que pode resgatar"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                    </div>

                    <div className="w-full h-1.5 bg-stone-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${m.canRedeem ? 'bg-emerald-500' : 'bg-orange-500'}`}
                        style={{ width: `${m.progressPercent}%` }}
                      />
                    </div>

                    {adjustCustomerId === m.id && (
                      <div className="mt-2 p-3 rounded-xl bg-stone-50 border border-stone-200 flex flex-wrap items-center gap-2">
                        <input
                          type="number"
                          min="1"
                          value={adjustAmount}
                          onChange={(e) => setAdjustAmount(e.target.value)}
                          className="w-20 px-2.5 py-1.5 rounded-lg border border-stone-200 bg-white text-xs font-bold"
                          placeholder="Qtd"
                        />
                        <input
                          type="text"
                          value={adjustReason}
                          onChange={(e) => setAdjustReason(e.target.value)}
                          className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-lg border border-stone-200 bg-white text-xs"
                          placeholder="Motivo do ajuste"
                        />
                        <button
                          type="button"
                          disabled={adjusting}
                          onClick={() => handleAdjustPoints(m.id, 1)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                        >
                          <Plus className="w-3.5 h-3.5" /> Creditar
                        </button>
                        <button
                          type="button"
                          disabled={adjusting}
                          onClick={() => handleAdjustPoints(m.id, -1)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                        >
                          <Minus className="w-3.5 h-3.5" /> Debitar
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Transactions Ledger */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-stone-200 shadow-xs overflow-hidden">
          <div className="p-4 border-b border-stone-200 flex items-center gap-2">
            <History className="w-4 h-4 text-orange-600" />
            <div>
              <h3 className="text-base font-black text-stone-900">Extrato de Movimentações</h3>
              <p className="text-xs text-stone-500">Últimos ganhos, bônus e resgates registrados.</p>
            </div>
          </div>

          <div className="divide-y divide-stone-100 max-h-[420px] overflow-y-auto">
            {(ledger?.transactions || []).length === 0 ? (
              <div className="p-8 text-center text-stone-400 text-xs">
                Nenhuma movimentação registrada ainda.
              </div>
            ) : (
              (ledger?.transactions || []).map((tx) => (
                <div key={tx.id} className="p-3.5 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-bold text-xs text-stone-900 truncate">{tx.customerName || 'Cliente'}</div>
                    <div className="text-[11px] text-stone-500 mt-0.5">{tx.description}</div>
                    <div className="text-[10px] text-stone-400 mt-0.5">
                      {new Date(tx.createdAt).toLocaleString('pt-BR', {
                        day: '2-digit',
                        month: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </div>
                  </div>
                  <span
                    className={`text-xs font-black px-2 py-1 rounded-lg shrink-0 ${
                      tx.points >= 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                    }`}
                  >
                    {tx.points >= 0 ? `+${tx.points}` : tx.points}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default LoyaltyProgramTab;

import React, { useEffect, useState } from 'react';
import { TicketPercent, Plus, Trash2, CheckCircle2, Power, Loader2 } from 'lucide-react';

export interface CouponRecord {
  id: string;
  code: string;
  description?: string;
  discountType: 'percent' | 'fixed';
  discountValue: number;
  minOrderValue?: number;
  isActive: boolean;
  usageCount?: number;
  createdAt?: number;
}

export const CouponsManagerCard: React.FC = () => {
  const [coupons, setCoupons] = useState<CouponRecord[]>([]);
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [discountType, setDiscountType] = useState<'percent' | 'fixed'>('percent');
  const [discountValue, setDiscountValue] = useState('10');
  const [minOrderValue, setMinOrderValue] = useState('0');
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadCoupons = async () => {
    try {
      const res = await fetch('/api/db/coupons', { cache: 'no-store' });
      if (res.ok) {
        const list = await res.json();
        setCoupons(Array.isArray(list) ? list : []);
      }
    } catch {}
  };

  useEffect(() => {
    loadCoupons();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setFeedback(null);
    const cleanCode = code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (cleanCode.length < 2) {
      setErrorMsg('Digite um código com pelo menos 2 letras/números (ex: PAO10).');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/db/coupons', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: cleanCode,
          description: description.trim(),
          discountType,
          discountValue: parseFloat(discountValue) || 10,
          minOrderValue: parseFloat(minOrderValue) || 0,
          isActive: true,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || 'Erro ao salvar cupom.');
      }
      setCode('');
      setDescription('');
      setDiscountValue('10');
      setMinOrderValue('0');
      setFeedback(`Cupom ${cleanCode} criado com sucesso!`);
      setTimeout(() => setFeedback(null), 3000);
      await loadCoupons();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao criar cupom.');
    }
    setLoading(false);
  };

  const handleToggle = async (c: CouponRecord) => {
    try {
      const res = await fetch(`/api/db/coupons/${c.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !c.isActive }),
      });
      if (res.ok) {
        setCoupons((prev) => prev.map((item) => item.id === c.id ? { ...item, isActive: !c.isActive } : item));
      }
    } catch {}
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await fetch(`/api/db/coupons/${id}`, { method: 'DELETE' });
      if (res.ok) {
        setCoupons((prev) => prev.filter((item) => item.id !== id));
      }
    } catch {}
  };

  return (
    <div className="bg-white border border-gray-200 rounded-2xl p-5 shadow-sm">
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center">
            <TicketPercent className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-black text-gray-900">Cupons de Desconto</h3>
            <p className="text-xs text-gray-500">Crie cupons promocionais para Delivery, Retirada e Mesas</p>
          </div>
        </div>
        <span className="px-2.5 py-1 rounded-lg bg-gray-100 text-gray-700 text-xs font-bold">
          {coupons.filter((c) => c.isActive).length} ativos
        </span>
      </div>

      <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 mb-4 p-3.5 bg-gray-50 rounded-xl border border-gray-100">
        <div className="sm:col-span-2">
          <label className="block text-[11px] font-bold text-gray-600 mb-1">Código</label>
          <input
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="Ex: PAO10"
            className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white text-sm font-black uppercase tracking-wider focus:outline-none focus:ring-2 focus:ring-amber-400"
          />
        </div>
        <div>
          <label className="block text-[11px] font-bold text-gray-600 mb-1">Tipo</label>
          <select
            value={discountType}
            onChange={(e) => setDiscountType(e.target.value === 'fixed' ? 'fixed' : 'percent')}
            className="w-full px-2.5 py-2 rounded-xl border border-gray-200 bg-white text-sm font-bold focus:outline-none focus:ring-2 focus:ring-amber-400"
          >
            <option value="percent">% Desconto</option>
            <option value="fixed">R$ Fixo</option>
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-bold text-gray-600 mb-1">Valor</label>
          <input
            type="number"
            step="0.01"
            min="0.01"
            value={discountValue}
            onChange={(e) => setDiscountValue(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white text-sm font-bold focus:outline-none focus:ring-2 focus:ring-amber-400"
          />
        </div>
        <div>
          <label className="block text-[11px] font-bold text-gray-600 mb-1">Mínimo (R$)</label>
          <input
            type="number"
            step="0.01"
            min="0"
            value={minOrderValue}
            onChange={(e) => setMinOrderValue(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white text-sm font-bold focus:outline-none focus:ring-2 focus:ring-amber-400"
          />
        </div>
        <div className="flex items-end">
          <button
            type="submit"
            disabled={loading}
            className="w-full py-2 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60 h-[38px]"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
            <span>Criar</span>
          </button>
        </div>
      </form>

      {errorMsg && <p className="text-xs font-bold text-red-600 mb-2">{errorMsg}</p>}
      {feedback && (
        <p className="text-xs font-bold text-emerald-700 mb-2 flex items-center gap-1">
          <CheckCircle2 className="w-4 h-4" />
          <span>{feedback}</span>
        </p>
      )}

      {coupons.length === 0 ? (
        <p className="text-xs text-gray-400 text-center py-4">Nenhum cupom cadastrado ainda.</p>
      ) : (
        <div className="space-y-2">
          {coupons.map((c) => (
            <div
              key={c.id}
              className={`flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border ${
                c.isActive ? 'bg-white border-gray-200' : 'bg-gray-50 border-gray-200 opacity-65'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-900 text-xs font-black tracking-wider">
                  {c.code}
                </span>
                <div className="text-xs">
                  <p className="font-bold text-gray-900">
                    {c.discountType === 'fixed'
                      ? `R$ ${Number(c.discountValue).toFixed(2).replace('.', ',')} de desconto`
                      : `${Number(c.discountValue)}% de desconto`}
                    {Number(c.minOrderValue) > 0 && ` • Mínimo R$ ${Number(c.minOrderValue).toFixed(2).replace('.', ',')}`}
                  </p>
                  <p className="text-[11px] text-gray-500">Usado {c.usageCount || 0} vez(es)</p>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleToggle(c)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors ${
                    c.isActive
                      ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                      : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
                  }`}
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>{c.isActive ? 'Ativo' : 'Pausado'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(c.id)}
                  className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 transition-colors"
                  title="Excluir cupom"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

import React, { useEffect, useState } from 'react';
import { BellRing, Receipt, Users, X, CheckCircle2, CreditCard, Banknote, QrCode, Loader2 } from 'lucide-react';

interface OpenBillData {
  tableNumber: string;
  orders: any[];
  ordersCount: number;
  subtotal: number;
}

interface TableQuickActionsModalProps {
  isOpen: boolean;
  initialTab?: 'attendant' | 'bill';
  tableNumber: string | number;
  onClose: () => void;
}

export const TableQuickActionsModal: React.FC<TableQuickActionsModalProps> = ({
  isOpen,
  initialTab = 'attendant',
  tableNumber,
  onClose,
}) => {
  const [tab, setTab] = useState<'attendant' | 'bill'>(initialTab);
  const [note, setNote] = useState('');
  const [paymentPref, setPaymentPref] = useState<'Pix' | 'Cartão' | 'Dinheiro'>('Cartão');
  const [splitCount, setSplitCount] = useState<number>(1);
  const [billData, setBillData] = useState<OpenBillData | null>(null);
  const [loadingBill, setLoadingBill] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
      setSuccessMsg(null);
      setErrorMsg(null);
      setNote('');
      fetchOpenBill();
    }
  }, [isOpen, initialTab, tableNumber]);

  const fetchOpenBill = async () => {
    if (!tableNumber) return;
    setLoadingBill(true);
    try {
      const res = await fetch(`/api/db/tables/${encodeURIComponent(String(tableNumber))}/open-bill`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setBillData(data);
      }
    } catch {}
    setLoadingBill(false);
  };

  if (!isOpen) return null;

  const billTotal = billData?.subtotal || 0;
  const perPerson = splitCount > 1 ? billTotal / splitCount : billTotal;

  const handleSubmit = async (callType: 'attendant' | 'bill') => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/db/table-calls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tableNumber: String(tableNumber),
          callType,
          paymentPreference: callType === 'bill' ? paymentPref : '',
          note: note.trim(),
          billTotal,
          splitCount: callType === 'bill' ? splitCount : 1,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || 'Não foi possível enviar o chamado.');
      }
      setSuccessMsg(
        callType === 'bill'
          ? `Pedido de fechamento da conta enviado! Um atendente vai até a Mesa ${tableNumber}.`
          : `Atendente chamado para a Mesa ${tableNumber}! Aguarde um instante.`
      );
    } catch (e: any) {
      setErrorMsg(e?.message || 'Erro ao enviar solicitação.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-gray-100">
        <div className="px-5 py-4 bg-gradient-to-r from-amber-500 to-orange-500 text-white flex items-center justify-between">
          <div>
            <p className="text-[11px] font-black uppercase tracking-wider text-amber-100">Atendimento na Mesa</p>
            <h3 className="text-lg font-black">Mesa {String(tableNumber).padStart(2, '0')}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-white/20 hover:bg-white/30 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5">
          {successMsg ? (
            <div className="py-6 text-center space-y-3">
              <div className="w-14 h-14 mx-auto rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <h4 className="text-base font-black text-gray-900">Solicitação Enviada!</h4>
              <p className="text-sm text-gray-600">{successMsg}</p>
              <button
                type="button"
                onClick={onClose}
                className="w-full py-3 rounded-xl bg-gray-900 text-white text-sm font-bold hover:bg-gray-800 transition-colors"
              >
                Voltar ao Cardápio
              </button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2 p-1 bg-gray-100 rounded-2xl mb-4">
                <button
                  type="button"
                  onClick={() => setTab('attendant')}
                  className={`py-2.5 px-3 rounded-xl text-xs font-black flex items-center justify-center gap-1.5 transition-all ${
                    tab === 'attendant' ? 'bg-white text-amber-700 shadow-sm' : 'text-gray-600'
                  }`}
                >
                  <BellRing className="w-4 h-4" />
                  <span>Chamar Atendente</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTab('bill')}
                  className={`py-2.5 px-3 rounded-xl text-xs font-black flex items-center justify-center gap-1.5 transition-all ${
                    tab === 'bill' ? 'bg-white text-emerald-700 shadow-sm' : 'text-gray-600'
                  }`}
                >
                  <Receipt className="w-4 h-4" />
                  <span>Pedir a Conta</span>
                </button>
              </div>

              {tab === 'attendant' ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap gap-1.5">
                    {['Talheres / Guardanapos', 'Dúvida no cardápio', 'Limpar a mesa', 'Água / Gelo'].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setNote(preset)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
                          note === preset
                            ? 'bg-amber-50 border-amber-400 text-amber-800'
                            : 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-gray-600 mb-1.5">
                      Observação (opcional)
                    </label>
                    <textarea
                      rows={2}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="Ex: Precisamos de mais 2 pratinhos ou ketchup..."
                      className="w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400"
                    />
                  </div>

                  {errorMsg && <p className="text-xs font-bold text-red-600">{errorMsg}</p>}

                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleSubmit('attendant')}
                    className="w-full py-3.5 rounded-2xl bg-amber-500 hover:bg-amber-600 text-white font-black text-sm flex items-center justify-center gap-2 shadow-md transition-colors disabled:opacity-60"
                  >
                    {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <BellRing className="w-4 h-4" />}
                    <span>Chamar Atendente na Mesa {tableNumber}</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-bold text-emerald-800">
                        Consumo Aberto ({billData?.ordersCount || 0} pedido{(billData?.ordersCount || 0) === 1 ? '' : 's'})
                      </span>
                      {loadingBill && <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-700" />}
                    </div>
                    <p className="text-2xl font-black text-emerald-950">
                      R$ {billTotal.toFixed(2).replace('.', ',')}
                    </p>
                    {splitCount > 1 && billTotal > 0 && (
                      <p className="text-xs font-bold text-emerald-700 mt-1">
                        Dividido por {splitCount}: R$ {perPerson.toFixed(2).replace('.', ',')} por pessoa
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-gray-600 mb-1.5 flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5" />
                      <span>Dividir conta por quantas pessoas?</span>
                    </label>
                    <div className="flex items-center gap-2">
                      {[1, 2, 3, 4, 5, 6].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setSplitCount(n)}
                          className={`flex-1 py-2 rounded-xl text-xs font-black border transition-colors ${
                            splitCount === n
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                          }`}
                        >
                          {n}x
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-gray-600 mb-1.5">
                      Como prefere pagar? (Levaremos a maquininha/Pix)
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      {([
                        { id: 'Pix', icon: QrCode },
                        { id: 'Cartão', icon: CreditCard },
                        { id: 'Dinheiro', icon: Banknote },
                      ] as const).map((pm) => {
                        const Icon = pm.icon;
                        return (
                          <button
                            key={pm.id}
                            type="button"
                            onClick={() => setPaymentPref(pm.id)}
                            className={`py-2.5 px-2 rounded-xl border text-xs font-bold flex flex-col items-center gap-1 transition-all ${
                              paymentPref === pm.id
                                ? 'bg-emerald-50 border-emerald-500 text-emerald-800 shadow-sm'
                                : 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100'
                            }`}
                          >
                            <Icon className="w-4 h-4" />
                            <span>{pm.id}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {errorMsg && <p className="text-xs font-bold text-red-600">{errorMsg}</p>}

                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleSubmit('bill')}
                    className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm flex items-center justify-center gap-2 shadow-md transition-colors disabled:opacity-60"
                  >
                    {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Receipt className="w-4 h-4" />}
                    <span>Pedir a Conta Agora</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

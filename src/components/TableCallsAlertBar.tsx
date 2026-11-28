import React, { useEffect, useRef, useState } from 'react';
import { BellRing, Receipt, CheckCircle2, Clock } from 'lucide-react';
import { playPleasantChime, speakFemalePtBr } from '../utils/femaleVoice';
import { sseManager } from '../utils/sseClient';

export interface TableCallRecord {
  id: string;
  tableNumber: string;
  callType: 'attendant' | 'bill';
  paymentPreference?: string;
  note?: string;
  billTotal?: number;
  splitCount?: number;
  status: 'pending' | 'resolved';
  createdAt: number;
  resolvedAt?: number | null;
}

function playCallChimeAndSpeak(newCalls: TableCallRecord[]) {
  playPleasantChime('table_call');
  const first = newCalls[0];
  if (!first) return;
  const cleanTable = String(first.tableNumber || '').replace(/^mesa\s*/i, '').trim() || 'principal';
  const speechText =
    first.callType === 'bill'
      ? `Atenção: A Mesa ${cleanTable} está pedindo a conta!`
      : `Atenção: A Mesa ${cleanTable} está chamando o atendente!`;
  setTimeout(() => {
    speakFemalePtBr(speechText, { rate: 0.96 });
  }, 600);
}

export const TableCallsAlertBar: React.FC<{ onCountChange?: (count: number) => void }> = ({ onCountChange }) => {
  const [calls, setCalls] = useState<TableCallRecord[]>([]);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);

  const fetchCalls = async () => {
    try {
      const res = await fetch('/api/db/table-calls?status=pending', { cache: 'no-store' });
      if (res.ok) {
        const list: TableCallRecord[] = await res.json();
        const pending = Array.isArray(list) ? list : [];
        if (initializedRef.current) {
          const newlyArrived = pending.filter((c) => !seenIdsRef.current.has(c.id));
          if (newlyArrived.length > 0) {
            playCallChimeAndSpeak(newlyArrived);
          }
        }
        seenIdsRef.current = new Set(pending.map((c) => c.id));
        initializedRef.current = true;
        setCalls(pending);
        onCountChange?.(pending.length);
      }
    } catch {}
  };

  useEffect(() => {
    fetchCalls();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchCalls();
      }
    }, 30000);
    const unsubscribeSSE = sseManager.subscribe((msg) => {
      if (msg?.target === 'table_calls') {
        fetchCalls();
      }
    });
    return () => {
      clearInterval(timer);
      unsubscribeSSE();
    };
  }, []);

  const handleResolve = async (id: string) => {
    setResolvingId(id);
    try {
      const res = await fetch(`/api/db/table-calls/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'resolved' }),
      });
      if (res.ok) {
        setCalls((prev) => {
          const next = prev.filter((c) => c.id !== id);
          onCountChange?.(next.length);
          return next;
        });
      }
    } catch {}
    setResolvingId(null);
  };

  if (calls.length === 0) return null;

  return (
    <div className="mb-5 bg-gradient-to-r from-amber-50 to-orange-50 border-2 border-amber-300 rounded-2xl p-4 shadow-sm">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <span className="w-8 h-8 rounded-xl bg-amber-500 text-white flex items-center justify-center animate-bounce">
            <BellRing className="w-4 h-4" />
          </span>
          <div>
            <h3 className="text-sm font-black text-amber-950">
              Chamados das Mesas ({calls.length})
            </h3>
            <p className="text-[11px] font-medium text-amber-800">
              Clientes aguardando atendente ou fechamento de conta no salão
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {calls.map((c) => {
          const isBill = c.callType === 'bill';
          const minsAgo = Math.max(0, Math.floor((Date.now() - Number(c.createdAt || Date.now())) / 60000));
          const perPerson = (c.splitCount || 1) > 1 && (c.billTotal || 0) > 0
            ? (c.billTotal || 0) / (c.splitCount || 1)
            : null;
          return (
            <div
              key={c.id}
              className={`bg-white rounded-xl p-3.5 border shadow-sm flex flex-col justify-between gap-2.5 ${
                isBill ? 'border-emerald-300' : 'border-amber-200'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-black ${
                    isBill ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'
                  }`}>
                    {isBill ? <Receipt className="w-3.5 h-3.5" /> : <BellRing className="w-3.5 h-3.5" />}
                    Mesa {String(c.tableNumber).padStart(2, '0')}
                  </span>
                  <span className="text-[11px] font-bold text-gray-400 flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    {minsAgo === 0 ? 'agora' : `${minsAgo}m`}
                  </span>
                </div>
                <p className="text-xs font-extrabold text-gray-800 mt-1">
                  {isBill ? 'Pediu a Conta' : 'Chamou Atendente'}
                  {c.paymentPreference ? ` • ${c.paymentPreference}` : ''}
                </p>
                {isBill && Number(c.billTotal) > 0 && (
                  <p className="text-xs font-bold text-emerald-700 mt-0.5">
                    Total: R$ {Number(c.billTotal).toFixed(2).replace('.', ',')}
                    {perPerson !== null && ` (${c.splitCount}x de R$ ${perPerson.toFixed(2).replace('.', ',')})`}
                  </p>
                )}
                {c.note && (
                  <p className="text-xs text-gray-600 mt-1 bg-gray-50 rounded-lg px-2 py-1 border border-gray-100">
                    "{c.note}"
                  </p>
                )}
              </div>

              <button
                type="button"
                disabled={resolvingId === c.id}
                onClick={() => handleResolve(c.id)}
                className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Marcar Atendido</span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};

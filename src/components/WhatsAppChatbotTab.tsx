import React, { useEffect, useState } from 'react';
import {
  Bot,
  MessageCircle,
  Save,
  RefreshCw,
  Send,
  Copy,
  Check,
  Plus,
  Trash2,
  Sparkles,
  Link2,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  Phone,
} from 'lucide-react';
import { apiFetch } from '../lib/tenantFetch';

interface QuickReplyRule {
  id: string;
  trigger: string;
  title: string;
  response: string;
  action?: 'custom' | 'menu' | 'order_status' | 'loyalty' | 'hours' | 'human';
  active: boolean;
}

interface WhatsAppBotConfig {
  id: string;
  enabled: boolean;
  botName: string;
  whatsappNumber: string;
  welcomeMessage: string;
  offlineMessage: string;
  useAiFallback: boolean;
  autoSendMenuLink: boolean;
  quickReplies: QuickReplyRule[];
  webhookToken: string;
  apiProvider: 'evolution' | 'zapi' | 'meta_cloud';
  apiEndpoint: string;
  apiKey: string;
  messagesHandled: number;
}

interface SimMessage {
  id: string;
  sender: 'customer' | 'bot';
  text: string;
  time: string;
  intent?: string;
}

export const WhatsAppChatbotTab: React.FC = () => {
  const [config, setConfig] = useState<WhatsAppBotConfig | null>(null);
  const [storeName, setStoreName] = useState('Minha Loja');
  const [webhookPath, setWebhookPath] = useState('/api/whatsapp/webhook/default');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Live Simulator state
  const [simPhone, setSimPhone] = useState('');
  const [simInput, setSimInput] = useState('');
  const [simLoading, setSimLoading] = useState(false);
  const [simMessages, setSimMessages] = useState<SimMessage[]>([
    {
      id: 'init-1',
      sender: 'bot',
      text: '👋 Simulador pronto! Digite "Oi", "1", "2", "3", "4" ou o nome de um produto para testar o atendimento automático real da sua loja.',
      time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
      intent: 'ready',
    },
  ]);

  const loadConfig = async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/growth/whatsapp/config', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setConfig(data.config);
        setStoreName(data.storeName || 'Minha Loja');
        setWebhookPath(data.webhookPath || '/api/whatsapp/webhook/default');
      }
    } catch (err) {
      console.error('Erro ao carregar Chatbot WhatsApp:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadConfig();
  }, []);

  const fullWebhookUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${webhookPath}?token=${config?.webhookToken || ''}`
      : webhookPath;

  const copyToClipboard = async (text: string, field: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {}
  };

  const handleSave = async (rotateToken = false) => {
    if (!config) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/growth/whatsapp/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...config, rotateToken }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao salvar configuração');
      setConfig(data.config);
      setFeedback({
        type: 'success',
        text: rotateToken
          ? 'Novo token de segurança gerado e configuração salva!'
          : 'Chatbot WhatsApp salvo e atualizado em tempo real!',
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Falha ao salvar.' });
    } finally {
      setSaving(false);
    }
  };

  const handleAddRule = () => {
    if (!config) return;
    const nextIdx = (config.quickReplies?.length || 0) + 1;
    const newRule: QuickReplyRule = {
      id: `qr_${Date.now()}`,
      trigger: `${nextIdx}, palavra-chave`,
      title: `Nova Opção ${nextIdx}`,
      response: 'Digite aqui a resposta automática para esta opção. Você pode usar {loja} e {link}.',
      action: 'custom',
      active: true,
    };
    setConfig({ ...config, quickReplies: [...(config.quickReplies || []), newRule] });
  };

  const handleUpdateRule = (id: string, patch: Partial<QuickReplyRule>) => {
    if (!config) return;
    setConfig({
      ...config,
      quickReplies: (config.quickReplies || []).map((r) => (r.id === id ? { ...r, ...patch } : r)),
    });
  };

  const handleRemoveRule = (id: string) => {
    if (!config) return;
    setConfig({
      ...config,
      quickReplies: (config.quickReplies || []).filter((r) => r.id !== id),
    });
  };

  const sendSimulatedMessage = async (textOverride?: string) => {
    const text = (textOverride !== undefined ? textOverride : simInput).trim();
    if (!text || simLoading) return;
    const nowTime = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    setSimMessages((prev) => [...prev, { id: `u_${Date.now()}`, sender: 'customer', text, time: nowTime }]);
    if (textOverride === undefined) setSimInput('');
    setSimLoading(true);

    try {
      const res = await apiFetch('/api/growth/whatsapp/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          customerPhone: simPhone.trim() || undefined,
          origin: typeof window !== 'undefined' ? window.location.origin : undefined,
        }),
      });
      const data = await res.json();
      setSimMessages((prev) => [
        ...prev,
        {
          id: `b_${Date.now()}`,
          sender: 'bot',
          text: data.reply || data.error || 'Sem resposta.',
          time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
          intent: data.intent,
        },
      ]);
      if (config) {
        setConfig({ ...config, messagesHandled: Number(config.messagesHandled || 0) + 1 });
      }
    } catch {
      setSimMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          sender: 'bot',
          text: 'Erro ao consultar o motor do chatbot. Tente novamente.',
          time: nowTime,
        },
      ]);
    } finally {
      setSimLoading(false);
    }
  };

  if (loading && !config) {
    return (
      <div className="bg-white rounded-2xl border border-stone-200 p-10 text-center text-stone-500">
        <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-3 text-emerald-600" />
        <p className="text-sm font-semibold">Carregando Chatbot WhatsApp...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-stone-900 tracking-tight">Chatbot WhatsApp Automatizado</h2>
          <p className="text-sm text-stone-500 mt-0.5">
            Atendimento instantâneo 24h integrado ao seu cardápio, status de pedidos em tempo real e pontos de fidelidade.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <div className="px-3.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-black">
            {config?.messagesHandled || 0} atendimentos realizados
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave(false)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-black cursor-pointer transition-colors disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Salvando...' : 'Salvar Chatbot'}
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl text-xs font-bold flex items-center gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
              : 'bg-red-50 text-red-700 border border-red-200'
          }`}
        >
          {feedback.type === 'success' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {config && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* LEFT: Config + Quick Replies + Webhook */}
          <div className="xl:col-span-7 space-y-5">
            {/* General Settings */}
            <div className="bg-white rounded-2xl border border-stone-200 p-5 shadow-xs space-y-4">
              <div className="flex items-center justify-between border-b border-stone-100 pb-3">
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <Bot className="w-4 h-4 text-emerald-600" />
                  Identidade e Mensagens Principais
                </h3>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(config.enabled)}
                    onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
                    className="w-4 h-4 accent-emerald-600"
                  />
                  <span className={`text-xs font-black ${config.enabled ? 'text-emerald-700' : 'text-stone-400'}`}>
                    {config.enabled ? 'Robô Online' : 'Pausado'}
                  </span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-bold text-stone-600 mb-1">Nome do Atendente Virtual</label>
                  <input
                    type="text"
                    value={config.botName}
                    onChange={(e) => setConfig({ ...config, botName: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-stone-600 mb-1">Número WhatsApp da Loja</label>
                  <input
                    type="text"
                    value={config.whatsappNumber}
                    onChange={(e) => setConfig({ ...config, whatsappNumber: e.target.value })}
                    placeholder="Ex: 5511999999999"
                    className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-bold text-stone-600">Mensagem de Boas-Vindas (Loja Aberta)</label>
                  <span className="text-[11px] text-stone-400">Variáveis: {'{loja}'}, {'{link}'}, {'{cliente}'}</span>
                </div>
                <textarea
                  rows={4}
                  value={config.welcomeMessage}
                  onChange={(e) => setConfig({ ...config, welcomeMessage: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-600 mb-1">Mensagem Fora de Horário (Loja Fechada)</label>
                <textarea
                  rows={2}
                  value={config.offlineMessage}
                  onChange={(e) => setConfig({ ...config, offlineMessage: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="inline-flex items-center gap-2 text-xs font-bold text-stone-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(config.useAiFallback)}
                    onChange={(e) => setConfig({ ...config, useAiFallback: e.target.checked })}
                    className="w-4 h-4 accent-emerald-600"
                  />
                  <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                  Responder perguntas livres usando o cardápio real da loja
                </label>
              </div>
            </div>

            {/* Quick Replies Flow Builder */}
            <div className="bg-white rounded-2xl border border-stone-200 p-5 shadow-xs space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-black text-stone-900">Fluxo de Menu & Gatilhos Automáticos</h3>
                  <p className="text-xs text-stone-500">
                    Use {'{status_pedido}'}, {'{fidelidade}'}, {'{destaques}'}, {'{horario}'}, {'{endereco}'} e {'{link}'} para dados vivos do banco.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleAddRule}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-bold cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Nova Regra
                </button>
              </div>

              <div className="space-y-3">
                {(config.quickReplies || []).map((rule) => (
                  <div key={rule.id} className="p-3.5 rounded-xl border border-stone-200 bg-stone-50/70 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <input
                        type="text"
                        value={rule.title}
                        onChange={(e) => handleUpdateRule(rule.id, { title: e.target.value })}
                        className="font-bold text-sm text-stone-900 bg-white px-2.5 py-1 rounded-lg border border-stone-200 flex-1"
                        placeholder="Título da opção"
                      />
                      <label className="inline-flex items-center gap-1.5 text-xs font-bold text-stone-600 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={rule.active !== false}
                          onChange={(e) => handleUpdateRule(rule.id, { active: e.target.checked })}
                          className="accent-emerald-600"
                        />
                        Ativo
                      </label>
                      <button
                        type="button"
                        onClick={() => handleRemoveRule(rule.id)}
                        className="p-1.5 text-stone-400 hover:text-red-600 rounded-lg cursor-pointer"
                        title="Remover regra"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-stone-500 mb-0.5">
                        Gatilhos (separados por vírgula — números ou palavras-chave)
                      </label>
                      <input
                        type="text"
                        value={rule.trigger}
                        onChange={(e) => handleUpdateRule(rule.id, { trigger: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-stone-200 bg-white text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-stone-500 mb-0.5">Resposta Automática</label>
                      <textarea
                        rows={2}
                        value={rule.response}
                        onChange={(e) => handleUpdateRule(rule.id, { response: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-stone-200 bg-white text-xs"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Webhook Integration Card */}
            <div className="bg-white rounded-2xl border border-stone-200 p-5 shadow-xs space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                    <Link2 className="w-4 h-4 text-orange-600" />
                    Conexão WhatsApp em Produção (Webhook)
                  </h3>
                  <p className="text-xs text-stone-500">
                    Compatível com Evolution API, Z-API e WhatsApp Cloud API Oficial (Meta). Cada loja tem URL e token isolados.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {[
                  { id: 'evolution', label: 'Evolution API' },
                  { id: 'zapi', label: 'Z-API' },
                  { id: 'meta_cloud', label: 'Meta Cloud API' },
                ].map((prov) => (
                  <button
                    key={prov.id}
                    type="button"
                    onClick={() => setConfig({ ...config, apiProvider: prov.id as any })}
                    className={`py-2 px-3 rounded-xl border text-xs font-bold cursor-pointer transition-colors ${
                      config.apiProvider === prov.id
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : 'bg-stone-50 border-stone-200 text-stone-700 hover:bg-stone-100'
                    }`}
                  >
                    {prov.label}
                  </button>
                ))}
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-600 mb-1">URL do Webhook da Sua Loja (POST)</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    readOnly
                    value={fullWebhookUrl}
                    className="flex-1 px-3 py-2 rounded-xl border border-stone-200 bg-stone-50 text-xs font-mono text-stone-700"
                  />
                  <button
                    type="button"
                    onClick={() => copyToClipboard(fullWebhookUrl, 'webhook')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-bold cursor-pointer"
                  >
                    {copiedField === 'webhook' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedField === 'webhook' ? 'Copiado' : 'Copiar'}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2 text-xs text-stone-600">
                  <KeyRound className="w-3.5 h-3.5 text-stone-400" />
                  <span>Token: <code className="font-mono font-bold text-stone-800">{config.webhookToken}</code></span>
                </div>
                <button
                  type="button"
                  onClick={() => handleSave(true)}
                  className="text-xs font-bold text-orange-600 hover:text-orange-700 cursor-pointer"
                >
                  Gerar Novo Token
                </button>
              </div>
            </div>
          </div>

          {/* RIGHT: Live WhatsApp Simulator */}
          <div className="xl:col-span-5 xl:sticky xl:top-6">
            <div className="rounded-3xl overflow-hidden border border-stone-300 shadow-lg bg-[#efeae2] flex flex-col h-[640px]">
              {/* WhatsApp Header */}
              <div className="bg-[#075e54] text-white px-4 py-3.5 flex items-center justify-between">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-full bg-emerald-400/20 border border-emerald-300/40 flex items-center justify-center shrink-0">
                    <MessageCircle className="w-5 h-5 text-emerald-200" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-black text-sm truncate">{config.botName || 'Atendente WhatsApp'}</div>
                    <div className="text-[11px] text-emerald-200 truncate">
                      {storeName} • {config.enabled ? 'Online (Automático)' : 'Pausado'}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setSimMessages([
                      {
                        id: `reset_${Date.now()}`,
                        sender: 'bot',
                        text: 'Conversa reiniciada. Envie "Oi" ou escolha uma opção abaixo para testar.',
                        time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
                      },
                    ])
                  }
                  className="text-[11px] bg-white/15 hover:bg-white/25 px-2.5 py-1 rounded-lg font-bold cursor-pointer"
                >
                  Limpar
                </button>
              </div>

              {/* Optional Customer Phone for live order & loyalty lookup */}
              <div className="bg-emerald-950/90 text-emerald-100 px-3.5 py-2 flex items-center gap-2 border-b border-emerald-900">
                <Phone className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <input
                  type="text"
                  value={simPhone}
                  onChange={(e) => setSimPhone(e.target.value)}
                  placeholder="WhatsApp de cliente (opcional p/ testar pedidos e pontos reais)"
                  className="flex-1 bg-transparent text-xs text-white placeholder:text-emerald-300/60 focus:outline-none"
                />
              </div>

              {/* Chat Body */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                {simMessages.map((msg) => (
                  <div key={msg.id} className={`flex ${msg.sender === 'customer' ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 shadow-xs text-xs leading-relaxed whitespace-pre-wrap ${
                        msg.sender === 'customer'
                          ? 'bg-[#d9fdd3] text-stone-900 rounded-tr-sm'
                          : 'bg-white text-stone-800 rounded-tl-sm'
                      }`}
                    >
                      <div>{msg.text}</div>
                      <div className="flex items-center justify-end gap-1.5 mt-1 text-[10px] text-stone-400">
                        {msg.intent && msg.sender === 'bot' && (
                          <span className="uppercase tracking-wider text-[9px] text-emerald-700 font-bold">
                            {msg.intent}
                          </span>
                        )}
                        <span>{msg.time}</span>
                      </div>
                    </div>
                  </div>
                ))}
                {simLoading && (
                  <div className="flex justify-start">
                    <div className="bg-white text-stone-500 rounded-2xl px-3.5 py-2 text-xs shadow-xs">
                      Digitando resposta...
                    </div>
                  </div>
                )}
              </div>

              {/* Quick Test Chips */}
              <div className="px-3 py-2 bg-[#f0f2f5] border-t border-stone-200 flex items-center gap-1.5 overflow-x-auto">
                {[
                  { label: 'Oi', val: 'Oi' },
                  { label: '1 • Cardápio', val: '1' },
                  { label: '2 • Pedido', val: '2' },
                  { label: '3 • Fidelidade', val: '3' },
                  { label: '4 • Horários', val: '4' },
                  { label: '5 • Atendente', val: '5' },
                ].map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() => sendSimulatedMessage(chip.val)}
                    className="px-2.5 py-1 rounded-lg bg-white hover:bg-emerald-50 border border-stone-200 text-[11px] font-bold text-stone-700 whitespace-nowrap cursor-pointer transition-colors"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>

              {/* Input Bar */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  sendSimulatedMessage();
                }}
                className="p-3 bg-[#f0f2f5] flex items-center gap-2"
              >
                <input
                  type="text"
                  value={simInput}
                  onChange={(e) => setSimInput(e.target.value)}
                  placeholder="Digite como se fosse um cliente no WhatsApp..."
                  className="flex-1 px-3.5 py-2.5 rounded-xl bg-white border border-stone-200 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <button
                  type="submit"
                  disabled={simLoading || !simInput.trim()}
                  className="p-2.5 rounded-xl bg-[#00a884] hover:bg-[#008f6f] text-white cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default WhatsAppChatbotTab;

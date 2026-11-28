import React, { useEffect, useMemo, useState } from 'react';
import {
  Flame,
  Clock,
  Megaphone,
  CheckCircle2,
  Volume2,
  CalendarClock,
  Plus,
  Trash2,
  Edit3,
  Package,
  CalendarDays,
  Check,
  PauseCircle,
  PlayCircle,
  Lock,
  X,
  AlertTriangle,
  RotateCcw,
} from 'lucide-react';
import { buildFornadaSpeechText, playPleasantChime, speakFemalePtBr } from '../utils/femaleVoice';
import { sseManager } from '../utils/sseClient';

export interface FreshBatchState {
  id?: string;
  label?: string;
  voiceMessage?: string;
  voiceEnabled?: boolean;
  voiceRepeatCount?: number;
  active: boolean;
  startedAt?: number;
  expiresAt?: number;
}

export interface FreshBatchSchedule {
  id: string;
  label: string;
  voiceMessage?: string;
  time: string;
  daysOfWeek: number[];
  durationMinutes: number;
  voiceEnabled: boolean;
  voiceRepeatCount: number;
  active: boolean;
  lastTriggeredDate?: string;
  createdAt: number;
}

export interface FreshBatchPreset {
  id: string;
  short: string;
  label: string;
  icon: string;
  sortOrder?: number;
  createdAt?: number;
}

const PRESET_EMOJI_OPTIONS = ['🥖', '🧀', '🥐', '🍰', '☕', '🥧', '🍪', '🥪', '🍕', '🍩', '🧁', '🥯', '📢', '🔥'];

const FALLBACK_PRESET_BATCHES: FreshBatchPreset[] = [
  { id: 'preset_pao_frances', label: 'Pão Francês quentinho saindo agora!', icon: '🥖', short: 'Pão Francês Quentinho', sortOrder: 1 },
  { id: 'preset_pao_de_queijo', label: 'Pão de Queijo quentinho assado na hora!', icon: '🧀', short: 'Pão de Queijo Quentinho', sortOrder: 2 },
  { id: 'preset_croissant', label: 'Croissant folhado quentinho saindo agora!', icon: '🥐', short: 'Croissant Quentinho', sortOrder: 3 },
  { id: 'preset_bolo', label: 'Bolo caseiro fresquinho saindo do forno!', icon: '🍰', short: 'Bolo Saindo do Forno', sortOrder: 4 },
];

type ConfirmDialogState =
  | {
      kind: 'create_preset' | 'edit_preset';
      title: string;
      description: string;
      previewIcon: string;
      previewTitle: string;
      previewMessage: string;
      confirmLabel: string;
      tone: 'primary' | 'danger';
      onConfirm: () => Promise<void>;
    }
  | {
      kind: 'delete_preset' | 'delete_schedule' | 'reset_presets';
      title: string;
      description: string;
      previewIcon?: string;
      previewTitle: string;
      previewMessage?: string;
      confirmLabel: string;
      tone: 'primary' | 'danger';
      onConfirm: () => Promise<void>;
    };

const WEEK_DAYS = [
  { value: 0, label: 'Dom', full: 'Domingo' },
  { value: 1, label: 'Seg', full: 'Segunda' },
  { value: 2, label: 'Ter', full: 'Terça' },
  { value: 3, label: 'Qua', full: 'Quarta' },
  { value: 4, label: 'Qui', full: 'Quinta' },
  { value: 5, label: 'Sex', full: 'Sexta' },
  { value: 6, label: 'Sáb', full: 'Sábado' },
];

interface SaoPauloClock {
  dateKey: string;
  timeHHmm: string;
  dayOfWeek: number;
  dayName: string;
  totalMinutes: number;
}

function getSaoPauloClockNow(ts = Date.now()): SaoPauloClock {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hour12: false,
    }).formatToParts(new Date(ts));
    const map: Record<string, string> = {};
    parts.forEach((p) => {
      if (p.type !== 'literal') map[p.type] = p.value;
    });
    const hourStr = map.hour === '24' ? '00' : (map.hour || '00');
    const minStr = map.minute || '00';
    const wkMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const dayOfWeek = wkMap[map.weekday || 'Sun'] ?? new Date(ts).getDay();
    return {
      dateKey: `${map.year}-${map.month}-${map.day}`,
      timeHHmm: `${hourStr}:${minStr}`,
      dayOfWeek,
      dayName: WEEK_DAYS[dayOfWeek]?.full || '',
      totalMinutes: parseInt(hourStr, 10) * 60 + parseInt(minStr, 10),
    };
  } catch {
    const d = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, '0');
    const dayOfWeek = d.getDay();
    return {
      dateKey: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      timeHHmm: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
      dayOfWeek,
      dayName: WEEK_DAYS[dayOfWeek]?.full || '',
      totalMinutes: d.getHours() * 60 + d.getMinutes(),
    };
  }
}

function parseHHmmToMinutes(timeStr: string): number {
  const [h, m] = String(timeStr || '00:00').split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

function getNextActiveDayLabel(days: number[], todayDayOfWeek: number, timeStr: string): string {
  const cleanDays = [...new Set(days.map(Number).filter((n) => n >= 0 && n <= 6))];
  if (cleanDays.length === 0) return 'Nenhum dia marcado';
  for (let offset = 1; offset <= 7; offset++) {
    const candidate = (todayDayOfWeek + offset) % 7;
    if (cleanDays.includes(candidate)) {
      if (offset === 1) return `Amanhã (${WEEK_DAYS[candidate].label}) às ${timeStr}`;
      return `${WEEK_DAYS[candidate].full} às ${timeStr}`;
    }
  }
  return `Próximo dia marcado às ${timeStr}`;
}

type DailyStatusKind = 'paused' | 'not_today' | 'done_today' | 'firing_now' | 'pending_today';

interface ScheduleDailyStatus {
  kind: DailyStatusKind;
  isDisabledForToday: boolean;
  badgeText: string;
  nextRunText: string;
}

function getScheduleDailyStatus(sched: FreshBatchSchedule, clock: SaoPauloClock): ScheduleDailyStatus {
  const days = Array.isArray(sched.daysOfWeek) && sched.daysOfWeek.length > 0
    ? sched.daysOfWeek.map(Number)
    : [0, 1, 2, 3, 4, 5, 6];

  if (sched.active === false) {
    return {
      kind: 'paused',
      isDisabledForToday: true,
      badgeText: 'Pausado manualmente',
      nextRunText: 'Clique em Ativar para reabilitar',
    };
  }

  const nextDayText = getNextActiveDayLabel(days, clock.dayOfWeek, sched.time);

  if (!days.includes(clock.dayOfWeek)) {
    return {
      kind: 'not_today',
      isDisabledForToday: true,
      badgeText: 'Fora do dia de hoje',
      nextRunText: `Próximo: ${nextDayText}`,
    };
  }

  const triggeredToday =
    typeof sched.lastTriggeredDate === 'string' &&
    sched.lastTriggeredDate.startsWith(clock.dateKey);

  const schedMins = parseHHmmToMinutes(sched.time);

  if (triggeredToday) {
    return {
      kind: 'done_today',
      isDisabledForToday: true,
      badgeText: 'Concluído hoje (desabilitado)',
      nextRunText: `Reativa automaticamente: ${nextDayText}`,
    };
  }

  if (clock.totalMinutes > schedMins) {
    return {
      kind: 'done_today',
      isDisabledForToday: true,
      badgeText: 'Horário já passou hoje (desabilitado)',
      nextRunText: `Disponível novamente: ${nextDayText}`,
    };
  }

  if (clock.totalMinutes === schedMins) {
    return {
      kind: 'firing_now',
      isDisabledForToday: false,
      badgeText: 'Disparando agora!',
      nextRunText: `Próximo após hoje: ${nextDayText}`,
    };
  }

  const diffMins = schedMins - clock.totalMinutes;
  const hrs = Math.floor(diffMins / 60);
  const mins = diffMins % 60;
  const countdown = hrs > 0 ? `${hrs}h ${mins}min` : `${mins} min`;

  return {
    kind: 'pending_today',
    isDisabledForToday: false,
    badgeText: `Ativo hoje • em ${countdown}`,
    nextRunText: `Dispara hoje às ${sched.time}`,
  };
}

export const FreshBatchControlCard: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const [activeBatch, setActiveBatch] = useState<FreshBatchState>({ active: false });
  const [customLabel, setCustomLabel] = useState('Pão Francês quentinho saindo agora!');
  const [durationMinutes, setDurationMinutes] = useState<number>(10);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(true);
  const [voiceRepeatCount, setVoiceRepeatCount] = useState<number>(1);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [nowTick, setNowTick] = useState(Date.now());

  // Botões rápidos editáveis (persistidos no PostgreSQL)
  const [presets, setPresets] = useState<FreshBatchPreset[]>(FALLBACK_PRESET_BATCHES);
  const [presetsLoaded, setPresetsLoaded] = useState(false);
  const [showPresetModal, setShowPresetModal] = useState(false);
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [presetShortInput, setPresetShortInput] = useState('');
  const [presetLabelInput, setPresetLabelInput] = useState('');
  const [presetIconInput, setPresetIconInput] = useState('🥖');
  const [presetFormError, setPresetFormError] = useState<string | null>(null);
  const [savingPreset, setSavingPreset] = useState(false);

  // Modal de confirmação in-app (sem window.confirm)
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Horários programados & Produtos
  const [schedules, setSchedules] = useState<FreshBatchSchedule[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [showScheduleForm, setShowScheduleForm] = useState(false);
  const [editingScheduleId, setEditingScheduleId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'done' | 'paused'>('all');

  // Mensagem única exata (falada palavra por palavra sem acrescentar frases)
  const [schedMessage, setSchedMessage] = useState('Pão Francês quentinho saindo agora!');
  const [schedTimesInput, setSchedTimesInput] = useState('06:30, 16:30');
  const [quickTimePicker, setQuickTimePicker] = useState('09:00');
  const [schedDays, setSchedDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [schedDuration, setSchedDuration] = useState<number>(10);
  const [schedVoiceEnabled, setSchedVoiceEnabled] = useState<boolean>(true);
  const [schedRepeatCount, setSchedRepeatCount] = useState<number>(1);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [updatingScheduleId, setUpdatingScheduleId] = useState<string | null>(null);

  // Cadastro rápido de produto inline
  const [showNewProductBox, setShowNewProductBox] = useState(false);
  const [newProductName, setNewProductName] = useState('');
  const [newProductPrice, setNewProductPrice] = useState('8.90');
  const [newProductCatId, setNewProductCatId] = useState('');
  const [creatingProduct, setCreatingProduct] = useState(false);

  const spClock = useMemo(() => getSaoPauloClockNow(nowTick), [nowTick]);

  const showTempFeedback = (msg: string, ms = 4500, type: 'success' | 'error' = 'success') => {
    setFeedback({ text: msg, type });
    setTimeout(() => setFeedback((curr) => (curr?.text === msg ? null : curr)), ms);
  };

  const loadBatch = async () => {
    try {
      const res = await fetch('/api/db/fresh-batch', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setActiveBatch(data || { active: false });
      }
    } catch {}
  };

  const loadSchedules = async () => {
    try {
      const res = await fetch('/api/db/fresh-batch-schedules', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) setSchedules(data);
      }
    } catch {}
  };

  const loadPresets = async () => {
    try {
      const res = await fetch('/api/db/fresh-batch-presets', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          setPresets(data);
          setPresetsLoaded(true);
        }
      }
    } catch {}
  };

  const loadCatalog = async () => {
    try {
      const [pRes, cRes] = await Promise.all([
        fetch('/api/db/products', { cache: 'no-store' }),
        fetch('/api/db/categories', { cache: 'no-store' }),
      ]);
      if (pRes.ok) setProducts(await pRes.json());
      if (cRes.ok) {
        const cats = await cRes.json();
        setCategories(cats);
        if (cats.length > 0 && !newProductCatId) setNewProductCatId(cats[0].id);
      }
    } catch {}
  };

  useEffect(() => {
    loadBatch();
    loadPresets();
    loadSchedules();
    loadCatalog();
    const timer = setInterval(() => setNowTick(Date.now()), 10000);
    const unsub = sseManager.subscribe((msg) => {
      if (msg?.target === 'fresh_batch') {
        setActiveBatch(msg.freshBatch || { active: false });
      } else if (msg?.target === 'fresh_batch_schedules') {
        loadSchedules();
      } else if (msg?.target === 'fresh_batch_presets') {
        loadPresets();
      }
    });
    return () => {
      clearInterval(timer);
      unsub();
    };
  }, []);

  const remainingMs = activeBatch.active && activeBatch.expiresAt ? Math.max(0, activeBatch.expiresAt - nowTick) : 0;
  const isCurrentlyActive = activeBatch.active && remainingMs > 0;
  const remainingMins = Math.ceil(remainingMs / 60000);

  const handleLaunch = async (labelToSend?: string) => {
    setLoading(true);
    setFeedback(null);
    const exactMessage = (labelToSend || customLabel).trim();
    if (!exactMessage) {
      showTempFeedback('Digite a mensagem antes de anunciar.');
      setLoading(false);
      return;
    }
    try {
      const res = await fetch('/api/db/fresh-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: exactMessage,
          voiceMessage: exactMessage,
          durationMinutes,
          voiceEnabled,
          voiceRepeatCount,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setActiveBatch(data.freshBatch || { active: true });
        showTempFeedback(
          voiceEnabled
            ? 'Anúncio disparado! A voz falará exatamente o texto digitado, sem cobrir o cardápio.'
            : 'Aviso acionado em segundo plano!'
        );
      }
    } catch {}
    setLoading(false);
  };

  const handleStop = async () => {
    setLoading(true);
    try {
      await fetch('/api/db/fresh-batch', { method: 'DELETE' });
      setActiveBatch({ active: false });
      showTempFeedback('Alerta encerrado.', 2500);
    } catch {}
    setLoading(false);
  };

  const handleTestVoice = (exactText?: string, repeat = 1) => {
    const speech = buildFornadaSpeechText(exactText || customLabel, exactText || customLabel);
    if (!speech) return;
    playPleasantChime('fornada');
    setTimeout(() => {
      speakFemalePtBr(speech, { repeat });
    }, 650);
  };

  // --- CRUD de Botões Rápidos com Mensagens de Confirmação ---
  const openCreatePresetModal = () => {
    setEditingPresetId(null);
    setPresetShortInput('');
    setPresetLabelInput('');
    setPresetIconInput('🥖');
    setPresetFormError(null);
    setShowPresetModal(true);
  };

  const openEditPresetModal = (preset: FreshBatchPreset) => {
    setEditingPresetId(preset.id);
    setPresetShortInput(preset.short);
    setPresetLabelInput(preset.label);
    setPresetIconInput(preset.icon || '🥖');
    setPresetFormError(null);
    setShowPresetModal(true);
  };

  const closePresetModal = () => {
    setShowPresetModal(false);
    setEditingPresetId(null);
    setPresetFormError(null);
  };

  const handleRequestSavePreset = (e: React.FormEvent) => {
    e.preventDefault();
    const short = presetShortInput.trim();
    const label = presetLabelInput.trim();
    const icon = presetIconInput.trim() || '📢';
    if (!short) {
      setPresetFormError('Informe o nome do botão.');
      return;
    }
    if (!label) {
      setPresetFormError('Informe a mensagem exata que a voz feminina vai falar.');
      return;
    }
    setPresetFormError(null);

    if (editingPresetId) {
      setConfirmDialog({
        kind: 'edit_preset',
        title: 'Confirmar alteração do botão?',
        description: 'Revise os dados abaixo antes de salvar as alterações deste botão de anúncio rápido:',
        previewIcon: icon,
        previewTitle: short,
        previewMessage: label,
        confirmLabel: 'Sim, Salvar Alterações',
        tone: 'primary',
        onConfirm: async () => {
          setSavingPreset(true);
          try {
            const res = await fetch(`/api/db/fresh-batch-presets/${encodeURIComponent(editingPresetId)}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ short, label, icon }),
            });
            if (res.ok) {
              const updated = await res.json();
              setPresets((prev) => prev.map((p) => (p.id === editingPresetId ? updated : p)));
              closePresetModal();
              showTempFeedback(`Botão "${short}" atualizado com sucesso!`);
            } else {
              const errData = await res.json().catch(() => null);
              showTempFeedback(errData?.error || 'Não foi possível atualizar o botão.', 4500, 'error');
            }
          } catch {
            showTempFeedback('Erro de conexão ao atualizar o botão.', 4500, 'error');
          }
          setSavingPreset(false);
        },
      });
    } else {
      setConfirmDialog({
        kind: 'create_preset',
        title: 'Confirmar cadastro do novo botão?',
        description: 'Este botão ficará salvo permanentemente para disparo rápido na TV:',
        previewIcon: icon,
        previewTitle: short,
        previewMessage: label,
        confirmLabel: 'Sim, Cadastrar Botão',
        tone: 'primary',
        onConfirm: async () => {
          setSavingPreset(true);
          try {
            const res = await fetch('/api/db/fresh-batch-presets', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ short, label, icon }),
            });
            if (res.ok) {
              const created = await res.json();
              setPresets((prev) => [...prev, created]);
              closePresetModal();
              showTempFeedback(`Botão "${short}" cadastrado com sucesso!`);
            } else {
              const errData = await res.json().catch(() => null);
              showTempFeedback(errData?.error || 'Não foi possível cadastrar o botão.', 4500, 'error');
            }
          } catch {
            showTempFeedback('Erro de conexão ao cadastrar o botão.', 4500, 'error');
          }
          setSavingPreset(false);
        },
      });
    }
  };

  const handleRequestDeletePreset = (preset: FreshBatchPreset) => {
    setConfirmDialog({
      kind: 'delete_preset',
      title: 'Excluir botão de anúncio?',
      description: 'Tem certeza que deseja excluir este botão? Ele será removido permanentemente da lista de disparo rápido.',
      previewIcon: preset.icon || '📢',
      previewTitle: preset.short,
      previewMessage: preset.label,
      confirmLabel: 'Sim, Excluir Botão',
      tone: 'danger',
      onConfirm: async () => {
        try {
          const res = await fetch(`/api/db/fresh-batch-presets/${encodeURIComponent(preset.id)}`, {
            method: 'DELETE',
          });
          if (res.ok) {
            setPresets((prev) => prev.filter((p) => p.id !== preset.id));
            showTempFeedback(`Botão "${preset.short}" excluído com sucesso!`);
          } else {
            showTempFeedback('Não foi possível excluir o botão.', 4500, 'error');
          }
        } catch {
          showTempFeedback('Erro de conexão ao excluir o botão.', 4500, 'error');
        }
      },
    });
  };

  const handleRequestResetPresets = () => {
    setConfirmDialog({
      kind: 'reset_presets',
      title: 'Restaurar botões padrão?',
      description: 'Deseja restaurar os 4 botões padrão (Pão Francês, Pão de Queijo, Croissant e Bolo)?',
      previewIcon: '🥖',
      previewTitle: '4 Botões Padrão da Padaria',
      previewMessage: 'Você poderá editar ou excluir qualquer um deles depois.',
      confirmLabel: 'Sim, Restaurar Padrões',
      tone: 'primary',
      onConfirm: async () => {
        try {
          const res = await fetch('/api/db/fresh-batch-presets/reset-defaults', { method: 'POST' });
          if (res.ok) {
            const list = await res.json();
            if (Array.isArray(list)) setPresets(list);
            showTempFeedback('Botões padrão restaurados com sucesso!');
          }
        } catch {
          showTempFeedback('Erro ao restaurar botões padrão.', 4500, 'error');
        }
      },
    });
  };

  const handleExecuteConfirmDialog = async () => {
    if (!confirmDialog || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await confirmDialog.onConfirm();
    } finally {
      setConfirmBusy(false);
      setConfirmDialog(null);
    }
  };

  const resetScheduleForm = () => {
    setEditingScheduleId(null);
    setSchedMessage('Pão Francês quentinho saindo agora!');
    setSchedTimesInput('06:30, 16:30');
    setSchedDays([0, 1, 2, 3, 4, 5, 6]);
    setSchedDuration(10);
    setSchedVoiceEnabled(true);
    setSchedRepeatCount(1);
    setShowScheduleForm(false);
    setShowNewProductBox(false);
  };

  const handleEditSchedule = (sched: FreshBatchSchedule) => {
    setEditingScheduleId(sched.id);
    // Carrega o texto exato que estava configurado na voz (ou o título caso vazio)
    setSchedMessage((sched.voiceMessage && sched.voiceMessage.trim()) ? sched.voiceMessage : sched.label);
    setSchedTimesInput(sched.time);
    setSchedDays(Array.isArray(sched.daysOfWeek) && sched.daysOfWeek.length > 0 ? sched.daysOfWeek : [0, 1, 2, 3, 4, 5, 6]);
    setSchedDuration(sched.durationMinutes || 10);
    setSchedVoiceEnabled(sched.voiceEnabled !== false);
    setSchedRepeatCount(sched.voiceRepeatCount || 1);
    setShowScheduleForm(true);
  };

  const handleAppendTimeFromPicker = () => {
    if (!/^\d{2}:\d{2}$/.test(quickTimePicker)) return;
    const currentList = schedTimesInput
      .split(/[,;\s]+/)
      .map((t) => t.trim())
      .filter((t) => /^\d{2}:\d{2}$/.test(t));
    if (editingScheduleId) {
      setSchedTimesInput(quickTimePicker);
      return;
    }
    if (!currentList.includes(quickTimePicker)) {
      const nextList = [...currentList, quickTimePicker].sort();
      setSchedTimesInput(nextList.join(', '));
    }
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    const exactMessage = schedMessage.trim();
    if (!exactMessage) {
      showTempFeedback('Digite a mensagem que o agente deverá falar.');
      return;
    }

    const rawTimes = [...new Set(
      schedTimesInput
        .split(/[,;\s]+/)
        .map((t) => t.trim())
        .filter((t) => /^\d{2}:\d{2}$/.test(t))
    )];

    if (rawTimes.length === 0) {
      showTempFeedback('Informe ao menos um horário válido no formato HH:MM (ex: 06:30, 16:30).');
      return;
    }

    if (schedDays.length === 0) {
      showTempFeedback('Selecione pelo menos 1 dia da semana para o agendamento.');
      return;
    }

    setSavingSchedule(true);
    try {
      const basePayload = {
        label: exactMessage.slice(0, 220),
        voiceMessage: exactMessage.slice(0, 300),
        daysOfWeek: schedDays,
        durationMinutes: schedDuration,
        voiceEnabled: schedVoiceEnabled,
        voiceRepeatCount: schedRepeatCount,
        active: true,
      };

      if (editingScheduleId) {
        const payload = { ...basePayload, time: rawTimes[0] };
        const res = await fetch(`/api/db/fresh-batch-schedules/${encodeURIComponent(editingScheduleId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          await loadSchedules();
          showTempFeedback(`Horário ${rawTimes[0]} atualizado com sucesso!`);
          resetScheduleForm();
        }
      } else {
        for (const t of rawTimes) {
          const payload = { ...basePayload, time: t };
          await fetch('/api/db/fresh-batch-schedules', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
        }
        await loadSchedules();
        showTempFeedback(`${rawTimes.length} horário(s) programado(s) com sucesso!`);
        resetScheduleForm();
      }
    } catch {}
    setSavingSchedule(false);
  };

  const handleCreateProductInline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProductName.trim()) return;
    setCreatingProduct(true);
    try {
      const res = await fetch('/api/db/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newProductName.trim(),
          price: parseFloat(newProductPrice) || 0,
          categoryId: newProductCatId || (categories[0]?.id || ''),
          description: `${newProductName.trim()} fresquinho feito na hora.`,
          isActive: true,
          availableForDelivery: true,
          availableInStore: true,
          availableForKiosk: true,
        }),
      });
      if (res.ok) {
        const prod = await res.json();
        await loadCatalog();
        const pName = prod.name || newProductName.trim();
        setSchedMessage(`${pName} quentinho saindo agora!`);
        setShowNewProductBox(false);
        setNewProductName('');
        showTempFeedback(`Produto "${pName}" criado e selecionado! Edite a mensagem como desejar.`);
      }
    } catch {}
    setCreatingProduct(false);
  };

  const handleToggleScheduleActive = async (sched: FreshBatchSchedule) => {
    setUpdatingScheduleId(sched.id);
    try {
      const res = await fetch(`/api/db/fresh-batch-schedules/${encodeURIComponent(sched.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: !sched.active }),
      });
      if (res.ok) {
        await loadSchedules();
      }
    } catch {}
    setUpdatingScheduleId(null);
  };

  const handleToggleDayOnCard = async (sched: FreshBatchSchedule, dayVal: number) => {
    const currentDays = Array.isArray(sched.daysOfWeek) && sched.daysOfWeek.length > 0
      ? sched.daysOfWeek.map(Number)
      : [0, 1, 2, 3, 4, 5, 6];

    const hasDay = currentDays.includes(dayVal);
    if (hasDay && currentDays.length === 1) {
      showTempFeedback('Mantenha pelo menos 1 dia selecionado (ou clique em Pausar para desativar).');
      return;
    }

    const nextDays = hasDay
      ? currentDays.filter((d) => d !== dayVal)
      : [...currentDays, dayVal].sort((a, b) => a - b);

    setUpdatingScheduleId(sched.id);
    try {
      const res = await fetch(`/api/db/fresh-batch-schedules/${encodeURIComponent(sched.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ daysOfWeek: nextDays }),
      });
      if (res.ok) {
        setSchedules((prev) =>
          prev.map((item) => (item.id === sched.id ? { ...item, daysOfWeek: nextDays } : item))
        );
      }
    } catch {}
    setUpdatingScheduleId(null);
  };

  const handleTriggerScheduleNow = async (sched: FreshBatchSchedule) => {
    try {
      const res = await fetch(`/api/db/fresh-batch-schedules/${encodeURIComponent(sched.id)}/trigger`, {
        method: 'POST',
      });
      if (res.ok) {
        const data = await res.json();
        setActiveBatch(data.freshBatch || { active: true });
        showTempFeedback(`"${sched.voiceMessage || sched.label}" anunciado agora!`);
      }
    } catch {}
  };

  const handleRequestDeleteSchedule = (sched: FreshBatchSchedule) => {
    const spokenText = (sched.voiceMessage && sched.voiceMessage.trim()) ? sched.voiceMessage : sched.label;
    setConfirmDialog({
      kind: 'delete_schedule',
      title: 'Excluir horário programado?',
      description: 'Tem certeza que deseja excluir este agendamento automático?',
      previewIcon: '⏰',
      previewTitle: `Horário ${sched.time}`,
      previewMessage: spokenText,
      confirmLabel: 'Sim, Excluir Agendamento',
      tone: 'danger',
      onConfirm: async () => {
        try {
          const res = await fetch(`/api/db/fresh-batch-schedules/${encodeURIComponent(sched.id)}`, {
            method: 'DELETE',
          });
          if (res.ok) {
            setSchedules((prev) => prev.filter((s) => s.id !== sched.id));
            showTempFeedback(`Agendamento das ${sched.time} excluído com sucesso!`);
          }
        } catch {
          showTempFeedback('Erro ao excluir agendamento.', 4500, 'error');
        }
      },
    });
  };

  const handleCreateQuickDefaults = async (presetType: 'pao_frances' | 'pao_de_queijo') => {
    setSavingSchedule(true);
    try {
      const items =
        presetType === 'pao_frances'
          ? [
              {
                label: 'Pão Francês quentinho saindo agora!',
                voiceMessage: 'Pão Francês quentinho saindo agora!',
                time: '06:30',
              },
              {
                label: 'Pão Francês quentinho saindo agora!',
                voiceMessage: 'Pão Francês quentinho saindo agora!',
                time: '16:30',
              },
            ]
          : [
              {
                label: 'Pão de Queijo quentinho assado na hora!',
                voiceMessage: 'Pão de Queijo quentinho assado na hora!',
                time: '08:00',
              },
              {
                label: 'Pão de Queijo quentinho assado na hora!',
                voiceMessage: 'Pão de Queijo quentinho assado na hora!',
                time: '15:30',
              },
            ];

      for (const item of items) {
        await fetch('/api/db/fresh-batch-schedules', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...item,
            daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
            durationMinutes: 10,
            voiceEnabled: true,
            voiceRepeatCount: 1,
            active: true,
          }),
        });
      }
      await loadSchedules();
      showTempFeedback('Horários padrão adicionados! Você pode editar texto, hora e dias a qualquer momento.');
    } catch {}
    setSavingSchedule(false);
  };

  const toggleDay = (dayVal: number) => {
    setSchedDays((prev) => {
      if (prev.includes(dayVal)) {
        if (prev.length === 1) {
          showTempFeedback('Selecione pelo menos 1 dia da semana.');
          return prev;
        }
        return prev.filter((d) => d !== dayVal);
      }
      return [...prev, dayVal].sort((a, b) => a - b);
    });
  };

  const schedulesWithStatus = useMemo(() => {
    return schedules.map((s) => ({
      schedule: s,
      status: getScheduleDailyStatus(s, spClock),
    }));
  }, [schedules, spClock]);

  const counts = useMemo(() => {
    let pending = 0;
    let done = 0;
    let paused = 0;
    schedulesWithStatus.forEach(({ status }) => {
      if (status.kind === 'pending_today' || status.kind === 'firing_now') pending++;
      else if (status.kind === 'done_today' || status.kind === 'not_today') done++;
      else if (status.kind === 'paused') paused++;
    });
    return { pending, done, paused, total: schedulesWithStatus.length };
  }, [schedulesWithStatus]);

  const filteredSchedules = useMemo(() => {
    if (statusFilter === 'all') return schedulesWithStatus;
    if (statusFilter === 'pending') {
      return schedulesWithStatus.filter(
        (x) => x.status.kind === 'pending_today' || x.status.kind === 'firing_now'
      );
    }
    if (statusFilter === 'done') {
      return schedulesWithStatus.filter(
        (x) => x.status.kind === 'done_today' || x.status.kind === 'not_today'
      );
    }
    return schedulesWithStatus.filter((x) => x.status.kind === 'paused');
  }, [schedulesWithStatus, statusFilter]);

  return (
    <div className={`bg-gradient-to-br from-amber-50 to-orange-50 border border-amber-200 rounded-2xl ${compact ? 'p-4' : 'p-5'} shadow-sm space-y-4`}>
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center shadow-sm">
            <Flame className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-black text-amber-950 flex flex-wrap items-center gap-2">
              <span>Anúncios de Voz na TV (Fornada &amp; Mensagens Programadas)</span>
            </h3>
            <p className="text-xs text-amber-800/80">
              A voz feminina fala <strong>exatamente o texto que você criar</strong>, sem acrescentar palavras extras. Horários vencidos hoje ficam desabilitados até o próximo dia marcado.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 bg-white/90 border border-amber-200 px-3 py-1.5 rounded-xl text-xs font-bold text-stone-700">
            <Clock className="w-3.5 h-3.5 text-amber-600" />
            <span>{spClock.dayName}</span>
            <span className="font-mono font-black text-amber-800">{spClock.timeHHmm}</span>
          </div>
          {isCurrentlyActive && (
            <div className="flex items-center gap-2 bg-emerald-600 text-white px-3 py-1.5 rounded-xl text-xs font-bold shadow-sm">
              <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
              <span>NO AR ({remainingMins} min)</span>
              <button
                type="button"
                onClick={handleStop}
                disabled={loading}
                className="ml-1 bg-white/20 hover:bg-white/30 px-2 py-0.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer"
              >
                Encerrar
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Disparo Rápido 1 Clique (Botões Editáveis, Excluíveis e Cadastráveis) */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {presets.map((p) => (
            <div
              key={p.id}
              className="group flex items-stretch rounded-xl bg-white border border-amber-200 shadow-sm overflow-hidden transition-all hover:border-amber-400"
            >
              <button
                type="button"
                disabled={loading}
                title={`Clique para anunciar agora: "${p.label}"`}
                onClick={() => {
                  setCustomLabel(p.label);
                  handleLaunch(p.label);
                }}
                className="px-3 py-2 hover:bg-amber-50 text-amber-950 text-xs font-bold flex items-center gap-1.5 transition-colors active:scale-[0.98] disabled:opacity-60 cursor-pointer"
              >
                <span>{p.icon || '📢'}</span>
                <span>{p.short}</span>
              </button>
              <div className="flex items-center border-l border-amber-200/80 bg-amber-50/40">
                <button
                  type="button"
                  onClick={() => openEditPresetModal(p)}
                  title={`Editar botão "${p.short}"`}
                  aria-label={`Editar botão ${p.short}`}
                  className="px-2 py-2 text-stone-500 hover:text-amber-800 hover:bg-amber-100/80 transition-colors cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleRequestDeletePreset(p)}
                  title={`Excluir botão "${p.short}"`}
                  aria-label={`Excluir botão ${p.short}`}
                  className="px-2 py-2 border-l border-amber-200/60 text-stone-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}

          <button
            type="button"
            onClick={openCreatePresetModal}
            className="px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Novo Botão</span>
          </button>

          {presetsLoaded && presets.length === 0 && (
            <button
              type="button"
              onClick={handleRequestResetPresets}
              className="px-3 py-2 rounded-xl bg-white hover:bg-stone-100 border border-stone-300 text-stone-700 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Restaurar Padrões</span>
            </button>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
          <input
            type="text"
            value={customLabel}
            onChange={(e) => setCustomLabel(e.target.value)}
            placeholder="Digite exatamente o que a voz feminina deve falar..."
            maxLength={300}
            className="flex-1 px-3 py-2 rounded-xl bg-white border border-amber-200 text-sm text-gray-800 font-medium focus:outline-none focus:ring-2 focus:ring-amber-400"
          />
          <div className="flex items-center gap-1.5 bg-white border border-amber-200 rounded-xl px-2 py-1">
            <Clock className="w-4 h-4 text-amber-600 shrink-0" />
            {[5, 10, 15, 30].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setDurationMinutes(m)}
                className={`px-2 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  durationMinutes === m
                    ? 'bg-amber-500 text-white'
                    : 'text-gray-600 hover:bg-amber-50'
                }`}
              >
                {m}m
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => handleLaunch()}
            disabled={loading}
            className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black flex items-center justify-center gap-1.5 shadow-sm transition-colors disabled:opacity-60 cursor-pointer"
          >
            <Megaphone className="w-4 h-4" />
            <span>Anunciar Agora</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 bg-white/80 border border-amber-200/80 rounded-xl px-3 py-2">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs font-bold text-stone-800 cursor-pointer">
              <input
                type="checkbox"
                checked={voiceEnabled}
                onChange={(e) => setVoiceEnabled(e.target.checked)}
                className="w-4 h-4 accent-amber-600 rounded cursor-pointer"
              />
              <span>Falar mensagem exata com Voz Feminina na TV</span>
            </label>
            {voiceEnabled && (
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-stone-500 font-medium">Repetições:</span>
                {[1, 2].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setVoiceRepeatCount(r)}
                    className={`px-2 py-0.5 rounded-md font-bold cursor-pointer ${
                      voiceRepeatCount === r
                        ? 'bg-rose-600 text-white'
                        : 'bg-stone-100 text-stone-700 hover:bg-stone-200'
                    }`}
                  >
                    {r}x
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => handleTestVoice(customLabel, 1)}
            className="px-3 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-800 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span>Ouvir Teste</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`flex items-center justify-between gap-2 text-xs font-bold px-3.5 py-2.5 rounded-xl border ${
            feedback.type === 'error'
              ? 'text-red-700 bg-red-50 border-red-200'
              : 'text-emerald-800 bg-emerald-50 border-emerald-300'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="p-0.5 rounded-md hover:bg-black/5 cursor-pointer"
            aria-label="Fechar aviso"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Programação Automática de Horários e Dias */}
      <div className="pt-3 border-t border-amber-200/80 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <CalendarClock className="w-4 h-4 text-amber-700" />
            <h4 className="text-xs font-black uppercase tracking-wider text-amber-950">
              Horários Programados ({counts.total})
            </h4>
            {counts.total > 0 && (
              <div className="flex items-center gap-1.5 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => setStatusFilter('all')}
                  className={`px-2 py-0.5 rounded-lg border cursor-pointer transition-colors ${
                    statusFilter === 'all'
                      ? 'bg-stone-800 text-white border-stone-800'
                      : 'bg-white text-stone-600 border-stone-200 hover:bg-stone-50'
                  }`}
                >
                  Todos ({counts.total})
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('pending')}
                  className={`px-2 py-0.5 rounded-lg border cursor-pointer transition-colors ${
                    statusFilter === 'pending'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-white text-emerald-700 border-emerald-200 hover:bg-emerald-50'
                  }`}
                >
                  Ativos hoje ({counts.pending})
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('done')}
                  className={`px-2 py-0.5 rounded-lg border cursor-pointer transition-colors ${
                    statusFilter === 'done'
                      ? 'bg-stone-600 text-white border-stone-600'
                      : 'bg-white text-stone-500 border-stone-200 hover:bg-stone-50'
                  }`}
                >
                  Encerrados hoje ({counts.done})
                </button>
                {counts.paused > 0 && (
                  <button
                    type="button"
                    onClick={() => setStatusFilter('paused')}
                    className={`px-2 py-0.5 rounded-lg border cursor-pointer transition-colors ${
                      statusFilter === 'paused'
                        ? 'bg-amber-700 text-white border-amber-700'
                        : 'bg-white text-amber-800 border-amber-200 hover:bg-amber-50'
                    }`}
                  >
                    Pausados ({counts.paused})
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {schedules.length === 0 && (
              <>
                <button
                  type="button"
                  disabled={savingSchedule}
                  onClick={() => handleCreateQuickDefaults('pao_frances')}
                  className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-amber-100 border border-amber-300 text-amber-900 text-[11px] font-bold cursor-pointer"
                >
                  + Padrão Pão Francês (06:30 / 16:30)
                </button>
                <button
                  type="button"
                  disabled={savingSchedule}
                  onClick={() => handleCreateQuickDefaults('pao_de_queijo')}
                  className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-amber-100 border border-amber-300 text-amber-900 text-[11px] font-bold cursor-pointer"
                >
                  + Padrão Pão de Queijo (08:00 / 15:30)
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                if (showScheduleForm) {
                  resetScheduleForm();
                } else {
                  setShowScheduleForm(true);
                }
              }}
              className="px-3 py-1.5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{showScheduleForm ? 'Fechar Formulário' : 'Novo Agendamento'}</span>
            </button>
          </div>
        </div>

        {/* Formulário de Novo/Editar Horário */}
        {showScheduleForm && (
          <form onSubmit={handleSaveSchedule} className="bg-white border border-amber-300 rounded-2xl p-4 space-y-3.5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-2.5">
              <span className="text-xs font-black text-stone-800">
                {editingScheduleId ? 'Editar Mensagem e Horário Programado' : 'Programar Nova Mensagem por Horário e Dia'}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {products.length > 0 && (
                  <select
                    onChange={(e) => {
                      const p = products.find((prod) => prod.id === e.target.value);
                      if (p) {
                        setSchedMessage(`${p.name} quentinho saindo agora!`);
                      }
                    }}
                    defaultValue=""
                    className="px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-[11px] font-bold text-amber-900 cursor-pointer outline-none"
                  >
                    <option value="" disabled>Puxar nome de produto...</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>📦 {p.name}</option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => setShowNewProductBox(!showNewProductBox)}
                  className="px-2.5 py-1 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Package className="w-3.5 h-3.5" />
                  <span>{showNewProductBox ? 'Fechar' : '+ Criar Produto'}</span>
                </button>
              </div>
            </div>

            {/* Caixa de Criação Rápida de Produto */}
            {showNewProductBox && (
              <div className="bg-orange-50 border border-orange-200 rounded-xl p-3 space-y-2">
                <p className="text-[11px] font-bold text-orange-900">Cadastrar Novo Produto no Cardápio</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="text"
                    value={newProductName}
                    onChange={(e) => setNewProductName(e.target.value)}
                    placeholder="Nome do produto (ex: Pão Integral)"
                    className="px-3 py-1.5 bg-white border border-orange-300 rounded-lg text-xs font-medium outline-none"
                  />
                  <input
                    type="number"
                    step="0.01"
                    value={newProductPrice}
                    onChange={(e) => setNewProductPrice(e.target.value)}
                    placeholder="Preço R$"
                    className="px-3 py-1.5 bg-white border border-orange-300 rounded-lg text-xs font-medium outline-none"
                  />
                  <div className="flex gap-2">
                    <select
                      value={newProductCatId}
                      onChange={(e) => setNewProductCatId(e.target.value)}
                      className="flex-1 px-2.5 py-1.5 bg-white border border-orange-300 rounded-lg text-xs font-medium outline-none"
                    >
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={creatingProduct}
                      onClick={handleCreateProductInline}
                      className="px-3 py-1.5 bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold rounded-lg shrink-0 cursor-pointer"
                    >
                      {creatingProduct ? 'Salvando...' : 'Salvar'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Mensagem exata (falada literalmente pela voz) */}
            <div>
              <label className="block text-[11px] font-bold text-stone-700 mb-1">
                Mensagem exata que a voz feminina vai falar (sem acréscimos automáticos)
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  value={schedMessage}
                  onChange={(e) => setSchedMessage(e.target.value)}
                  maxLength={300}
                  placeholder="Ex: Atenção clientes, acabou de sair pão francês quentinho!"
                  className="flex-1 px-3 py-2 rounded-xl border border-stone-300 text-xs font-medium text-stone-900 focus:ring-2 focus:ring-amber-500 outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleTestVoice(schedMessage, 1)}
                  className="px-3 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-800 text-xs font-bold flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>Ouvir Exato</span>
                </button>
              </div>
              <p className="text-[10px] text-stone-500 mt-1">
                A voz falará exatamente o que está escrito neste campo, sem adicionar &quot;venha ao balcão&quot; ou outras frases no final.
              </p>
            </div>

            {/* Horários */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-stone-700 mb-1">
                  {editingScheduleId ? 'Horário de Disparo (Brasília)' : 'Horários de Disparo (separe vários por vírgula)'}
                </label>
                <input
                  type="text"
                  required
                  value={schedTimesInput}
                  onChange={(e) => setSchedTimesInput(e.target.value)}
                  placeholder="Ex: 06:30, 09:00, 12:30, 16:30"
                  className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs font-bold text-stone-900 focus:ring-2 focus:ring-amber-500 outline-none font-mono"
                />
                <p className="text-[10px] text-stone-500 mt-0.5">
                  Assim que cada horário passar no dia, ele fica desabilitado até o próximo dia marcado.
                </p>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-stone-700 mb-1">
                  Adicionar horário pelo relógio
                </label>
                <div className="flex gap-2">
                  <input
                    type="time"
                    value={quickTimePicker}
                    onChange={(e) => setQuickTimePicker(e.target.value)}
                    className="flex-1 px-3 py-2 rounded-xl border border-stone-300 text-xs font-bold text-stone-900 outline-none focus:ring-2 focus:ring-amber-500 font-mono"
                  />
                  <button
                    type="button"
                    onClick={handleAppendTimeFromPicker}
                    className="px-3 py-2 rounded-xl bg-amber-100 hover:bg-amber-200 border border-amber-300 text-amber-950 text-xs font-bold cursor-pointer shrink-0"
                  >
                    {editingScheduleId ? 'Usar Hora' : '+ Incluir'}
                  </button>
                </div>
              </div>
            </div>

            {/* Controle aprimorado de Dias da Semana */}
            <div className="bg-stone-50 border border-stone-200 rounded-xl p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-black text-stone-700 flex items-center gap-1.5">
                  <CalendarDays className="w-3.5 h-3.5 text-amber-600" />
                  <span>Dias da Semana em que este aviso será reativado automaticamente</span>
                </span>
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => setSchedDays([0, 1, 2, 3, 4, 5, 6])}
                    className="px-2 py-0.5 rounded-md bg-white hover:bg-amber-50 border border-stone-200 text-[10px] font-bold text-stone-700 cursor-pointer"
                  >
                    Todos os dias
                  </button>
                  <button
                    type="button"
                    onClick={() => setSchedDays([1, 2, 3, 4, 5, 6])}
                    className="px-2 py-0.5 rounded-md bg-white hover:bg-amber-50 border border-stone-200 text-[10px] font-bold text-stone-700 cursor-pointer"
                  >
                    Seg a Sáb
                  </button>
                  <button
                    type="button"
                    onClick={() => setSchedDays([1, 2, 3, 4, 5])}
                    className="px-2 py-0.5 rounded-md bg-white hover:bg-amber-50 border border-stone-200 text-[10px] font-bold text-stone-700 cursor-pointer"
                  >
                    Seg a Sex
                  </button>
                  <button
                    type="button"
                    onClick={() => setSchedDays([0, 6])}
                    className="px-2 py-0.5 rounded-md bg-white hover:bg-amber-50 border border-stone-200 text-[10px] font-bold text-stone-700 cursor-pointer"
                  >
                    Fim de semana
                  </button>
                  <button
                    type="button"
                    onClick={() => setSchedDays([spClock.dayOfWeek])}
                    className="px-2 py-0.5 rounded-md bg-white hover:bg-amber-50 border border-stone-200 text-[10px] font-bold text-stone-700 cursor-pointer"
                  >
                    Somente hoje ({WEEK_DAYS[spClock.dayOfWeek]?.label})
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-7 gap-1.5">
                {WEEK_DAYS.map((d) => {
                  const selected = schedDays.includes(d.value);
                  const isToday = d.value === spClock.dayOfWeek;
                  return (
                    <button
                      key={d.value}
                      type="button"
                      onClick={() => toggleDay(d.value)}
                      className={`py-2 px-1 rounded-xl text-xs font-bold border transition-all flex flex-col items-center justify-center gap-0.5 cursor-pointer ${
                        selected
                          ? 'bg-amber-500 text-white border-amber-600 shadow-2xs'
                          : 'bg-white text-stone-500 border-stone-200 hover:bg-stone-100'
                      } ${isToday ? 'ring-2 ring-amber-400/70 ring-offset-1' : ''}`}
                    >
                      <span className="flex items-center gap-0.5">
                        {selected && <Check className="w-3 h-3" />}
                        {d.label}
                      </span>
                      {isToday && (
                        <span className={`text-[9px] uppercase font-black ${selected ? 'text-amber-100' : 'text-amber-600'}`}>
                          Hoje
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4">
                <div>
                  <span className="block text-[11px] font-bold text-stone-600 mb-1">Duração no Letreiro Inferior</span>
                  <select
                    value={schedDuration}
                    onChange={(e) => setSchedDuration(Number(e.target.value))}
                    className="px-2.5 py-1.5 rounded-lg border border-stone-300 text-xs font-bold text-stone-800 bg-white"
                  >
                    <option value={5}>5 minutos</option>
                    <option value={10}>10 minutos</option>
                    <option value={15}>15 minutos</option>
                    <option value={30}>30 minutos</option>
                  </select>
                </div>

                <div>
                  <span className="block text-[11px] font-bold text-stone-600 mb-1">Voz Feminina</span>
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1.5 text-xs font-bold text-stone-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={schedVoiceEnabled}
                        onChange={(e) => setSchedVoiceEnabled(e.target.checked)}
                        className="w-4 h-4 accent-rose-600 rounded cursor-pointer"
                      />
                      <span>Ativa</span>
                    </label>
                    {schedVoiceEnabled && (
                      <select
                        value={schedRepeatCount}
                        onChange={(e) => setSchedRepeatCount(Number(e.target.value))}
                        className="px-2 py-1 rounded-lg border border-stone-300 text-xs font-bold text-stone-800 bg-white"
                      >
                        <option value={1}>Falar 1x</option>
                        <option value={2}>Falar 2x</option>
                      </select>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={resetScheduleForm}
                  className="px-3.5 py-2 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 text-xs font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingSchedule}
                  className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black cursor-pointer disabled:opacity-60"
                >
                  {savingSchedule ? 'Salvando...' : editingScheduleId ? 'Salvar Alterações' : 'Salvar Horários'}
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Lista de Horários Salvos com Status Automático do Dia + Controle Rápido de Dias */}
        {filteredSchedules.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {filteredSchedules.map(({ schedule: s, status }) => {
              const spokenText = (s.voiceMessage && s.voiceMessage.trim()) ? s.voiceMessage : s.label;
              const days = Array.isArray(s.daysOfWeek) && s.daysOfWeek.length > 0
                ? s.daysOfWeek.map(Number)
                : [0, 1, 2, 3, 4, 5, 6];
              const isBusy = updatingScheduleId === s.id;

              const cardStyle =
                status.kind === 'firing_now'
                  ? 'bg-emerald-50/90 border-emerald-400 shadow-sm ring-1 ring-emerald-300'
                  : status.kind === 'pending_today'
                  ? 'bg-white border-amber-300 shadow-2xs'
                  : status.kind === 'paused'
                  ? 'bg-stone-100/80 border-stone-200 opacity-70'
                  : 'bg-stone-100/90 border-stone-200/90 opacity-80';

              const timeBadgeStyle =
                status.kind === 'firing_now'
                  ? 'bg-emerald-600 text-white animate-pulse'
                  : status.kind === 'pending_today'
                  ? 'bg-amber-600 text-white'
                  : 'bg-stone-400 text-white line-through';

              const statusPillStyle =
                status.kind === 'firing_now'
                  ? 'bg-emerald-600 text-white'
                  : status.kind === 'pending_today'
                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  : status.kind === 'done_today'
                  ? 'bg-stone-200 text-stone-700 border border-stone-300'
                  : status.kind === 'not_today'
                  ? 'bg-slate-200 text-slate-700 border border-slate-300'
                  : 'bg-amber-100 text-amber-900 border border-amber-200';

              return (
                <div
                  key={s.id}
                  className={`rounded-xl border p-3.5 flex flex-col gap-2.5 transition-all ${cardStyle}`}
                >
                  {/* Topo: Horário + Texto + Ações */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`px-2 py-0.5 rounded-lg font-mono text-xs font-black ${timeBadgeStyle}`}>
                          {s.time}
                        </span>
                        <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold flex items-center gap-1 ${statusPillStyle}`}>
                          {status.isDisabledForToday && status.kind !== 'paused' && <Lock className="w-2.5 h-2.5" />}
                          <span>{status.badgeText}</span>
                        </span>
                      </div>
                      <p className={`text-xs font-bold leading-snug break-words ${status.isDisabledForToday ? 'text-stone-500' : 'text-stone-900'}`}>
                        &ldquo;{spokenText}&rdquo;
                      </p>
                      <p className="text-[10px] font-semibold text-stone-500">
                        {status.nextRunText} • {s.durationMinutes} min
                        {s.voiceEnabled !== false && ` • Voz Feminina (${s.voiceRepeatCount || 1}x)`}
                      </p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={status.isDisabledForToday}
                        onClick={() => handleTriggerScheduleNow(s)}
                        title={
                          status.isDisabledForToday
                            ? 'Desabilitado hoje (horário já encerrado ou fora do dia marcado)'
                            : 'Anunciar este aviso agora'
                        }
                        className={`p-1.5 rounded-lg border transition-colors ${
                          status.isDisabledForToday
                            ? 'bg-stone-100 text-stone-400 border-stone-200 cursor-not-allowed'
                            : 'bg-amber-50 hover:bg-amber-100 text-amber-700 border-amber-200 cursor-pointer'
                        }`}
                      >
                        <Megaphone className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleToggleScheduleActive(s)}
                        title={s.active !== false ? 'Pausar todos os dias' : 'Reativar programação'}
                        className={`p-1.5 rounded-lg border cursor-pointer transition-colors ${
                          s.active !== false
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                            : 'bg-stone-200 text-stone-600 border-stone-300 hover:bg-stone-300'
                        }`}
                      >
                        {s.active !== false ? <PauseCircle className="w-3.5 h-3.5" /> : <PlayCircle className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleEditSchedule(s)}
                        title="Editar mensagem, horário ou dias"
                        className="p-1.5 rounded-lg bg-white hover:bg-stone-100 text-stone-700 border border-stone-200 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRequestDeleteSchedule(s)}
                        title="Excluir agendamento"
                        className="p-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Controle rápido de dias da semana direto no card */}
                  <div className="pt-2 border-t border-stone-200/70 flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[10px] font-bold uppercase tracking-wide text-stone-500">
                      Dias ativos:
                    </span>
                    <div className="flex items-center gap-1 flex-wrap">
                      {WEEK_DAYS.map((d) => {
                        const isDayOn = days.includes(d.value);
                        const isToday = d.value === spClock.dayOfWeek;
                        return (
                          <button
                            key={d.value}
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleToggleDayOnCard(s, d.value)}
                            title={`${isDayOn ? 'Desmarcar' : 'Marcar'} ${d.full}`}
                            className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold border transition-colors cursor-pointer ${
                              isDayOn
                                ? status.isDisabledForToday
                                  ? 'bg-stone-500 text-white border-stone-500'
                                  : 'bg-amber-500 text-white border-amber-600'
                                : 'bg-white text-stone-400 border-stone-200 hover:bg-stone-100'
                            } ${isToday ? 'ring-1 ring-amber-500 ring-offset-1' : ''}`}
                          >
                            {d.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-center py-6 bg-white/60 border border-amber-200/80 rounded-xl text-xs text-stone-500 font-medium">
            {schedules.length === 0
              ? 'Nenhum horário programado. Clique em "Novo Agendamento" ou nos botões padrão acima.'
              : 'Nenhum agendamento encontrado neste filtro.'}
          </div>
        )}
      </div>

      {/* Modal de Cadastro / Edição de Botão Rápido */}
      {showPresetModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-amber-200 shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 bg-gradient-to-r from-amber-50 to-orange-50 border-b border-amber-200">
              <div className="flex items-center gap-2">
                <span className="text-lg">{presetIconInput || '📢'}</span>
                <h4 className="text-sm font-black text-amber-950">
                  {editingPresetId ? 'Editar Botão de Anúncio Rápido' : 'Cadastrar Novo Botão de Anúncio Rápido'}
                </h4>
              </div>
              <button
                type="button"
                onClick={closePresetModal}
                className="p-1.5 rounded-lg text-stone-500 hover:text-stone-800 hover:bg-white/80 cursor-pointer"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleRequestSavePreset} className="p-5 space-y-4">
              {/* Seletor de Ícone */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-stone-700">Ícone do Botão</label>
                <div className="flex flex-wrap items-center gap-1.5">
                  {PRESET_EMOJI_OPTIONS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => setPresetIconInput(em)}
                      className={`w-9 h-9 rounded-xl text-base flex items-center justify-center border transition-all cursor-pointer ${
                        presetIconInput === em
                          ? 'bg-amber-100 border-amber-500 ring-2 ring-amber-300 scale-105'
                          : 'bg-stone-50 border-stone-200 hover:bg-amber-50'
                      }`}
                    >
                      {em}
                    </button>
                  ))}
                  <input
                    type="text"
                    value={presetIconInput}
                    onChange={(e) => setPresetIconInput(e.target.value)}
                    maxLength={8}
                    placeholder="Emoji"
                    className="w-16 h-9 px-2 text-center rounded-xl border border-stone-300 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-amber-400"
                  />
                </div>
              </div>

              {/* Puxar produto do cardápio (atalho opcional) */}
              {products.length > 0 && (
                <div className="flex items-center justify-between gap-2 bg-amber-50/70 border border-amber-200/80 rounded-xl px-3 py-2">
                  <span className="text-[11px] font-bold text-amber-900">Preencher rápido com produto:</span>
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      const prod = products.find((item) => item.id === e.target.value);
                      if (prod) {
                        setPresetShortInput(`${prod.name} Quentinho`);
                        setPresetLabelInput(`${prod.name} quentinho saindo agora!`);
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-xs font-bold text-stone-800 outline-none cursor-pointer max-w-[230px]"
                  >
                    <option value="" disabled>Escolher produto...</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Nome do Botão */}
              <div className="space-y-1">
                <label className="block text-xs font-bold text-stone-700">
                  Nome exibido no botão <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  maxLength={80}
                  value={presetShortInput}
                  onChange={(e) => setPresetShortInput(e.target.value)}
                  placeholder="Ex: Pão de Queijo Quentinho"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-stone-300 text-sm font-semibold text-stone-900 focus:outline-none focus:ring-2 focus:ring-amber-400"
                />
              </div>

              {/* Mensagem Exata Falada pela Voz Feminina */}
              <div className="space-y-1">
                <label className="block text-xs font-bold text-stone-700">
                  Mensagem exata que a voz feminina vai falar na TV <span className="text-red-500">*</span>
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    required
                    maxLength={300}
                    value={presetLabelInput}
                    onChange={(e) => setPresetLabelInput(e.target.value)}
                    placeholder="Ex: Pão de Queijo quentinho assado na hora!"
                    className="flex-1 px-3.5 py-2.5 rounded-xl border border-stone-300 text-sm font-medium text-stone-900 focus:outline-none focus:ring-2 focus:ring-amber-400"
                  />
                  <button
                    type="button"
                    onClick={() => handleTestVoice(presetLabelInput, 1)}
                    disabled={!presetLabelInput.trim()}
                    className="px-3 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-800 text-xs font-bold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>Ouvir</span>
                  </button>
                </div>
                <p className="text-[11px] text-stone-500">
                  A voz falará exatamente este texto, sem acrescentar palavras extras no final.
                </p>
              </div>

              {presetFormError && (
                <div className="flex items-center gap-2 text-xs font-bold text-red-700 bg-red-50 border border-red-200 px-3 py-2 rounded-xl">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{presetFormError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-stone-100">
                <button
                  type="button"
                  onClick={closePresetModal}
                  className="px-4 py-2 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 text-xs font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingPreset}
                  className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black cursor-pointer disabled:opacity-60"
                >
                  {editingPresetId ? 'Salvar Alterações' : 'Cadastrar Botão'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal de Confirmação In-App (Cadastrar / Editar / Excluir / Restaurar) */}
      {confirmDialog && (
        <div className="fixed inset-0 z-[60] bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-stone-200 shadow-2xl w-full max-w-md overflow-hidden">
            <div
              className={`px-5 py-4 flex items-center gap-3 border-b ${
                confirmDialog.tone === 'danger'
                  ? 'bg-red-50 border-red-200'
                  : 'bg-amber-50 border-amber-200'
              }`}
            >
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                  confirmDialog.tone === 'danger'
                    ? 'bg-red-100 text-red-600'
                    : 'bg-amber-100 text-amber-700'
                }`}
              >
                {confirmDialog.tone === 'danger' ? (
                  <AlertTriangle className="w-5 h-5" />
                ) : (
                  <CheckCircle2 className="w-5 h-5" />
                )}
              </div>
              <div className="min-w-0">
                <h4 className="text-sm font-black text-stone-900">{confirmDialog.title}</h4>
                <p className="text-xs text-stone-600 mt-0.5">{confirmDialog.description}</p>
              </div>
            </div>

            <div className="p-5 space-y-4">
              <div className="rounded-xl bg-stone-50 border border-stone-200 p-3.5 space-y-1">
                <div className="flex items-center gap-2 text-xs font-black text-stone-900">
                  {confirmDialog.previewIcon && <span className="text-base">{confirmDialog.previewIcon}</span>}
                  <span>{confirmDialog.previewTitle}</span>
                </div>
                {confirmDialog.previewMessage && (
                  <p className="text-xs text-stone-600 leading-relaxed break-words">
                    &ldquo;{confirmDialog.previewMessage}&rdquo;
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={confirmBusy}
                  onClick={() => setConfirmDialog(null)}
                  className="px-4 py-2 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={confirmBusy}
                  onClick={handleExecuteConfirmDialog}
                  className={`px-4 py-2 rounded-xl text-white text-xs font-black cursor-pointer disabled:opacity-60 ${
                    confirmDialog.tone === 'danger'
                      ? 'bg-red-600 hover:bg-red-700'
                      : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  {confirmBusy ? 'Processando...' : confirmDialog.confirmLabel}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const FreshBatchBanner: React.FC = () => {
  return null;
};

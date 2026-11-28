// Utilitário central de síntese de voz feminina natural em Português (pt-BR) e sinais sonoros

let cachedVoices: SpeechSynthesisVoice[] = [];
let voicesListenerAttached = false;
let sharedAudioCtx: AudioContext | null = null;
let audioUnlockAttached = false;
const activeUtterances = new Set<SpeechSynthesisUtterance>();
let tableOrderRepeatTimers: ReturnType<typeof setTimeout>[] = [];

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioContextClass) return null;
  try {
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioContextClass();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function unlockAudioAndVoice(): void {
  getSharedAudioContext();
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      refreshVoices();
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
    } catch {
      // ignore
    }
  }
}

function refreshVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  const list = window.speechSynthesis.getVoices() || [];
  if (list.length > 0) cachedVoices = list;
  return cachedVoices;
}

if (typeof window !== 'undefined' && 'speechSynthesis' in window && !voicesListenerAttached) {
  voicesListenerAttached = true;
  refreshVoices();
  try {
    window.speechSynthesis.addEventListener('voiceschanged', refreshVoices);
  } catch {
    window.speechSynthesis.onvoiceschanged = refreshVoices;
  }
}

if (typeof window !== 'undefined' && !audioUnlockAttached) {
  audioUnlockAttached = true;
  const handleFirstGesture = () => {
    unlockAudioAndVoice();
  };
  window.addEventListener('pointerdown', handleFirstGesture, { passive: true });
  window.addEventListener('keydown', handleFirstGesture, { passive: true });
}

export function stripEmojisForSpeech(text: string): string {
  return String(text || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getFemalePtBrVoice(): { voice: SpeechSynthesisVoice | null; isNativeFemale: boolean } {
  const voices = refreshVoices();
  if (voices.length === 0) {
    return { voice: null, isNativeFemale: false };
  }

  const ptVoices = voices.filter((v) => v.lang && v.lang.toLowerCase().includes('pt'));
  const brVoices = ptVoices.filter((v) => v.lang.toLowerCase().includes('pt-br') || v.lang.toLowerCase().includes('pt_br'));
  const pool = brVoices.length > 0 ? brVoices : ptVoices.length > 0 ? ptVoices : voices;

  const femaleRegex = /francisca|thalita|maria|heloisa|luciana|helena|vitoria|vitória|camila|leticia|letícia|raquel|elisa|carmen|joana|beatriz|fernanda|ana|julia|júlia|clara|natural|neural|online|female|woman|mulher|feminina/i;
  const maleRegex = /\b(daniel|antonio|antônio|fabio|fábio|humberto|nicolau|julio|júlio|duarte|tiago|cristiano|male|homem|masculin)\b/i;

  // 1. Prioriza vozes neurais, naturais ou online femininas (mais humanas e realistas)
  const neuralFemale = pool.find((v) => (/neural|natural|online|google/i.test(v.name)) && femaleRegex.test(v.name) && !maleRegex.test(v.name));
  if (neuralFemale) {
    return { voice: neuralFemale, isNativeFemale: true };
  }

  // 2. Busca voz feminina exata por nome
  const exactFemale = pool.find((v) => femaleRegex.test(v.name) && !maleRegex.test(v.name));
  if (exactFemale) {
    return { voice: exactFemale, isNativeFemale: true };
  }

  // 3. Google português do Brasil
  const googlePt = pool.find((v) => /google/i.test(v.name) && !maleRegex.test(v.name));
  if (googlePt) {
    return { voice: googlePt, isNativeFemale: true };
  }

  const nonMale = pool.find((v) => !maleRegex.test(v.name));
  if (nonMale) {
    return { voice: nonMale, isNativeFemale: false };
  }

  return { voice: pool[0] || null, isNativeFemale: false };
}

export interface FemaleSpeakOptions {
  repeat?: number;
  rate?: number;
  pitch?: number;
  volume?: number;
  cancelPrevious?: boolean;
  delayBetweenMs?: number;
}

export function speakFemalePtBr(text: string, options: FemaleSpeakOptions = {}): void {
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const cleanText = stripEmojisForSpeech(text);
    if (!cleanText) return;

    const repeat = Math.max(1, Math.min(3, Number(options.repeat) || 1));
    // Ritmo ligeiramente mais pausado (0.94) para soar conversacional e natural
    const rate = options.rate ?? 0.94;
    const volume = options.volume ?? 1;
    const cancelPrevious = options.cancelPrevious !== false;
    const delayBetweenMs = options.delayBetweenMs ?? 650;

    const speakOnce = () => {
      try {
        const { voice, isNativeFemale } = getFemalePtBrVoice();
        const utterance = new SpeechSynthesisUtterance(cleanText);
        utterance.lang = voice?.lang || 'pt-BR';
        if (voice) {
          utterance.voice = voice;
        }
        utterance.rate = rate;
        // Tom (pitch) natural e caloroso (1.05) para evitar timbre metálico ou robótico
        utterance.pitch = options.pitch ?? (isNativeFemale ? 1.05 : 1.12);
        utterance.volume = volume;

        // Mantém referência ativa para evitar garbage collection prematuro no Chromium
        activeUtterances.add(utterance);
        const cleanup = () => {
          activeUtterances.delete(utterance);
        };
        utterance.onend = cleanup;
        utterance.onerror = cleanup;

        if (window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
        }
        window.speechSynthesis.speak(utterance);
      } catch (err) {
        console.warn('[FemaleVoice] Erro na fala:', err);
      }
    };

    const needsCancel =
      cancelPrevious && (window.speechSynthesis.speaking || window.speechSynthesis.pending);

    if (needsCancel) {
      window.speechSynthesis.cancel();
    }

    const currentVoices = refreshVoices();
    const runQueue = () => {
      speakOnce();
      for (let i = 1; i < repeat; i++) {
        setTimeout(() => {
          speakOnce();
        }, i * (cleanText.length * 70 + delayBetweenMs));
      }
    };

    // Em Chromium/Chrome, dar um pequeno respiro após cancel() evita descarte silencioso da fala
    const startDelay = currentVoices.length === 0 ? 150 : needsCancel ? 70 : 0;
    if (startDelay > 0) {
      setTimeout(runQueue, startDelay);
    } else {
      runQueue();
    }
  } catch (err) {
    console.warn('[FemaleVoice] Erro ao sintetizar voz:', err);
  }
}

export function buildFornadaSpeechText(label?: string, customVoiceMessage?: string): string {
  const custom = stripEmojisForSpeech(customVoiceMessage || '');
  if (custom) return custom;
  return stripEmojisForSpeech(label || '');
}

export function playPleasantChime(kind: 'fornada' | 'table_order' | 'table_call' = 'fornada'): void {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const notes =
      kind === 'fornada'
        ? [
            { freq: 587.33, start: 0.0, dur: 0.24, vol: 0.36 }, // D5
            { freq: 739.99, start: 0.16, dur: 0.24, vol: 0.36 }, // F#5
            { freq: 880.0, start: 0.32, dur: 0.45, vol: 0.42 }, // A5
          ]
        : kind === 'table_order'
        ? [
            { freq: 523.25, start: 0.0, dur: 0.22, vol: 0.42 }, // C5
            { freq: 659.25, start: 0.16, dur: 0.22, vol: 0.42 }, // E5
            { freq: 783.99, start: 0.32, dur: 0.26, vol: 0.42 }, // G5
            { freq: 1046.5, start: 0.48, dur: 0.55, vol: 0.45 }, // C6
          ]
        : [
            { freq: 880.0, start: 0.0, dur: 0.2, vol: 0.25 },
            { freq: 1174.66, start: 0.14, dur: 0.35, vol: 0.28 },
          ];

    notes.forEach(({ freq, start, dur, vol }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + start);
      gain.gain.setValueAtTime(vol, now + start);
      gain.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + dur + 0.02);
    });
  } catch (err) {
    console.warn('[FemaleVoice] Erro ao tocar sinal sonoro:', err);
  }
}

export function clearPendingTableQrOrderAnnouncements(): void {
  tableOrderRepeatTimers.forEach((t) => clearTimeout(t));
  tableOrderRepeatTimers = [];
}

/**
 * Anuncia um novo pedido feito via QR Code da Mesa por 3 vezes consecutivas
 * (imediato, após 10s e após 20s) com sino + voz feminina em português.
 */
export function announceTableQrOrderThreeTimes(
  tableNumber: string | number,
  orderNumber: string | number,
  options?: { intervalMs?: number; repeatCount?: number }
): void {
  clearPendingTableQrOrderAnnouncements();

  const cleanTable = String(tableNumber || '').replace(/^mesa\s*/i, '').trim();
  const tableLabel = cleanTable ? `Mesa ${cleanTable}` : 'Mesa';
  const cleanOrder = String(orderNumber || '').replace('#', '').trim();
  const speechText = cleanOrder
    ? `Atenção: Novo pedido na ${tableLabel}, senha ${cleanOrder}!`
    : `Atenção: Novo pedido na ${tableLabel}!`;

  const intervalMs = options?.intervalMs ?? 10000;
  const repeatCount = Math.max(1, Math.min(5, options?.repeatCount ?? 3));

  const playRound = () => {
    playPleasantChime('table_order');
    const speakTimer = setTimeout(() => {
      speakFemalePtBr(speechText, { rate: 0.95, cancelPrevious: true });
    }, 850);
    tableOrderRepeatTimers.push(speakTimer);
  };

  // 1ª chamada imediata
  playRound();

  // 2ª e 3ª chamadas programadas
  for (let i = 1; i < repeatCount; i++) {
    const t = setTimeout(() => {
      playRound();
    }, i * intervalMs);
    tableOrderRepeatTimers.push(t);
  }
}

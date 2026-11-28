import React, { useEffect, useRef, useState, useCallback } from 'react';
import jsQR from 'jsqr';
import { Camera, QrCode, X, Eye, ArrowLeft, RefreshCw, CheckCircle2, AlertTriangle } from 'lucide-react';

export interface ScannedQrResult {
  rawValue: string;
  tableNumber: number | null;
}

interface InStoreQrScannerModalProps {
  isOpen: boolean;
  storeName?: string;
  onQrValidated: (result: ScannedQrResult) => void;
  onViewOnly: () => void;
  onClose: () => void;
}

/**
 * Valida se o conteúdo lido do QR Code pertence à padaria (QR de mesa ou QR presencial da loja).
 */
export function parseStoreQrCode(rawText: string): ScannedQrResult | null {
  const text = String(rawText || '').trim();
  if (!text) return null;

  // 1. Tenta interpretar como URL completa (ex: https://.../ ?mesa=5&mode=instore)
  try {
    const parsed = new URL(text);
    const mesaRaw =
      parsed.searchParams.get('mesa') ||
      parsed.searchParams.get('table') ||
      parsed.searchParams.get('mesa_num');

    if (mesaRaw) {
      const mesaNum = parseInt(mesaRaw, 10);
      if (!isNaN(mesaNum) && mesaNum > 0 && mesaNum <= 999) {
        return { rawValue: text, tableNumber: mesaNum };
      }
    }

    const qrParam = (
      parsed.searchParams.get('qr') ||
      parsed.searchParams.get('src') ||
      parsed.searchParams.get('origem') ||
      parsed.searchParams.get('source') ||
      ''
    ).toLowerCase();

    const modeParam = (
      parsed.searchParams.get('mode') ||
      parsed.searchParams.get('channel') ||
      parsed.searchParams.get('tipo') ||
      ''
    ).toLowerCase();

    if (
      qrParam === 'true' ||
      qrParam === 'qrcode' ||
      qrParam === 'qr' ||
      modeParam === 'instore' ||
      modeParam === 'loja' ||
      modeParam === 'presencial'
    ) {
      return { rawValue: text, tableNumber: null };
    }

    // URL do próprio domínio da padaria (QR Code geral da loja / balcão)
    if (
      typeof window !== 'undefined' &&
      parsed.hostname &&
      parsed.hostname.toLowerCase() === window.location.hostname.toLowerCase()
    ) {
      return { rawValue: text, tableNumber: null };
    }
  } catch {
    // Não é URL completa; tenta padrões de texto/query
  }

  // 2. Fallback para query string parcial ou formato "MESA:5" / "mesa=5"
  const queryMesaMatch = text.match(/(?:^|[?&])(?:mesa|table|mesa_num)=(\d{1,3})(?:&|$)/i);
  if (queryMesaMatch) {
    const mesaNum = parseInt(queryMesaMatch[1], 10);
    if (!isNaN(mesaNum) && mesaNum > 0) {
      return { rawValue: text, tableNumber: mesaNum };
    }
  }

  const plainMesaMatch = text.match(/^mesa\s*[:#-]?\s*(\d{1,3})$/i);
  if (plainMesaMatch) {
    const mesaNum = parseInt(plainMesaMatch[1], 10);
    if (!isNaN(mesaNum) && mesaNum > 0) {
      return { rawValue: text, tableNumber: mesaNum };
    }
  }

  if (/euadoroisso/i.test(text) && /(qr|loja|instore|balcao|mesa)/i.test(text)) {
    return { rawValue: text, tableNumber: null };
  }

  return null;
}

export const InStoreQrScannerModal: React.FC<InStoreQrScannerModalProps> = ({
  isOpen,
  storeName = 'Eu Adoro Isso',
  onQrValidated,
  onViewOnly,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastScanTimeRef = useRef<number>(0);
  const detectedRef = useRef<boolean>(false);

  const [cameraState, setCameraState] = useState<'starting' | 'active' | 'error' | 'success'>('starting');
  const [cameraError, setCameraError] = useState<string>('');
  const [invalidQrNotice, setInvalidQrNotice] = useState<string>('');
  const [successMessage, setSuccessMessage] = useState<string>('');

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {}
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.srcObject = null;
      } catch {}
    }
  }, []);

  const handleDecodedString = useCallback(
    (rawValue: string) => {
      if (detectedRef.current) return;
      const parsed = parseStoreQrCode(rawValue);
      if (!parsed) {
        setInvalidQrNotice('QR Code não reconhecido. Aponte para o QR Code da mesa ou do balcão da padaria.');
        return;
      }

      detectedRef.current = true;
      setInvalidQrNotice('');
      setCameraState('success');
      setSuccessMessage(
        parsed.tableNumber
          ? `Mesa ${parsed.tableNumber} identificada! Liberando pedidos...`
          : 'QR Code da loja confirmado! Liberando pedidos...'
      );
      stopCamera();

      window.setTimeout(() => {
        onQrValidated(parsed);
      }, 650);
    },
    [onQrValidated, stopCamera]
  );

  const startCamera = useCallback(async () => {
    stopCamera();
    detectedRef.current = false;
    setCameraState('starting');
    setCameraError('');
    setInvalidQrNotice('');
    setSuccessMessage('');

    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraState('error');
      setCameraError('Seu navegador não permite acesso à câmera neste dispositivo. Você pode entrar para apenas visualizar o cardápio.');
      return;
    }

    try {
      let stream: MediaStream;
      try {
        // Prioriza câmera traseira em celulares
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
      } catch {
        // Fallback para qualquer câmera disponível (ex: webcam de notebook)
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }

      streamRef.current = stream;

      const video = videoRef.current;
      if (!video) {
        stopCamera();
        return;
      }

      video.srcObject = stream;
      video.setAttribute('playsinline', 'true');
      video.muted = true;

      await video.play();
      setCameraState('active');

      // Usa BarcodeDetector nativo se disponível, com fallback universal via jsQR
      let nativeDetector: any = null;
      if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
        try {
          nativeDetector = new (window as any).BarcodeDetector({ formats: ['qr_code'] });
        } catch {
          nativeDetector = null;
        }
      }

      const scanFrame = async (timestamp: number) => {
        if (detectedRef.current || !videoRef.current || !streamRef.current) return;

        // Limita a ~8 leituras por segundo para economizar bateria e CPU
        if (timestamp - lastScanTimeRef.current >= 125) {
          lastScanTimeRef.current = timestamp;
          const vid = videoRef.current;
          if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
            let decoded: string | null = null;

            if (nativeDetector) {
              try {
                const barcodes = await nativeDetector.detect(vid);
                if (barcodes && barcodes.length > 0 && barcodes[0].rawValue) {
                  decoded = String(barcodes[0].rawValue);
                }
              } catch {
                nativeDetector = null;
              }
            }

            if (!decoded && canvasRef.current) {
              const canvas = canvasRef.current;
              const targetW = Math.min(vid.videoWidth, 640);
              const targetH = Math.round((vid.videoHeight / vid.videoWidth) * targetW);
              if (canvas.width !== targetW || canvas.height !== targetH) {
                canvas.width = targetW;
                canvas.height = targetH;
              }
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(vid, 0, 0, targetW, targetH);
                const imageData = ctx.getImageData(0, 0, targetW, targetH);
                const code = jsQR(imageData.data, imageData.width, imageData.height, {
                  inversionAttempts: 'dontInvert',
                });
                if (code?.data) {
                  decoded = code.data;
                }
              }
            }

            if (decoded) {
              handleDecodedString(decoded);
              return;
            }
          }
        }

        rafRef.current = requestAnimationFrame(scanFrame);
      };

      rafRef.current = requestAnimationFrame(scanFrame);
    } catch (err: any) {
      setCameraState('error');
      const errName = err?.name || '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setCameraError('Permissão da câmera negada. Autorize o uso da câmera para ler o QR Code da mesa ou entre apenas para visualizar o cardápio.');
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setCameraError('Nenhuma câmera foi encontrada neste dispositivo. Para fazer pedidos na loja, leia o QR Code pelo celular ou entre apenas para visualizar o cardápio.');
      } else {
        setCameraError('Não foi possível abrir a câmera agora. Tente novamente ou entre apenas para visualizar o cardápio.');
      }
    }
  }, [handleDecodedString, stopCamera]);

  useEffect(() => {
    if (isOpen) {
      startCamera();
    } else {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [isOpen, startCamera, stopCamera]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[130] bg-stone-950/90 backdrop-blur-md flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
      <div className="bg-white rounded-3xl max-w-md w-full overflow-hidden shadow-2xl border border-stone-200 my-auto animate-fadeIn">
        {/* Barra superior */}
        <div className="bg-stone-900 text-white px-5 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-orange-600 flex items-center justify-center shrink-0">
              <QrCode className="w-5 h-5 text-white" />
            </div>
            <div className="text-left">
              <h3 className="text-sm font-black uppercase tracking-tight leading-tight">
                Leitura de QR Code • Loja
              </h3>
              <p className="text-[11px] text-stone-300 font-medium">
                {storeName} • Consumo na Loja
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="p-2 rounded-full bg-stone-800 hover:bg-stone-700 text-stone-300 hover:text-white transition-colors cursor-pointer"
            title="Fechar leitor"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Área da Câmera */}
        <div className="p-5 space-y-4">
          <p className="text-xs sm:text-sm text-stone-600 font-medium text-center leading-relaxed">
            Aponte a câmera para o <strong>QR Code da mesa ou do balcão</strong> para liberar seus pedidos na loja.
          </p>

          <div className="relative w-full aspect-square max-h-[300px] bg-stone-950 rounded-2xl overflow-hidden border-2 border-stone-200 flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`w-full h-full object-cover ${cameraState === 'active' ? 'opacity-100' : 'opacity-0'}`}
            />
            <canvas ref={canvasRef} className="hidden" />

            {/* Mira visual quando câmera ativa */}
            {cameraState === 'active' && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-52 h-52 relative">
                  <div className="absolute top-0 left-0 w-9 h-9 border-t-4 border-l-4 border-orange-500 rounded-tl-xl" />
                  <div className="absolute top-0 right-0 w-9 h-9 border-t-4 border-r-4 border-orange-500 rounded-tr-xl" />
                  <div className="absolute bottom-0 left-0 w-9 h-9 border-b-4 border-l-4 border-orange-500 rounded-bl-xl" />
                  <div className="absolute bottom-0 right-0 w-9 h-9 border-b-4 border-r-4 border-orange-500 rounded-br-xl" />
                  <div className="absolute inset-x-3 top-1/2 h-0.5 bg-orange-500/80 shadow-[0_0_10px_#f97316] animate-pulse" />
                </div>
                <div className="absolute bottom-3 inset-x-3 flex justify-center">
                  <span className="px-3 py-1 rounded-full bg-black/70 text-white text-[11px] font-bold flex items-center gap-1.5">
                    <Camera className="w-3.5 h-3.5 text-orange-400" />
                    Procurando QR Code...
                  </span>
                </div>
              </div>
            )}

            {/* Estado: Carregando câmera */}
            {cameraState === 'starting' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-white p-6 text-center gap-3">
                <RefreshCw className="w-8 h-8 text-orange-400 animate-spin" />
                <p className="text-xs font-bold uppercase tracking-wider">Abrindo câmera...</p>
                <p className="text-[11px] text-stone-400">Permita o acesso à câmera se o navegador solicitar.</p>
              </div>
            )}

            {/* Estado: Sucesso */}
            {cameraState === 'success' && (
              <div className="absolute inset-0 bg-emerald-950/90 flex flex-col items-center justify-center text-white p-6 text-center gap-3">
                <div className="w-16 h-16 rounded-full bg-emerald-500/20 border-2 border-emerald-400 flex items-center justify-center">
                  <CheckCircle2 className="w-10 h-10 text-emerald-400" />
                </div>
                <p className="text-base font-black uppercase tracking-tight text-emerald-300">
                  QR Code Validado!
                </p>
                <p className="text-xs text-emerald-100 font-medium">{successMessage}</p>
              </div>
            )}

            {/* Estado: Erro na câmera */}
            {cameraState === 'error' && (
              <div className="absolute inset-0 bg-stone-900 flex flex-col items-center justify-center text-white p-6 text-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-amber-500/20 border border-amber-400/50 flex items-center justify-center">
                  <AlertTriangle className="w-6 h-6 text-amber-400" />
                </div>
                <p className="text-xs text-stone-200 font-medium leading-relaxed">{cameraError}</p>
                <button
                  type="button"
                  onClick={startCamera}
                  className="mt-1 px-4 py-2 bg-orange-600 hover:bg-orange-700 text-white rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Tentar Abrir Câmera Novamente</span>
                </button>
              </div>
            )}
          </div>

          {invalidQrNotice && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 text-xs font-bold flex items-start gap-2 text-left">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{invalidQrNotice}</span>
            </div>
          )}

          {/* Ações alternativas */}
          <div className="space-y-2.5 pt-1">
            <button
              type="button"
              onClick={() => {
                stopCamera();
                onViewOnly();
              }}
              className="w-full py-3.5 px-4 bg-stone-100 hover:bg-stone-200 text-stone-800 border border-stone-300 rounded-2xl font-black text-xs sm:text-sm uppercase tracking-wider flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Eye className="w-4 h-4 text-orange-600" />
              <span>Entrar no Cardápio Apenas para Visualizar</span>
            </button>

            <button
              type="button"
              onClick={() => {
                stopCamera();
                onClose();
              }}
              className="w-full py-2.5 text-stone-500 hover:text-stone-800 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Voltar para Escolha Inicial</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

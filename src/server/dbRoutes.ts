import { Express, Request, Response } from 'express';
import { db, pool, ensureTablesExist, isDatabaseConfigured, getDatabaseUrl, testDatabaseConnection, withDbRetry } from '../db/index.ts';
import { categories, products, orders, storeInfo, users, tvMedia, appInstalls, customers, restaurantTables, drivers, deliveryZones, totemBackups, customerAddresses, coupons, tableCalls, freshBatchSchedules, freshBatchPresets } from '../db/schema.ts';
import { eq, desc, asc, sql, notInArray } from 'drizzle-orm';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { registerAiRoutes } from './aiAssistant';
import { cleanProductDescription } from '../constants';
import { printOrderToNetworkPrinter } from './printerRoutes';
import { queueOrderForAgent } from './printerAgentRoutes';
import { createPixPayment, checkPixStatus, confirmPixPayment, processCardPayment } from './mercadoPagoService';

const dbWriteStats = {
  lastWriteAt: null as string | null,
  lastWriteError: null as string | null,
  failedWritesCount: 0,
  successfulWritesCount: 0,
};

const hydrationStatus = {
  started: false,
  completed: false,
  hydratedAt: null as string | null,
  error: null as string | null,
};

async function executePgWrite<T>(label: string, op: () => Promise<T>): Promise<T> {
  try {
    const res = await withDbRetry(op);
    dbWriteStats.lastWriteAt = new Date().toISOString();
    dbWriteStats.lastWriteError = null;
    dbWriteStats.successfulWritesCount++;
    return res;
  } catch (err: any) {
    const code = err?.code || err?.cause?.code;
    const msg = String(err?.message || err?.cause?.message || err);
    if (code === '42703' || code === '42P01' || /column .* does not exist/i.test(msg) || /relation .* does not exist/i.test(msg)) {
      console.warn(`[DB Write Auto-Heal] Esquema desatualizado em "${label}" (${msg}), executando ensureTablesExist()...`);
      try {
        await ensureTablesExist();
        const retryRes = await withDbRetry(op);
        dbWriteStats.lastWriteAt = new Date().toISOString();
        dbWriteStats.lastWriteError = null;
        dbWriteStats.successfulWritesCount++;
        return retryRes;
      } catch (retryErr: any) {
        const retryMsg = String(retryErr?.message || retryErr?.cause?.message || retryErr);
        dbWriteStats.failedWritesCount++;
        dbWriteStats.lastWriteError = `[${label}] ${retryMsg}`;
        console.error(`[DB Write Error] Falha após retry em "${label}":`, retryMsg);
        throw retryErr;
      }
    }
    dbWriteStats.failedWritesCount++;
    dbWriteStats.lastWriteError = `[${label}] ${msg}`;
    console.error(`[DB Write Error] Falha em "${label}":`, msg);
    throw err;
  }
}

// Initial default data for auto-seeding & in-memory fallback
const DEFAULT_CATEGORIES = [
  { id: 'cat-paes', name: 'Pães', order: 1, isVisible: true, availableForDelivery: true, availableInStore: true, availableForKiosk: true },
  { id: 'cat-salgados', name: 'Salgados', order: 2, isVisible: true, availableForDelivery: true, availableInStore: true, availableForKiosk: true },
  { id: 'cat-doces', name: 'Doces & Confeitaria', order: 3, isVisible: true, availableForDelivery: true, availableInStore: true, availableForKiosk: true },
  { id: 'cat-cafes', name: 'Cafés & Matinais', order: 4, isVisible: true, availableForDelivery: true, availableInStore: true, availableForKiosk: true },
  { id: 'cat-bebidas', name: 'Bebidas', order: 5, isVisible: true, availableForDelivery: true, availableInStore: true, availableForKiosk: true },
];

const DEFAULT_PRODUCTS = [
  { id: 'prod-1', externalId: '1001', categoryId: 'cat-paes', name: 'Pão Francês (kg)', description: 'Pão quentinho e crocante, assado na hora.', price: 16.90, imageUrl: 'https://images.unsplash.com/photo-1509440159596-0249088772ff?w=600', isActive: true, isAddon: false, isFlavor: false, addonIds: [], flavorIds: [], availableForDelivery: true, availableInStore: true, availableForKiosk: true },
  { id: 'prod-2', externalId: '1002', categoryId: 'cat-paes', name: 'Pão de Queijo Especial', description: 'Feito com queijo meia cura tradicional mineiro.', price: 4.50, imageUrl: 'https://images.unsplash.com/photo-1598142920555-333e680518fa?w=600', isActive: true, isAddon: false, isFlavor: false, addonIds: [], flavorIds: [], availableForDelivery: true, availableInStore: true, availableForKiosk: true },
  { id: 'prod-3', externalId: '2001', categoryId: 'cat-salgados', name: 'Croissant Misto', description: 'Massa folhada amanteigada com presunto e queijo.', price: 8.90, imageUrl: 'https://images.unsplash.com/photo-1555507036-ab1f4038808a?w=600', isActive: true, isAddon: false, isFlavor: false, addonIds: [], flavorIds: [], availableForDelivery: true, availableInStore: true, availableForKiosk: true },
  { id: 'prod-4', externalId: '2002', categoryId: 'cat-salgados', name: 'Coxinha de Frango com Catupiry', description: 'Massa leve e recheio cremoso.', price: 7.50, imageUrl: 'https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?w=600', isActive: true, isAddon: false, isFlavor: false, addonIds: [], flavorIds: [], availableForDelivery: true, availableInStore: true, availableForKiosk: true },
  { id: 'prod-5', externalId: '3001', categoryId: 'cat-doces', name: 'Sonho de Doce de Leite', description: 'Massa fofinha polvilhada com açúcar e recheio artesanal.', price: 6.50, imageUrl: 'https://images.unsplash.com/photo-1551024709-8f23befc6f87?w=600', isActive: true, isAddon: false, isFlavor: false, addonIds: [], flavorIds: [], availableForDelivery: true, availableInStore: true, availableForKiosk: true },
  { id: 'prod-6', externalId: '3002', categoryId: 'cat-doces', name: 'Caçarola Italiana (Fatia)', description: 'Bolo cremoso tradicional de padaria.', price: 6.00, imageUrl: 'https://images.unsplash.com/photo-1578985545062-69928b1d9587?w=600', isActive: true, isAddon: false, isFlavor: false, addonIds: [], flavorIds: [], availableForDelivery: true, availableInStore: true, availableForKiosk: true },
  { id: 'prod-7', externalId: '4001', categoryId: 'cat-cafes', name: 'Café Expresso Gourmet', description: 'Grãos 100% arábica moídos na hora.', price: 5.00, imageUrl: 'https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?w=600', isActive: true, isAddon: false, isFlavor: false, addonIds: [], flavorIds: [], availableForDelivery: true, availableInStore: true, availableForKiosk: true },
  { id: 'prod-8', externalId: '4002', categoryId: 'cat-bebidas', name: 'Suco Natural de Laranja 500ml', description: 'Feito na hora com laranjas selecionadas.', price: 9.00, imageUrl: 'https://images.unsplash.com/photo-1613478223719-2ab802602423?w=600', isActive: true, isAddon: false, isFlavor: false, addonIds: [], flavorIds: [], availableForDelivery: true, availableInStore: true, availableForKiosk: true },
];

const DEFAULT_STORE_INFO = {
  id: 'default',
  name: 'Eu Adoro Isso',
  themeColor: '#e6a800',
  addButtonColor: '#e6a800',
  iconColor: '#e6a800',
  headerPhrase: 'Cardápio Digital Completo',
  logoUrl: '/logo.svg',
  address: 'Rua Exemplo, 100 - Centro',
  hours: 'De segunda à sábado das 06:00h às 20:00h.\nDomingo das 07:00h às 13:00h.',
  instagram: '@euadoroisso',
  whatsapp: '',
  categoryTitleColor: '#e6a800',
  deliveryEnabled: true,
  deliveryMarkupPercent: 0,
  deliveryScheduleEnabled: false,
  deliveryScheduleSlots: '["08:00","08:30","09:00","09:30","10:00","10:30","11:00","11:30","12:00","12:30","13:00","13:30","14:00","14:30","15:00","15:30","16:00","16:30","17:00","17:30","18:00","18:30","19:00","19:30"]',
  inStoreEnabled: true,
  kioskEnabled: true,
  requireQrCodeForOrdering: false,
  isOpen: true,
  ntfyTopic: 'euadoroisso_pedidos',
  ntfyEnabled: false,
  tvTickerText: '🥖 Pães quentinhos saindo a toda hora! Experimente nossos cafés e salgados especiais. Peça pelo app ou no balcão!',
  tvMode: 'split_menu',
  tvSelectedCategories: '[]',
  tvSoundEnabled: true,
  tvShowClock: true,
  tvShowCaptions: false,
  isMaintenance: false,
  maintenanceMessage: 'Estamos atualizando nosso cardápio e sistemas para melhor atendê-lo. Voltaremos em breve!',
  weeklySchedule: JSON.stringify([
    { dayOfWeek: 0, dayName: 'Domingo', shortName: 'Dom', isOpen: true, openTime: '07:00', closeTime: '13:00' },
    { dayOfWeek: 1, dayName: 'Segunda-feira', shortName: 'Seg', isOpen: true, openTime: '06:00', closeTime: '20:00' },
    { dayOfWeek: 2, dayName: 'Terça-feira', shortName: 'Ter', isOpen: true, openTime: '06:00', closeTime: '20:00' },
    { dayOfWeek: 3, dayName: 'Quarta-feira', shortName: 'Qua', isOpen: true, openTime: '06:00', closeTime: '20:00' },
    { dayOfWeek: 4, dayName: 'Quinta-feira', shortName: 'Qui', isOpen: true, openTime: '06:00', closeTime: '20:00' },
    { dayOfWeek: 5, dayName: 'Sexta-feira', shortName: 'Sex', isOpen: true, openTime: '06:00', closeTime: '20:00' },
    { dayOfWeek: 6, dayName: 'Sábado', shortName: 'Sáb', isOpen: true, openTime: '06:00', closeTime: '20:00' },
  ]),
  autoOpenClose: false,
  forceOpen: false,
  closedMessage: 'Estamos fechados no momento. Confira nossos horários de atendimento!',
  aiAgentEnabled: true,
  aiAgentName: 'Atendente Virtual',
  aiAgentTone: 'amigavel',
  aiAgentCustomPrompt: 'Fornadas de pão francês quentinho saem pela manhã às 06:30 e à tarde às 16:30. Aceitamos encomendas com antecedência.',
  aiAgentWhatsAppPhone: '',
  aiAgentWhatsAppDefaultMessage: 'Olá! Gostaria de fazer um pedido pelo cardápio digital.',
  aiAgentTrainingExamples: '[]',
  aiAgentKnowledgeBase: '• Fornadas principais de pão francês: 06:30 e 16:30.\n• Encomendas de bolos, tortas e salgados devem ser feitas com 24h de antecedência pelo WhatsApp.\n• Todos os nossos pães são fresquinhos e artesanais.',
  aiAgentForbiddenPhrases: 'Não prometa entrega em tempo menor que 30 minutos; Não prometa fiado ou cheque; Não invente produtos que não estejam no cardápio.',
  aiAgentCreativity: 0.65,
  aiAgentAntiRepeat: true,
  inStoreGpsValidation: false,
  inStoreLatitude: -23.5505,
  inStoreLongitude: -46.6333,
  inStoreMaxRadiusMeters: 150,
  inStorePinValidation: false,
  inStorePinCode: '1234',
  preferredPrinterName: 'Impressora Térmica 80mm',
  printerCutMode: 'partial',
  printerCopies: 2,
  totemPrinterCutMode: 'partial',
  totemPrinterCopies: 2,
  totemPrinterBottomSpaceCm: 2.5,
  windowsPrinterCutMode: 'partial',
  windowsPrinterCopies: 2,
  windowsPrinterBottomSpaceCm: 8.0,
  configuredPrinters: JSON.stringify([]),
  caixaPrinterName: 'Impressora Térmica 80mm',
  autoPrintOrdersOnCaixa: false,
  printerConnectionType: 'network',
  networkPrinterIp: '',
  networkPrinterPort: 9100,
  mercadoPagoEnabled: false,
  onlinePaymentEnabled: false,
  onlinePaymentOperator: 'sicoob',
  onlinePaymentPublicKey: '',
  onlinePaymentSecretKey: '',
  mercadoPagoAccessToken: '',
  mercadoPagoPublicKey: '',
  mercadoPagoPixKey: '',
  deliveryEstimatedTimeMin: 35,
  deliveryEstimatedTimeMax: 50,
  showProductDescriptions: true,
  padraoTablesEnabled: false
};

export function sanitizeStoreInfoPrinters(info: any) {
  if (!info) return info;
  if (info.totemPrinterCopies === undefined || info.totemPrinterCopies === 1) {
    info.totemPrinterCopies = 2;
  }
  if (info.printerCopies === undefined) {
    info.printerCopies = 2;
  }
  if (info.windowsPrinterCopies === undefined) {
    info.windowsPrinterCopies = 2;
  }
  return info;
}

const STORAGE_DIR = path.join(process.cwd(), '.data', 'euadoroisso_persistent_store');
try {
  if (!fs.existsSync(STORAGE_DIR)) {
    fs.mkdirSync(STORAGE_DIR, { recursive: true });
  }
} catch (e) {}

const STORE_INFO_FILE = path.join(STORAGE_DIR, '.store_info_data.json');
const TV_MEDIA_FILE = path.join(STORAGE_DIR, '.tv_media_data.json');
const CATEGORIES_FILE = path.join(STORAGE_DIR, '.categories_data.json');
const PRODUCTS_FILE = path.join(STORAGE_DIR, '.products_data.json');
const USERS_FILE = path.join(STORAGE_DIR, '.users_data.json');
const ORDERS_FILE = path.join(STORAGE_DIR, '.orders_data.json');
const ORDERS_BACKUP_FILE = path.join(STORAGE_DIR, '.orders_backup_data.json');
const CUSTOMERS_FILE = path.join(STORAGE_DIR, '.customers_data.json');
const TABLES_FILE = path.join(STORAGE_DIR, '.tables_data.json');
const APP_INSTALLS_FILE = path.join(STORAGE_DIR, '.app_installs_data.json');
const TOTEM_BACKUPS_FILE = path.join(STORAGE_DIR, '.totem_backups_data.json');
const MASTER_STATE_FILE = path.join(STORAGE_DIR, '.app_persistent_state.json');
const DRIVERS_FILE = path.join(STORAGE_DIR, '.drivers_data.json');
const FRESH_BATCH_FILE = path.join(STORAGE_DIR, '.fresh_batch.json');
const FRESH_BATCH_SCHEDULES_FILE = path.join(STORAGE_DIR, '.fresh_batch_schedules.json');
const FRESH_BATCH_PRESETS_FILE = path.join(STORAGE_DIR, '.fresh_batch_presets.json');
const COUPONS_FILE = path.join(STORAGE_DIR, '.coupons_data.json');
const TABLE_CALLS_FILE = path.join(STORAGE_DIR, '.table_calls_data.json');

const DEFAULT_DRIVERS = [
  { id: 'driver-1', name: 'João Motoboy', phone: '11999991111', vehicle: 'Honda Fan 160 - Placa ABC-1234', pixKey: '11999991111', status: 'available', pinCode: '1234', createdAt: Date.now() },
  { id: 'driver-2', name: 'Carlos Entregas', phone: '11999992222', vehicle: 'Yamaha Fazer 150 - Placa XYZ-5678', pixKey: 'carlos@pix.com', status: 'available', pinCode: '5678', createdAt: Date.now() }
];

let memDrivers: any[] = [];
if (fs.existsSync(DRIVERS_FILE)) {
  try {
    memDrivers = JSON.parse(fs.readFileSync(DRIVERS_FILE, 'utf8'));
  } catch (e) {}
}
if (memDrivers.length === 0) {
  memDrivers = DEFAULT_DRIVERS;
}

function persistDriversToDisk(data: any[], skipMaster = false) {
  writeJsonFile(DRIVERS_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

const DELIVERY_ZONES_FILE = path.join(STORAGE_DIR, '.delivery_zones_data.json');
const DEFAULT_DELIVERY_ZONES = [
  { id: 'zone-1', neighborhood: 'Centro', cepStart: '01000000', cepEnd: '01099999', fee: 5.00, isActive: true, createdAt: Date.now() },
  { id: 'zone-2', neighborhood: 'Jardim Paulista', cepStart: '01400000', cepEnd: '01499999', fee: 7.00, isActive: true, createdAt: Date.now() },
  { id: 'zone-3', neighborhood: 'Vila Nova', cepStart: '04500000', cepEnd: '04599999', fee: 6.00, isActive: true, createdAt: Date.now() },
  { id: 'zone-4', neighborhood: 'Bela Vista', cepStart: '01300000', cepEnd: '01399999', fee: 6.50, isActive: true, createdAt: Date.now() },
  { id: 'zone-5', neighborhood: 'Pinheiros', cepStart: '05400000', cepEnd: '05499999', fee: 8.00, isActive: true, createdAt: Date.now() }
];

let memDeliveryZones: any[] = [];
if (fs.existsSync(DELIVERY_ZONES_FILE)) {
  try {
    memDeliveryZones = JSON.parse(fs.readFileSync(DELIVERY_ZONES_FILE, 'utf8'));
  } catch (e) {}
}
if (memDeliveryZones.length === 0) {
  memDeliveryZones = DEFAULT_DELIVERY_ZONES;
}

function persistDeliveryZonesToDisk(data: any[], skipMaster = false) {
  writeJsonFile(DELIVERY_ZONES_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

const DEFAULT_USERS = [
  { id: 1, uid: 'master-1', email: 'camillasites@gmail.com', name: 'Camilla (Master)', role: 'master', password: 'admin' },
  { id: 2, uid: 'admin-1', email: 'admin@euadoroisso.com.br', name: 'Admin', role: 'admin', password: 'admin' },
  { id: 3, uid: 'operador-1', email: 'operador@euadoroisso.com.br', name: 'Operador Padrão', role: 'padrao', password: '123' },
  { id: 4, uid: 'caixa-1', email: 'caixa@euadoroisso.com.br', name: 'Operadora do Caixa', role: 'padrao', password: '123' },
];

const DEFAULT_TABLES = [
  { id: 'table-1', number: 1, name: 'Mesa 01', section: 'Salão Principal', capacity: 4, status: 'available', isActive: true, createdAt: Date.now() },
  { id: 'table-2', number: 2, name: 'Mesa 02', section: 'Salão Principal', capacity: 4, status: 'available', isActive: true, createdAt: Date.now() },
  { id: 'table-3', number: 3, name: 'Mesa 03', section: 'Salão Principal', capacity: 4, status: 'available', isActive: true, createdAt: Date.now() },
  { id: 'table-4', number: 4, name: 'Mesa 04', section: 'Salão Principal', capacity: 2, status: 'available', isActive: true, createdAt: Date.now() },
  { id: 'table-5', number: 5, name: 'Mesa 05', section: 'Salão Principal', capacity: 6, status: 'available', isActive: true, createdAt: Date.now() },
  { id: 'table-6', number: 6, name: 'Mesa 06', section: 'Varanda Externa', capacity: 4, status: 'available', isActive: true, createdAt: Date.now() },
  { id: 'table-7', number: 7, name: 'Mesa 07', section: 'Varanda Externa', capacity: 4, status: 'available', isActive: true, createdAt: Date.now() },
  { id: 'table-8', number: 8, name: 'Mesa 08', section: 'Varanda Externa', capacity: 4, status: 'available', isActive: true, createdAt: Date.now() },
];

// In-memory runtime state (serves local preview & instant fallback)
let memCategories: any[] = [...DEFAULT_CATEGORIES];
let memProducts: any[] = [...DEFAULT_PRODUCTS];
let memOrders: any[] = [];
let memStoreInfo: any = { ...DEFAULT_STORE_INFO };
let memCustomers: any[] = [];
let memUsers: any[] = [...DEFAULT_USERS];
let memTvMedia: any[] = [];
let memAppInstalls: any[] = [];
let memTables: any[] = [...DEFAULT_TABLES];
let memTotemBackups: any[] = [];
let memCoupons: any[] = [];
let memTableCalls: any[] = [];
let memFreshBatch: {
  id: string;
  label: string;
  voiceMessage?: string;
  voiceEnabled?: boolean;
  voiceRepeatCount?: number;
  scheduledId?: string;
  active: boolean;
  startedAt: number;
  expiresAt: number;
} | null = null;
let memFreshBatchSchedules: any[] = [];
const DEFAULT_FRESH_BATCH_PRESETS = [
  { id: 'preset_pao_frances', tenantId: 'default', short: 'Pão Francês Quentinho', label: 'Pão Francês quentinho saindo agora!', icon: '🥖', sortOrder: 1, createdAt: 1700000001000 },
  { id: 'preset_pao_de_queijo', tenantId: 'default', short: 'Pão de Queijo Quentinho', label: 'Pão de Queijo quentinho assado na hora!', icon: '🧀', sortOrder: 2, createdAt: 1700000002000 },
  { id: 'preset_croissant', tenantId: 'default', short: 'Croissant Quentinho', label: 'Croissant folhado quentinho saindo agora!', icon: '🥐', sortOrder: 3, createdAt: 1700000003000 },
  { id: 'preset_bolo', tenantId: 'default', short: 'Bolo Saindo do Forno', label: 'Bolo caseiro fresquinho saindo do forno!', icon: '🍰', sortOrder: 4, createdAt: 1700000004000 },
];
let memFreshBatchPresets: any[] = [...DEFAULT_FRESH_BATCH_PRESETS];
let freshBatchPresetsInitialized = false;
let freshBatchSchedulerStarted = false;

// Helper functions for safe disk persistence
function loadJsonFile<T>(filePath: string, fallback: T): T {
  try {
    const baseName = path.basename(filePath).replace(/^\./, '');
    const altBaseName = baseName.includes('_data.json') 
      ? baseName.replace('_data.json', '.json') 
      : baseName.replace('.json', '_data.json');

    const candidatePaths = [
      filePath,
      path.join(process.cwd(), 'src', 'data', 'seed', baseName),
      path.join(process.cwd(), 'src', 'data', 'seed', altBaseName),
      path.join(process.cwd(), 'dist', 'seed', baseName),
      path.join(process.cwd(), 'dist', 'seed', altBaseName),
      path.join(process.cwd(), baseName),
      path.join(process.cwd(), altBaseName),
    ];

    let bestArrayResult: any[] | null = null;

    for (const cand of candidatePaths) {
      if (fs.existsSync(cand)) {
        try {
          const raw = fs.readFileSync(cand, 'utf8');
          const parsed = JSON.parse(raw);
          if (parsed !== undefined && parsed !== null) {
            if (Array.isArray(fallback)) {
              if (Array.isArray(parsed)) {
                if (!bestArrayResult || parsed.length > bestArrayResult.length) {
                  bestArrayResult = parsed;
                }
              }
            } else {
              return parsed;
            }
          }
        } catch (_) {}
      }
    }

    if (Array.isArray(fallback) && bestArrayResult && bestArrayResult.length > 0) {
      return bestArrayResult as unknown as T;
    }
  } catch (e) {
    console.warn(`Aviso: Não foi possível ler ${path.basename(filePath)}:`, e);
  }
  return fallback;
}

const pendingFileWrites = new Map<string, ReturnType<typeof setTimeout>>();

function writeJsonFile(filePath: string, data: any, immediate = false) {
  if (immediate) {
    try {
      fs.writeFileSync(filePath, JSON.stringify(data), 'utf8');
    } catch (e) {
      console.warn(`Aviso: Não foi possível gravar ${path.basename(filePath)}:`, e);
    }
    return;
  }
  const existing = pendingFileWrites.get(filePath);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    pendingFileWrites.delete(filePath);
    try {
      const serialized = JSON.stringify(data);
      fs.promises.writeFile(filePath, serialized, 'utf8').catch((e) => {
        console.warn(`Aviso: Não foi possível gravar ${path.basename(filePath)}:`, e);
      });
    } catch (e) {
      console.warn(`Aviso: Falha ao serializar ${path.basename(filePath)}:`, e);
    }
  }, 400);
  pendingFileWrites.set(filePath, timer);
}

let masterPersistTimer: ReturnType<typeof setTimeout> | null = null;

function persistAllStateToMasterFile() {
  if (masterPersistTimer) clearTimeout(masterPersistTimer);
  masterPersistTimer = setTimeout(() => {
    masterPersistTimer = null;
    try {
      const masterPayload = {
        storeInfo: memStoreInfo,
        tvMedia: sanitizeTvMediaForBackup(memTvMedia, false),
        categories: memCategories,
        products: memProducts,
        users: memUsers,
        tables: memTables,
        customers: memCustomers,
        orders: memOrders,
        totemBackups: memTotemBackups,
        drivers: memDrivers,
        deliveryZones: memDeliveryZones,
        coupons: memCoupons,
        tableCalls: memTableCalls,
        freshBatchSchedules: memFreshBatchSchedules,
        freshBatchPresets: memFreshBatchPresets,
        savedAt: new Date().toISOString()
      };
      const serialized = JSON.stringify(masterPayload);
      fs.promises.writeFile(MASTER_STATE_FILE, serialized, 'utf8').catch((e) => {
        console.warn('Aviso: Não foi possível gravar master state:', e);
      });
    } catch (e) {
      console.warn('Aviso: Falha ao serializar master state:', e);
    }
  }, 8000);
}

// 1. Carregar Estado Inicial de Todos os Arquivos Persistidos (variáveis locais para liberar RAM via GC após startup)
try {
  const seedProducts: any[] = loadJsonFile(path.join(process.cwd(), 'src', 'data', 'seed', 'products_data.json'), []);
  const seedCategories: any[] = loadJsonFile(path.join(process.cwd(), 'src', 'data', 'seed', 'categories_data.json'), []);
  const seedStoreInfo: any = loadJsonFile(path.join(process.cwd(), 'src', 'data', 'seed', 'store_info_data.json'), {});
  const seedTvMedia: any[] = loadJsonFile(path.join(process.cwd(), 'src', 'data', 'seed', 'tv_media_data.json'), []);
  const seedTotemBackups: any[] = loadJsonFile(path.join(process.cwd(), 'src', 'data', 'seed', 'totem_backups_data.json'), []);
  const seedCustomers: any[] = loadJsonFile(path.join(process.cwd(), 'src', 'data', 'seed', 'customers_data.json'), []);
  const seedOrders: any[] = loadJsonFile(path.join(process.cwd(), 'src', 'data', 'seed', 'orders_data.json'), []);
  const masterState = loadJsonFile<any>(MASTER_STATE_FILE, null);

  const diskCategories = loadJsonFile(CATEGORIES_FILE, []);
  const diskProducts = loadJsonFile(PRODUCTS_FILE, []);

  memCategories = (Array.isArray(diskCategories) && diskCategories.length > 0)
    ? diskCategories
    : (Array.isArray(masterState?.categories) && masterState.categories.length > 0)
      ? masterState.categories
      : (Array.isArray(seedCategories) && seedCategories.length > 0)
        ? seedCategories
        : DEFAULT_CATEGORIES;

  memProducts = (Array.isArray(diskProducts) && diskProducts.length > 0)
    ? diskProducts
    : (Array.isArray(masterState?.products) && masterState.products.length > 0)
      ? masterState.products
      : (Array.isArray(seedProducts) && seedProducts.length > 0)
        ? seedProducts
        : DEFAULT_PRODUCTS;
  memTvMedia = loadJsonFile(TV_MEDIA_FILE, masterState?.tvMedia || (Array.isArray(seedTvMedia) && seedTvMedia.length > 0 ? seedTvMedia : []));
  memStoreInfo = { ...DEFAULT_STORE_INFO, ...seedStoreInfo, ...(masterState?.storeInfo || {}), ...loadJsonFile(STORE_INFO_FILE, {}) };
  const initialDiskOrders = loadJsonFile(ORDERS_FILE, []);
  const initialBackupOrders = loadJsonFile(ORDERS_BACKUP_FILE, []);
  const initialMasterOrders = masterState?.orders || [];
  const initOrderMap = new Map<string, any>();
  [...initialMasterOrders, ...initialDiskOrders, ...initialBackupOrders, ...seedOrders].forEach((o: any) => {
    if (o && o.id) initOrderMap.set(String(o.id), { ...(initOrderMap.get(String(o.id)) || {}), ...o });
  });
  memOrders = Array.from(initOrderMap.values()).sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
  memCustomers = loadJsonFile(CUSTOMERS_FILE, masterState?.customers || (Array.isArray(seedCustomers) && seedCustomers.length > 0 ? seedCustomers : []))
    .filter((c: any) => c.source !== 'pedido_totem' && c.source !== 'totem' && (c.name || '').toLowerCase() !== 'cliente totem')
    .map((c: any) => ({
      ...c,
      status: (c.status === 'rejected') ? 'rejected' : 'approved'
    }));
  memUsers = loadJsonFile(USERS_FILE, masterState?.users || DEFAULT_USERS);
  memTables = loadJsonFile(TABLES_FILE, masterState?.tables || DEFAULT_TABLES);
  memAppInstalls = loadJsonFile(APP_INSTALLS_FILE, []);
  memTotemBackups = loadJsonFile(TOTEM_BACKUPS_FILE, masterState?.totemBackups || (Array.isArray(seedTotemBackups) ? seedTotemBackups : []))
    .map((b: any) => compactTotemBackupEntry(b))
    .slice(0, 10);
  memCoupons = loadJsonFile(COUPONS_FILE, masterState?.coupons || []);
  memTableCalls = loadJsonFile(TABLE_CALLS_FILE, masterState?.tableCalls || []);
  memFreshBatch = loadJsonFile(FRESH_BATCH_FILE, null);
  memFreshBatchSchedules = loadJsonFile(FRESH_BATCH_SCHEDULES_FILE, masterState?.freshBatchSchedules || []);
  if (fs.existsSync(FRESH_BATCH_PRESETS_FILE)) {
    try {
      const parsedPresets = JSON.parse(fs.readFileSync(FRESH_BATCH_PRESETS_FILE, 'utf8'));
      if (Array.isArray(parsedPresets)) {
        memFreshBatchPresets = parsedPresets;
        freshBatchPresetsInitialized = true;
      }
    } catch (_) {}
  } else if (Array.isArray(masterState?.freshBatchPresets)) {
    memFreshBatchPresets = masterState.freshBatchPresets;
    freshBatchPresetsInitialized = true;
  } else {
    memFreshBatchPresets = [...DEFAULT_FRESH_BATCH_PRESETS];
  }

  // Sanitiza itens dos pedidos carregados do disco para remover base64 duplicado
  memOrders = memOrders.map(o => ({ ...o, items: sanitizeOrderItems(o.items) }));

  // Se não houver backups salvos, cria o primeiro backup padrão automaticamente (compacto)
  if (memTotemBackups.length === 0 && memCategories.length > 0) {
    memTotemBackups = [compactTotemBackupEntry({
      id: `totem_bkp_baseline_${Date.now()}`,
      name: 'Backup Inicial Padrão Totem',
      createdAt: new Date().toISOString(),
      categories: memCategories,
      products: memProducts
    })];
    writeJsonFile(TOTEM_BACKUPS_FILE, memTotemBackups);
  }
} catch (e) {
  console.warn('Aviso: Falha na inicialização dos dados persistidos:', e);
}

// A hidratação autoritativa do PostgreSQL é executada sequencialmente pelo server.ts (hydrateFromPostgres)


let productsVersion = Date.now();
let categoriesVersion = Date.now();
let storeInfoVersion = Date.now();
let tvMediaVersion = Date.now();
let ordersVersion = Date.now();
let tablesVersion = Date.now();
let lastOrdersPgRefreshAt = 0;

function persistTotemBackupsToDisk(data: any[], skipMaster = false) {
  writeJsonFile(TOTEM_BACKUPS_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

function persistCategoriesToDisk(data: any[], skipMaster = false) {
  if (!Array.isArray(data) || data.length === 0) {
    console.warn('[DB Safety Guard] Bloqueada tentativa de sobrescrever categorias com array vazio!');
    return;
  }
  categoriesVersion = Date.now();
  writeJsonFile(CATEGORIES_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

function persistProductsToDisk(data: any[], skipMaster = false) {
  if (!Array.isArray(data) || data.length === 0) {
    console.warn('[DB Safety Guard] Bloqueada tentativa de sobrescrever produtos com array vazio!');
    return;
  }
  productsVersion = Date.now();
  writeJsonFile(PRODUCTS_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

function persistTvMediaToDisk(data: any[], skipMaster = false) {
  tvMediaVersion = Date.now();
  writeJsonFile(TV_MEDIA_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

function persistUsersToDisk(data: any[], skipMaster = false) {
  writeJsonFile(USERS_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

function persistOrdersToDisk(data: any[], skipMaster = false) {
  ordersVersion = Date.now();
  writeJsonFile(ORDERS_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

function persistStoreInfoToDisk(data: any, skipMaster = false) {
  storeInfoVersion = Date.now();
  writeJsonFile(STORE_INFO_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

function persistCustomersToDisk(data: any[], skipMaster = false) {
  writeJsonFile(CUSTOMERS_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

function persistTablesToDisk(data: any[], skipMaster = false) {
  tablesVersion = Date.now();
  writeJsonFile(TABLES_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

function persistAppInstallsToDisk(data: any[]) {
  writeJsonFile(APP_INSTALLS_FILE, data);
}

function persistCouponsToDisk(data: any[], skipMaster = false) {
  writeJsonFile(COUPONS_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

function persistTableCallsToDisk(data: any[], skipMaster = false) {
  writeJsonFile(TABLE_CALLS_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

function persistFreshBatchToDisk(data: any) {
  writeJsonFile(FRESH_BATCH_FILE, data);
}

function persistFreshBatchSchedulesToDisk(data: any[], skipMaster = false) {
  writeJsonFile(FRESH_BATCH_SCHEDULES_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

function persistFreshBatchPresetsToDisk(data: any[], skipMaster = false) {
  writeJsonFile(FRESH_BATCH_PRESETS_FILE, data);
  if (!skipMaster) persistAllStateToMasterFile();
}

function calculateNextOrderNumber(currentOrders: any[] = []): string {
  const usedNumbers = new Set<number>();
  let maxNum = 0;
  currentOrders.forEach(o => {
    if (!o || !o.id) return;
    const digits = String(o.id).replace(/\D/g, '');
    if (digits) {
      const num = parseInt(digits, 10);
      if (!isNaN(num) && num >= 1 && num <= 99999) {
        usedNumbers.add(num);
        if (num > maxNum) maxNum = num;
      }
    }
  });
  let candidate = maxNum + 1;
  if (candidate > 99999) {
    candidate = 1;
    while (usedNumbers.has(candidate)) {
      candidate++;
    }
  }
  return String(candidate).padStart(4, '0');
}

export function getMemStoreInfo() {
  return memStoreInfo || DEFAULT_STORE_INFO;
}

export function sanitizeOrderItems(items: any): any[] {
  let list: any[] = [];
  if (typeof items === 'string') {
    try {
      list = JSON.parse(items);
    } catch {
      list = [];
    }
  } else if (Array.isArray(items)) {
    list = items;
  } else if (items && typeof items === 'object') {
    list = [items];
  }

  return list.map((item: any) => {
    if (!item || typeof item !== 'object') return item;
    const clean: any = { ...item };
    if (typeof clean.imageUrl === 'string' && (clean.imageUrl.startsWith('data:') || clean.imageUrl.length > 512)) {
      delete clean.imageUrl;
    }
    if (typeof clean.image === 'string' && (clean.image.startsWith('data:') || clean.image.length > 512)) {
      delete clean.image;
    }
    if (typeof clean.description === 'string' && clean.description.length > 300) {
      clean.description = clean.description.slice(0, 300);
    }
    if (clean.product && typeof clean.product === 'object') {
      const p = clean.product;
      clean.product = {
        id: p.id,
        name: p.name,
        price: p.price,
        categoryId: p.categoryId,
        unit: p.unit,
        externalId: p.externalId,
      };
    }
    return clean;
  });
}

function compactTotemCategory(c: any) {
  return {
    id: String(c?.id || ''),
    name: String(c?.name || ''),
    externalId: c?.externalId ? String(c.externalId) : null,
    order: typeof c?.order === 'number' ? c.order : (parseInt(c?.order, 10) || 0),
    isVisible: c?.isVisible !== false,
    availableForDelivery: c?.availableForDelivery !== false,
    availableInStore: c?.availableInStore !== false,
    availableForKiosk: c?.availableForKiosk !== false,
  };
}

function compactTotemProduct(p: any) {
  return {
    id: String(p?.id || ''),
    name: String(p?.name || ''),
    externalId: p?.externalId ? String(p.externalId) : null,
    categoryId: p?.categoryId ? String(p.categoryId) : null,
    isActive: p?.isActive !== false,
    availableForDelivery: p?.availableForDelivery !== false,
    availableInStore: p?.availableInStore !== false,
    availableForKiosk: p?.availableForKiosk !== false,
  };
}

function compactTotemBackupEntry(b: any) {
  const cats = Array.isArray(b?.categories) ? b.categories.map(compactTotemCategory) : [];
  const prods = Array.isArray(b?.products) ? b.products.map(compactTotemProduct) : [];
  return {
    id: String(b?.id || `totem_bkp_${Date.now()}`),
    name: String(b?.name || 'Backup Totem'),
    createdAt: String(b?.createdAt || new Date().toISOString()),
    activeCategoriesCount: cats.filter((c: any) => c.availableForKiosk !== false).length,
    activeProductsCount: prods.filter((p: any) => p.isActive !== false && p.availableForKiosk !== false).length,
    categories: cats,
    products: prods,
  };
}

function sanitizeTvMediaForBackup(list: any[], includeInlineBlobs = false) {
  if (!Array.isArray(list)) return [];
  if (includeInlineBlobs) return list;
  return list.map(m => {
    if (!m || typeof m !== 'object') return m;
    const urlStr = String(m.url || '');
    if (urlStr.startsWith('data:') && urlStr.length > 65536) {
      return { ...m, url: '', omittedLargeBlob: true };
    }
    return m;
  });
}

function getSaoPauloDateKey(ts: number): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(0, 10);
  }
}

export function computeSalesSummary(orderList: any[]) {
  const safeOrders = Array.isArray(orderList) ? orderList : [];
  let validOrders = 0;
  let cancelledOrders = 0;
  let totalRevenue = 0;
  const byChannel = {
    kiosk: { count: 0, total: 0 },
    delivery: { count: 0, total: 0 },
    dineIn: { count: 0, total: 0 },
    online: { count: 0, total: 0 },
  };
  const byPaymentMethod: Record<string, { count: number; total: number }> = {};
  const dailyMap = new Map<string, {
    date: string;
    ordersCount: number;
    revenue: number;
    kioskOrders: number;
    kioskRevenue: number;
    deliveryOrders: number;
    deliveryRevenue: number;
    dineInOrders: number;
    dineInRevenue: number;
  }>();

  for (const o of safeOrders) {
    if (!o) continue;
    if (o.status === 'cancelled') {
      cancelledOrders++;
      continue;
    }
    const amt = Math.round((Number(o.total) || 0) * 100) / 100;
    validOrders++;
    totalRevenue += amt;

    const isKiosk = o.type === 'kiosk';
    const isDelivery = !isKiosk && (o.type === 'delivery' || o.deliveryType === 'delivery');
    const isDineIn = !isKiosk && !isDelivery && (Boolean(o.tableNumber) || o.type === 'dine_in' || o.deliveryType === 'dine_in');

    if (isKiosk) {
      byChannel.kiosk.count++;
      byChannel.kiosk.total = Math.round((byChannel.kiosk.total + amt) * 100) / 100;
    } else if (isDelivery) {
      byChannel.delivery.count++;
      byChannel.delivery.total = Math.round((byChannel.delivery.total + amt) * 100) / 100;
    } else if (isDineIn) {
      byChannel.dineIn.count++;
      byChannel.dineIn.total = Math.round((byChannel.dineIn.total + amt) * 100) / 100;
    } else {
      byChannel.online.count++;
      byChannel.online.total = Math.round((byChannel.online.total + amt) * 100) / 100;
    }

    const pm = String(o.paymentMethod || 'Não informado').trim() || 'Não informado';
    if (!byPaymentMethod[pm]) byPaymentMethod[pm] = { count: 0, total: 0 };
    byPaymentMethod[pm].count++;
    byPaymentMethod[pm].total = Math.round((byPaymentMethod[pm].total + amt) * 100) / 100;

    const ts = toEpochMs(o.createdAt, Date.now());
    const dateKey = getSaoPauloDateKey(ts);
    const dayEntry = dailyMap.get(dateKey) || {
      date: dateKey,
      ordersCount: 0,
      revenue: 0,
      kioskOrders: 0,
      kioskRevenue: 0,
      deliveryOrders: 0,
      deliveryRevenue: 0,
      dineInOrders: 0,
      dineInRevenue: 0,
    };
    dayEntry.ordersCount++;
    dayEntry.revenue = Math.round((dayEntry.revenue + amt) * 100) / 100;
    if (isKiosk) {
      dayEntry.kioskOrders++;
      dayEntry.kioskRevenue = Math.round((dayEntry.kioskRevenue + amt) * 100) / 100;
    } else if (isDelivery) {
      dayEntry.deliveryOrders++;
      dayEntry.deliveryRevenue = Math.round((dayEntry.deliveryRevenue + amt) * 100) / 100;
    } else if (isDineIn) {
      dayEntry.dineInOrders++;
      dayEntry.dineInRevenue = Math.round((dayEntry.dineInRevenue + amt) * 100) / 100;
    }
    dailyMap.set(dateKey, dayEntry);
  }

  totalRevenue = Math.round(totalRevenue * 100) / 100;
  const daily = Array.from(dailyMap.values()).sort((a, b) => b.date.localeCompare(a.date));
  const todayKey = getSaoPauloDateKey(Date.now());
  const today = dailyMap.get(todayKey) || {
    date: todayKey,
    ordersCount: 0,
    revenue: 0,
    kioskOrders: 0,
    kioskRevenue: 0,
    deliveryOrders: 0,
    deliveryRevenue: 0,
    dineInOrders: 0,
    dineInRevenue: 0,
  };

  return {
    timezone: 'America/Sao_Paulo',
    today,
    daily,
    accumulated: {
      totalOrders: safeOrders.length,
      validOrders,
      cancelledOrders,
      totalRevenue,
      averageTicket: validOrders > 0 ? Math.round((totalRevenue / validOrders) * 100) / 100 : 0,
      byChannel,
      byPaymentMethod,
    },
  };
}

function buildLeanBackupPayload(options: { includeMedia?: boolean; reason?: string; isAutomatedHourly?: boolean } = {}) {
  const sanitizedOrders = memOrders.map(o => ({ ...o, items: sanitizeOrderItems(o.items) }));
  const compactTotem = memTotemBackups.map(b => compactTotemBackupEntry(b)).slice(0, 10);
  const payload: any = {
    version: '3.0.0',
    exportedAt: new Date().toISOString(),
    storeInfo: memStoreInfo,
    categories: memCategories,
    products: memProducts,
    customers: memCustomers,
    orders: sanitizedOrders,
    salesSummary: computeSalesSummary(sanitizedOrders),
    totemBackups: compactTotem,
    tables: memTables,
    coupons: memCoupons,
    freshBatchSchedules: memFreshBatchSchedules,
    freshBatchPresets: memFreshBatchPresets,
    drivers: memDrivers,
    deliveryZones: memDeliveryZones,
    users: memUsers,
    tvMedia: sanitizeTvMediaForBackup(memTvMedia, Boolean(options.includeMedia)),
  };
  if (options.reason) payload.reason = options.reason;
  if (options.isAutomatedHourly) payload.isAutomatedHourly = true;
  return payload;
}

export async function compactDatabaseBloat() {
  const beforeBytes = Buffer.byteLength(JSON.stringify({
    storeInfo: memStoreInfo,
    categories: memCategories,
    products: memProducts,
    customers: memCustomers,
    orders: memOrders,
    totemBackups: memTotemBackups,
    tables: memTables,
    coupons: memCoupons,
    drivers: memDrivers,
    deliveryZones: memDeliveryZones,
    tvMedia: memTvMedia,
  }), 'utf8');

  let compactedOrders = 0;
  memOrders = memOrders.map(o => {
    const cleanItems = sanitizeOrderItems(o.items);
    if (JSON.stringify(cleanItems) !== JSON.stringify(o.items)) {
      compactedOrders++;
    }
    return { ...o, items: cleanItems };
  });
  if (compactedOrders > 0) {
    persistOrdersToDisk(memOrders, true);
  }

  const prevTotemCount = memTotemBackups.length;
  memTotemBackups = memTotemBackups.map(b => compactTotemBackupEntry(b)).slice(0, 10);
  const trimmedTotemBackups = Math.max(0, prevTotemCount - memTotemBackups.length);
  persistTotemBackupsToDisk(memTotemBackups, true);

  let updatedPgOrders = 0;
  let compactedPgTotem = 0;
  let deletedPgTotem = 0;

  if (isDatabaseConfigured()) {
    try {
      const bloatedOrders = await withDbRetry(() =>
        db.select().from(orders).where(sql`items::text LIKE '%data:image%'`)
      );
      for (const ord of bloatedOrders) {
        const cleanItems = sanitizeOrderItems(ord.items);
        await withDbRetry(() =>
          db.update(orders).set({ items: cleanItems }).where(eq(orders.id, ord.id))
        );
        updatedPgOrders++;
      }
    } catch (e: any) {
      console.warn('[DB Compact] Aviso ao compactar orders no PostgreSQL:', e?.message || e);
    }

    try {
      const pgTotems = await withDbRetry(() => db.select().from(totemBackups).orderBy(desc(totemBackups.createdAt)));
      const keepIds = new Set(memTotemBackups.map(b => b.id));
      for (const tb of memTotemBackups) {
        const tbRow = {
          id: String(tb.id),
          tenantId: 'default',
          name: String(tb.name || 'Backup Totem'),
          createdAt: String(tb.createdAt || new Date().toISOString()),
          activeCategoriesCount: Number(tb.activeCategoriesCount || 0),
          activeProductsCount: Number(tb.activeProductsCount || 0),
          categories: Array.isArray(tb.categories) ? tb.categories : [],
          products: Array.isArray(tb.products) ? tb.products : [],
        };
        await withDbRetry(() =>
          db.insert(totemBackups).values(tbRow).onConflictDoUpdate({
            target: totemBackups.id,
            set: tbRow,
          })
        );
        compactedPgTotem++;
      }
      if (pgTotems.length > keepIds.size && keepIds.size > 0) {
        const toDelete = pgTotems.filter(t => !keepIds.has(t.id));
        for (const t of toDelete) {
          await withDbRetry(() => db.delete(totemBackups).where(eq(totemBackups.id, t.id)));
          deletedPgTotem++;
        }
      }
    } catch (e: any) {
      console.warn('[DB Compact] Aviso ao compactar totem_backups no PostgreSQL:', e?.message || e);
    }
  }

  persistAllStateToMasterFile();

  const afterBytes = Buffer.byteLength(JSON.stringify(buildLeanBackupPayload()), 'utf8');
  const savedBytes = Math.max(0, beforeBytes - afterBytes);
  return {
    beforeBytes,
    afterBytes,
    savedBytes,
    beforeMb: Number((beforeBytes / (1024 * 1024)).toFixed(2)),
    afterMb: Number((afterBytes / (1024 * 1024)).toFixed(2)),
    savedMb: Number((savedBytes / (1024 * 1024)).toFixed(2)),
    compactedOrders,
    updatedPgOrders,
    cleanedOrders: Math.max(compactedOrders, updatedPgOrders),
    trimmedTotemBackups,
    compactedPgTotem,
    deletedPgTotem,
  };
}

export function formatProductForDb(p: any) {
  const rawDesc = p.description || '';
  let availDelivery = p.availableForDelivery !== undefined ? p.availableForDelivery !== false : (p.available_for_delivery !== undefined ? p.available_for_delivery !== false : true);
  let availInStore = p.availableInStore !== undefined ? p.availableInStore !== false : (p.available_in_store !== undefined ? p.available_in_store !== false : true);
  let availKiosk = p.availableForKiosk !== undefined ? p.availableForKiosk !== false : (p.available_for_kiosk !== undefined ? p.available_for_kiosk !== false : true);

  if (p.availableForDelivery === undefined && p.available_for_delivery === undefined && typeof rawDesc === 'string' && rawDesc.includes('[channels:')) {
    const match = rawDesc.match(/\[channels:(.*?)\]/);
    if (match) {
      const channels = match[1].split(',').map((s: string) => s.trim());
      availDelivery = channels.includes('delivery');
      availInStore = channels.includes('in_store');
      availKiosk = channels.includes('kiosk');
    }
  }

  return {
    id: String(p.id || `prod_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`),
    categoryId: p.categoryId ? String(p.categoryId) : (p.category_id ? String(p.category_id) : null),
    name: String(p.name || 'Produto sem nome').trim(),
    description: cleanProductDescription(rawDesc, false),
    price: typeof p.price === 'number' ? (isNaN(p.price) ? 0 : p.price) : (parseFloat(p.price) || 0),
    imageUrl: p.imageUrl ? String(p.imageUrl) : (p.image_url ? String(p.image_url) : ''),
    isActive: p.isActive !== false && p.is_active !== false,
    isAddon: Boolean(p.isAddon || p.is_addon),
    isFlavor: Boolean(p.isFlavor || p.is_flavor),
    addonIds: Array.isArray(p.addonIds) ? p.addonIds : (Array.isArray(p.addon_ids) ? p.addon_ids : []),
    maxAddons: typeof p.maxAddons === 'number' ? p.maxAddons : (parseInt(p.max_addons, 10) || 0),
    flavorIds: Array.isArray(p.flavorIds) ? p.flavorIds : (Array.isArray(p.flavor_ids) ? p.flavor_ids : []),
    externalId: p.externalId ? String(p.externalId) : (p.external_id ? String(p.external_id) : null),
    stock: p.stock !== undefined && p.stock !== null && p.stock !== '' ? (typeof p.stock === 'number' ? (isNaN(p.stock) ? null : p.stock) : (isNaN(parseFloat(String(p.stock))) ? null : parseFloat(String(p.stock)))) : null,
    availableForDelivery: availDelivery,
    availableInStore: availInStore,
    availableForKiosk: availKiosk,
  };
}

export function formatCategoryForDb(c: any) {
  return {
    id: String(c.id || `cat_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`),
    name: String(c.name || 'Categoria sem nome').trim(),
    order: typeof c.order === 'number' ? c.order : (parseInt(c.order, 10) || 0),
    externalId: c.externalId ? String(c.externalId) : (c.external_id ? String(c.external_id) : null),
    isVisible: c.isVisible !== false && c.is_visible !== false,
    availableForDelivery: c.availableForDelivery !== false && c.available_for_delivery !== false,
    availableInStore: c.availableInStore !== false && c.available_in_store !== false,
    availableForKiosk: c.availableForKiosk !== false && c.available_for_kiosk !== false,
  };
}

export async function saveProductsToPostgresBatch(productList: any[]): Promise<number> {
  if (!isDatabaseConfigured() || !Array.isArray(productList) || productList.length === 0) return 0;
  const dedupMap = new Map<string, any>();
  for (const p of productList) {
    const formatted = formatProductForDb(p);
    dedupMap.set(formatted.id, { ...formatted, tenantId: 'default' });
  }
  const sanitized = Array.from(dedupMap.values());
  const CHUNK_SIZE = 50;
  let savedCount = 0;

  for (let i = 0; i < sanitized.length; i += CHUNK_SIZE) {
    const chunk = sanitized.slice(i, i + CHUNK_SIZE);
    try {
      await withDbRetry(() =>
        db.insert(products)
          .values(chunk)
          .onConflictDoUpdate({
            target: products.id,
            set: {
              name: sql`excluded.name`,
              categoryId: sql`excluded.category_id`,
              description: sql`excluded.description`,
              price: sql`excluded.price`,
              imageUrl: sql`CASE WHEN excluded.image_url IS NOT NULL AND excluded.image_url <> '' THEN excluded.image_url ELSE products.image_url END`,
              isActive: sql`excluded.is_active`,
              isAddon: sql`excluded.is_addon`,
              isFlavor: sql`excluded.is_flavor`,
              addonIds: sql`excluded.addon_ids`,
              maxAddons: sql`excluded.max_addons`,
              flavorIds: sql`excluded.flavor_ids`,
              externalId: sql`excluded.external_id`,
              stock: sql`excluded.stock`,
              availableForDelivery: sql`excluded.available_for_delivery`,
              availableInStore: sql`excluded.available_in_store`,
              availableForKiosk: sql`excluded.available_for_kiosk`,
              tenantId: sql`excluded.tenant_id`,
            }
          })
      );
      savedCount += chunk.length;
    } catch (chunkErr) {
      console.warn(`[DB Batch Insert] Fallback item-a-item no bloco ${i}-${i + chunk.length}:`, chunkErr);
      for (const item of chunk) {
        try {
          const hasImage = item.imageUrl && item.imageUrl.trim() !== '';
          await db.insert(products).values(item).onConflictDoUpdate({
            target: products.id,
            set: {
              name: item.name,
              categoryId: item.categoryId,
              description: item.description,
              price: item.price,
              imageUrl: hasImage ? item.imageUrl : products.imageUrl,
              isActive: item.isActive,
              externalId: item.externalId,
              stock: item.stock,
              tenantId: 'default'
            }
          });
          savedCount++;
        } catch (itemErr) {
          console.warn(`[DB Product Item Error] Item ${item.id} pulado:`, itemErr);
        }
      }
    }
  }
  return savedCount;
}

function toEpochMs(val: any, fallback: number | null): any {
  if (val === null || val === undefined || val === '') return fallback;
  if (typeof val === 'number') return Number.isFinite(val) ? Math.trunc(val) : fallback;
  const str = String(val).trim();
  if (/^\d+$/.test(str)) {
    const num = Number(str);
    return Number.isFinite(num) ? Math.trunc(num) : fallback;
  }
  const parsedDate = Date.parse(str);
  return Number.isFinite(parsedDate) ? parsedDate : fallback;
}

export function formatCustomerForDb(c: any) {
  return {
    id: String(c.id || `cust_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`),
    tenantId: 'default',
    name: String(c.name || 'Cliente').trim(),
    phone: c.phone ? String(c.phone).trim() : '',
    email: c.email ? String(c.email).trim() : '',
    cpf: c.cpf ? String(c.cpf).trim() : '',
    password: c.password ? String(c.password).trim() : null,
    address: c.address ? String(c.address).trim() : '',
    street: c.street ? String(c.street).trim() : '',
    number: c.number ? String(c.number).trim() : '',
    complement: c.complement ? String(c.complement).trim() : '',
    neighborhood: c.neighborhood ? String(c.neighborhood).trim() : '',
    cep: c.cep ? String(c.cep).trim() : '',
    source: c.source ? String(c.source) : 'cadastro_cardapio',
    totalOrders: typeof c.totalOrders === 'number' ? c.totalOrders : (parseInt(c.totalOrders, 10) || 0),
    totalSpent: typeof c.totalSpent === 'number' ? c.totalSpent : (parseFloat(c.totalSpent) || 0),
    lastOrderAt: toEpochMs(c.lastOrderAt, null),
    createdAt: toEpochMs(c.createdAt, Date.now()),
    status: c.status === 'rejected' ? 'rejected' : 'approved',
    tags: typeof c.tags === 'string' ? c.tags : JSON.stringify(Array.isArray(c.tags) ? c.tags : []),
    notes: c.notes ? String(c.notes) : '',
  };
}

export async function saveCustomersToPostgresBatch(customerList: any[]): Promise<number> {
  if (!isDatabaseConfigured() || !Array.isArray(customerList) || customerList.length === 0) return 0;
  const dedupMap = new Map<string, any>();
  for (const c of customerList) {
    const formatted = formatCustomerForDb(c);
    dedupMap.set(formatted.id, formatted);
  }
  const sanitized = Array.from(dedupMap.values());
  const CHUNK_SIZE = 50;
  let saved = 0;

  for (let i = 0; i < sanitized.length; i += CHUNK_SIZE) {
    const chunk = sanitized.slice(i, i + CHUNK_SIZE);
    try {
      await withDbRetry(() =>
        db.insert(customers).values(chunk).onConflictDoUpdate({
          target: customers.id,
          set: {
            name: sql`excluded.name`,
            phone: sql`excluded.phone`,
            email: sql`excluded.email`,
            cpf: sql`excluded.cpf`,
            password: sql`excluded.password`,
            address: sql`excluded.address`,
            street: sql`excluded.street`,
            number: sql`excluded.number`,
            complement: sql`excluded.complement`,
            neighborhood: sql`excluded.neighborhood`,
            cep: sql`excluded.cep`,
            source: sql`excluded.source`,
            totalOrders: sql`excluded.total_orders`,
            totalSpent: sql`excluded.total_spent`,
            lastOrderAt: sql`excluded.last_order_at`,
            status: sql`excluded.status`,
            tags: sql`excluded.tags`,
            notes: sql`excluded.notes`,
            tenantId: sql`excluded.tenant_id`,
          }
        })
      );
      saved += chunk.length;
    } catch (chunkErr) {
      for (const cust of chunk) {
        try {
          await withDbRetry(() =>
            db.insert(customers).values(cust).onConflictDoUpdate({
              target: customers.id,
              set: {
                name: cust.name,
                phone: cust.phone,
                email: cust.email,
                cpf: cust.cpf,
                password: cust.password,
                address: cust.address,
                street: cust.street,
                number: cust.number,
                complement: cust.complement,
                neighborhood: cust.neighborhood,
                cep: cust.cep,
                source: cust.source,
                totalOrders: cust.totalOrders,
                totalSpent: cust.totalSpent,
                lastOrderAt: cust.lastOrderAt,
                status: cust.status,
                tags: cust.tags,
                notes: cust.notes,
                tenantId: 'default'
              }
            })
          );
          saved++;
        } catch (e: any) {
          console.warn(`[DB Customer Error] Falha no cliente ${cust.id}:`, e?.message || e);
        }
      }
    }
  }
  return saved;
}

export async function saveCategoriesToPostgresBatch(categoryList: any[]): Promise<number> {
  if (!isDatabaseConfigured() || !Array.isArray(categoryList) || categoryList.length === 0) return 0;
  const dedupMap = new Map<string, any>();
  for (const c of categoryList) {
    const formatted = formatCategoryForDb(c);
    dedupMap.set(formatted.id, { ...formatted, tenantId: 'default' });
  }
  const sanitized = Array.from(dedupMap.values());
  const CHUNK_SIZE = 50;
  let saved = 0;

  for (let i = 0; i < sanitized.length; i += CHUNK_SIZE) {
    const chunk = sanitized.slice(i, i + CHUNK_SIZE);
    try {
      await withDbRetry(() =>
        db.insert(categories).values(chunk).onConflictDoUpdate({
          target: categories.id,
          set: {
            name: sql`excluded.name`,
            order: sql`excluded."order"`,
            externalId: sql`excluded.external_id`,
            isVisible: sql`excluded.is_visible`,
            availableForDelivery: sql`excluded.available_for_delivery`,
            availableInStore: sql`excluded.available_in_store`,
            availableForKiosk: sql`excluded.available_for_kiosk`,
            tenantId: sql`excluded.tenant_id`,
          }
        })
      );
      saved += chunk.length;
    } catch (chunkErr) {
      for (const cat of chunk) {
        try {
          await withDbRetry(() =>
            db.insert(categories).values(cat).onConflictDoUpdate({
              target: categories.id,
              set: {
                name: cat.name,
                order: cat.order,
                externalId: cat.externalId,
                isVisible: cat.isVisible,
                availableForDelivery: cat.availableForDelivery,
                availableInStore: cat.availableInStore,
                availableForKiosk: cat.availableForKiosk,
                tenantId: 'default'
              }
            })
          );
          saved++;
        } catch (e) {
          console.warn(`[DB Cat Error] Falha na categoria ${cat.id}:`, e);
        }
      }
    }
  }
  return saved;
}

export function formatOrderForDb(o: any) {
  const itemsObj = sanitizeOrderItems(o.items);

  const rawTable = o.tableNumber !== undefined && o.tableNumber !== null ? String(o.tableNumber).trim() : null;
  const totalNum = typeof o.total === 'number' ? (isNaN(o.total) ? 0 : o.total) : (parseFloat(o.total) || 0);
  const feeNum = typeof o.deliveryFee === 'number' ? (isNaN(o.deliveryFee) ? 0 : o.deliveryFee) : (parseFloat(o.deliveryFee) || 0);
  const createdNum = toEpochMs(o.createdAt, Date.now());

  return {
    id: String(o.id || calculateNextOrderNumber(memOrders)),
    tenantId: 'default',
    items: itemsObj,
    total: totalNum,
    status: String(o.status || 'pending'),
    createdAt: createdNum,
    type: o.type ? String(o.type) : 'kiosk',
    paymentMethod: o.paymentMethod ? String(o.paymentMethod) : '',
    customerName: o.customerName ? String(o.customerName) : '',
    customerPhone: o.customerPhone ? String(o.customerPhone) : null,
    customerId: o.customerId ? String(o.customerId) : null,
    customerEmail: o.customerEmail ? String(o.customerEmail) : '',
    customerCpf: o.customerCpf ? String(o.customerCpf) : '',
    deliveryType: o.deliveryType ? String(o.deliveryType) : null,
    deliveryAddress: o.deliveryAddress ? String(o.deliveryAddress) : null,
    deliveryCep: o.deliveryCep ? String(o.deliveryCep) : '',
    deliveryNeighborhood: o.deliveryNeighborhood ? String(o.deliveryNeighborhood) : '',
    deliveryFee: feeNum,
    tableNumber: rawTable,
    tableId: o.tableId ? String(o.tableId) : null,
    driverId: o.driverId ? String(o.driverId) : null,
    driverName: o.driverName ? String(o.driverName) : null,
    deliveryStatus: o.deliveryStatus ? String(o.deliveryStatus) : 'pending',
    deliveryAcceptedAt: toEpochMs(o.deliveryAcceptedAt, null),
    deliveryCompletedAt: toEpochMs(o.deliveryCompletedAt, null),
    scheduledTime: o.scheduledTime ? String(o.scheduledTime) : null,
  };
}

export async function saveOrdersToPostgresBatch(orderList: any[]): Promise<number> {
  if (!isDatabaseConfigured() || !Array.isArray(orderList) || orderList.length === 0) return 0;
  const dedupMap = new Map<string, any>();
  for (const o of orderList) {
    const formatted = formatOrderForDb(o);
    dedupMap.set(formatted.id, formatted);
  }
  const sanitized = Array.from(dedupMap.values());
  const CHUNK_SIZE = 50;
  let saved = 0;

  for (let i = 0; i < sanitized.length; i += CHUNK_SIZE) {
    const chunk = sanitized.slice(i, i + CHUNK_SIZE);
    try {
      await withDbRetry(() =>
        db.insert(orders).values(chunk).onConflictDoUpdate({
          target: orders.id,
          set: {
            items: sql`excluded.items`,
            total: sql`excluded.total`,
            status: sql`excluded.status`,
            createdAt: sql`excluded.created_at`,
            type: sql`excluded.type`,
            paymentMethod: sql`excluded.payment_method`,
            customerName: sql`excluded.customer_name`,
            customerPhone: sql`excluded.customer_phone`,
            customerId: sql`excluded.customer_id`,
            customerEmail: sql`excluded.customer_email`,
            customerCpf: sql`excluded.customer_cpf`,
            deliveryType: sql`excluded.delivery_type`,
            deliveryAddress: sql`excluded.delivery_address`,
            deliveryCep: sql`excluded.delivery_cep`,
            deliveryNeighborhood: sql`excluded.delivery_neighborhood`,
            deliveryFee: sql`excluded.delivery_fee`,
            tableNumber: sql`excluded.table_number`,
            tableId: sql`excluded.table_id`,
            driverId: sql`excluded.driver_id`,
            driverName: sql`excluded.driver_name`,
            deliveryStatus: sql`excluded.delivery_status`,
            deliveryAcceptedAt: sql`excluded.delivery_accepted_at`,
            deliveryCompletedAt: sql`excluded.delivery_completed_at`,
            scheduledTime: sql`excluded.scheduled_time`,
            tenantId: sql`excluded.tenant_id`,
          }
        })
      );
      saved += chunk.length;
    } catch (chunkErr) {
      for (const ord of chunk) {
        try {
          await withDbRetry(() =>
            db.insert(orders).values(ord).onConflictDoUpdate({
              target: orders.id,
              set: ord
            })
          );
          saved++;
        } catch (e: any) {
          console.warn(`[DB Order Error] Falha ao persistir pedido #${ord.id}:`, e?.message || e);
        }
      }
    }
  }
  return saved;
}


/**
 * Hidrata o estado em memória diretamente do PostgreSQL ao inicializar o servidor.
 * Garante que em ambientes com disco efêmero (como Render e contêineres),
 * configurações cruciais (horários, status de loja, totem, delivery e agente IA)
 * NUNCA sejam perdidas ao subir novas versões.
 */
export async function hydrateFromPostgres(): Promise<void> {
  if (!isDatabaseConfigured()) {
    console.log('[DB Hydrate] Banco de dados não configurado, mantendo estado do disco/memória.');
    return;
  }

  hydrationStatus.started = true;
  hydrationStatus.error = null;

  try {
    console.log('[DB Hydrate] Hidratando estado da loja e cadastros diretamente do PostgreSQL...');
    
    // 1. Hidratar Store Info
    try {
      const storeList = await withDbRetry(() => db.select().from(storeInfo).where(eq(storeInfo.id, 'default')));
      if (storeList.length > 0) {
        const dbRow = storeList[0];
        const merged: any = { ...DEFAULT_STORE_INFO, ...memStoreInfo };
        for (const [key, val] of Object.entries(dbRow)) {
          if (val !== null && val !== undefined) {
            if (typeof val === 'string' && val.trim() === '' && merged[key] && merged[key] !== '') {
              // keep existing non-empty default
            } else if (val === '[]' && merged[key] && merged[key] !== '[]') {
              // keep existing non-empty default
            } else {
              merged[key] = val;
            }
          }
        }
        memStoreInfo = sanitizeStoreInfoPrinters(merged);
        persistStoreInfoToDisk(memStoreInfo);
        console.log(`[DB Hydrate] StoreInfo carregada com sucesso do PostgreSQL: "${memStoreInfo.name}" (Aberta: ${memStoreInfo.isOpen}, Agente IA: ${memStoreInfo.aiAgentEnabled})`);
      } else {
        const validKeys = new Set(Object.keys(storeInfo));
        const baseStore: any = { ...DEFAULT_STORE_INFO, ...memStoreInfo, id: 'default', tenantId: 'default' };
        const cleanStore: any = {};
        for (const k of Object.keys(baseStore)) {
          if (validKeys.has(k)) cleanStore[k] = baseStore[k];
        }
        await withDbRetry(() => db.insert(storeInfo).values(cleanStore).onConflictDoNothing());
        console.log('[DB Hydrate] Criada linha default em store_info no PostgreSQL.');
      }
    } catch (storeErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar store_info do PostgreSQL:', storeErr?.message || storeErr);
    }

    // 2. Hidratar Categorias
    try {
      const catList = await withDbRetry(() => db.select().from(categories));
      if (catList.length > 0) {
        memCategories = catList.sort((a, b) => (a.order || 0) - (b.order || 0));
        persistCategoriesToDisk(memCategories);
        console.log(`[DB Hydrate] ${memCategories.length} categorias carregadas do PostgreSQL.`);
      } else if (memCategories.length > 0) {
        await saveCategoriesToPostgresBatch(memCategories);
        console.log(`[DB Hydrate] Categorias iniciais sincronizadas para o PostgreSQL (${memCategories.length}).`);
      }
    } catch (catErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar categories do PostgreSQL:', catErr?.message || catErr);
    }

    // 3. Hidratar Produtos
    try {
      const prodList = await withDbRetry(() => db.select().from(products));
      if (prodList.length > 0) {
        memProducts = prodList;
        persistProductsToDisk(memProducts);
        console.log(`[DB Hydrate] ${memProducts.length} produtos carregados do PostgreSQL.`);
      } else if (memProducts.length > 0) {
        await saveProductsToPostgresBatch(memProducts);
        console.log(`[DB Hydrate] Produtos iniciais sincronizados para o PostgreSQL (${memProducts.length}).`);
      }
    } catch (prodErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar products do PostgreSQL:', prodErr?.message || prodErr);
    }

    // 3.0. Hidratar Totem Backups (compacto, limite máximo 10)
    try {
      const tbList = await withDbRetry(() => db.select().from(totemBackups).orderBy(desc(totemBackups.createdAt)).limit(10));
      if (tbList.length > 0) {
        memTotemBackups = tbList.map(b => compactTotemBackupEntry(b));
        persistTotemBackupsToDisk(memTotemBackups);
      }
    } catch (tbErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar totem_backups do PostgreSQL:', tbErr?.message || tbErr);
    }

    // 3.1. Hidratar Clientes (Fusão Aditiva Segura)
    try {
      const custList = await withDbRetry(() => db.select().from(customers));
      if (custList.length > 0) {
        const custMap = new Map<string, any>();
        memCustomers.forEach(c => {
          const key = (c.phone ? cleanPhoneDigits(c.phone) : '') || String(c.id);
          if (key) custMap.set(key, c);
        });
        custList.forEach(c => {
          const key = (c.phone ? cleanPhoneDigits(c.phone) : '') || String(c.id);
          if (key) {
            const existing = custMap.get(key) || {};
            custMap.set(key, { ...existing, ...c });
          }
        });
        memCustomers = Array.from(custMap.values());
        persistCustomersToDisk(memCustomers);
        console.log(`[DB Hydrate] ${memCustomers.length} clientes carregados/mesclados do PostgreSQL.`);
      } else if (memCustomers.length > 0) {
        await saveCustomersToPostgresBatch(memCustomers);
        console.log(`[DB Hydrate] ${memCustomers.length} clientes locais sincronizados para o PostgreSQL.`);
      }
    } catch (custErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar customers do PostgreSQL:', custErr?.message || custErr);
    }

    // 3.2. Hidratar Pedidos (Limite elevado para 20.000 agora que itens são leves)
    try {
      const ordList = await withDbRetry(() => db.select().from(orders).orderBy(desc(orders.createdAt)).limit(20000));
      if (ordList && ordList.length > 0) {
        const orderMap = new Map<string, any>();
        memOrders.forEach(o => { if (o && o.id) orderMap.set(String(o.id), { ...o, items: sanitizeOrderItems(o.items) }); });
        ordList.forEach(o => {
          if (o && o.id) {
            const sanitizedO = { ...o, items: sanitizeOrderItems(o.items) };
            orderMap.set(String(o.id), { ...(orderMap.get(String(o.id)) || {}), ...sanitizedO });
          }
        });
        memOrders = Array.from(orderMap.values()).sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
        persistOrdersToDisk(memOrders);
        console.log(`[DB Hydrate] ${memOrders.length} pedidos carregados/mesclados do PostgreSQL.`);
      } else if (memOrders.length > 0) {
        await saveOrdersToPostgresBatch(memOrders);
        console.log(`[DB Hydrate] ${memOrders.length} pedidos locais sincronizados para o PostgreSQL.`);
      }
    } catch (ordHydrateErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar orders do PostgreSQL:', ordHydrateErr?.message || ordHydrateErr);
    }

    // 4. Hidratar Mesas
    try {
      const tableList = await db.select().from(restaurantTables);
      if (tableList.length > 0) {
        memTables = tableList;
        persistTablesToDisk(memTables);
        console.log(`[DB Hydrate] ${memTables.length} mesas carregadas do PostgreSQL.`);
      }
    } catch (tblErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar restaurant_tables do PostgreSQL:', tblErr?.message || tblErr);
    }

    // 4.1. Hidratar Motoboys
    try {
      const drvList = await db.select().from(drivers);
      if (drvList.length > 0) {
        memDrivers = drvList;
        persistDriversToDisk(memDrivers);
        console.log(`[DB Hydrate] ${memDrivers.length} motoboys carregados do PostgreSQL.`);
      }
    } catch (drvErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar drivers do PostgreSQL:', drvErr?.message || drvErr);
    }

    // 4.2. Hidratar Zonas de Entrega
    try {
      const zoneList = await db.select().from(deliveryZones);
      if (zoneList.length > 0) {
        memDeliveryZones = zoneList;
        persistDeliveryZonesToDisk(memDeliveryZones);
        console.log(`[DB Hydrate] ${memDeliveryZones.length} zonas de entrega carregadas do PostgreSQL.`);
      }
    } catch (zoneErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar delivery_zones do PostgreSQL:', zoneErr?.message || zoneErr);
    }

    // 5. Hidratar TV Media
    try {
      const tvList = await db.select().from(tvMedia);
      if (tvList.length > 0) {
        memTvMedia = tvList.sort((a, b) => (a.order || 0) - (b.order || 0));
        persistTvMediaToDisk(memTvMedia);
        console.log(`[DB Hydrate] ${memTvMedia.length} mídias de TV carregadas do PostgreSQL.`);
      }
    } catch (tvErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar tv_media do PostgreSQL:', tvErr?.message || tvErr);
    }

    // 5.1. Hidratar Cupons de Desconto
    try {
      const couponList = await withDbRetry(() => db.select().from(coupons).orderBy(desc(coupons.createdAt)));
      if (couponList.length > 0) {
        memCoupons = couponList;
        persistCouponsToDisk(memCoupons);
        console.log(`[DB Hydrate] ${memCoupons.length} cupons carregados do PostgreSQL.`);
      } else if (memCoupons.length > 0) {
        for (const c of memCoupons) {
          await withDbRetry(() => db.insert(coupons).values({ ...c, tenantId: 'default' }).onConflictDoNothing());
        }
      }
    } catch (cpErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar coupons do PostgreSQL:', cpErr?.message || cpErr);
    }

    // 5.2. Hidratar Chamados de Mesa
    try {
      const callList = await withDbRetry(() => db.select().from(tableCalls).orderBy(desc(tableCalls.createdAt)).limit(200));
      if (callList.length > 0) {
        memTableCalls = callList;
        persistTableCallsToDisk(memTableCalls);
        console.log(`[DB Hydrate] ${memTableCalls.length} chamados de mesa carregados do PostgreSQL.`);
      }
    } catch (tcErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar table_calls do PostgreSQL:', tcErr?.message || tcErr);
    }

    // 5.3. Hidratar Horários Programados de Fornada Quentinha
    try {
      const schedList = await withDbRetry(() => db.select().from(freshBatchSchedules).orderBy(freshBatchSchedules.time));
      if (schedList.length > 0) {
        memFreshBatchSchedules = schedList;
        persistFreshBatchSchedulesToDisk(memFreshBatchSchedules);
        console.log(`[DB Hydrate] ${memFreshBatchSchedules.length} horários de fornada carregados do PostgreSQL.`);
      } else if (memFreshBatchSchedules.length > 0) {
        for (const s of memFreshBatchSchedules) {
          const payload = {
            id: String(s.id),
            tenantId: 'default',
            label: String(s.label || 'Pão Francês Quentinho saindo agora!'),
            voiceMessage: String(s.voiceMessage || ''),
            time: String(s.time || '06:30'),
            daysOfWeek: Array.isArray(s.daysOfWeek) ? s.daysOfWeek : [0, 1, 2, 3, 4, 5, 6],
            durationMinutes: Number(s.durationMinutes) || 10,
            voiceEnabled: s.voiceEnabled !== false,
            voiceRepeatCount: Number(s.voiceRepeatCount) || 1,
            active: s.active !== false,
            lastTriggeredDate: String(s.lastTriggeredDate || ''),
            createdAt: toEpochMs(s.createdAt, Date.now()),
          };
          await withDbRetry(() => db.insert(freshBatchSchedules).values(payload).onConflictDoNothing());
        }
      }
    } catch (fbsErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar fresh_batch_schedules do PostgreSQL:', fbsErr?.message || fbsErr);
    }

    // 5.4. Hidratar Botões Rápidos de Anúncio na TV (fresh_batch_presets)
    try {
      const presetList = await withDbRetry(() =>
        db.select().from(freshBatchPresets).orderBy(asc(freshBatchPresets.sortOrder), asc(freshBatchPresets.createdAt))
      );
      if (presetList.length > 0) {
        memFreshBatchPresets = presetList;
        freshBatchPresetsInitialized = true;
        persistFreshBatchPresetsToDisk(memFreshBatchPresets, true);
        console.log(`[DB Hydrate] ${memFreshBatchPresets.length} botões rápidos de anúncio carregados do PostgreSQL.`);
      } else if (!freshBatchPresetsInitialized) {
        memFreshBatchPresets = [...DEFAULT_FRESH_BATCH_PRESETS];
        freshBatchPresetsInitialized = true;
        for (const p of memFreshBatchPresets) {
          await withDbRetry(() => db.insert(freshBatchPresets).values(p).onConflictDoNothing());
        }
        persistFreshBatchPresetsToDisk(memFreshBatchPresets, true);
        console.log(`[DB Hydrate] ${memFreshBatchPresets.length} botões padrão inicializados no PostgreSQL.`);
      } else if (memFreshBatchPresets.length > 0) {
        for (const p of memFreshBatchPresets) {
          const payload = {
            id: String(p.id),
            tenantId: 'default',
            short: String(p.short || 'Botão de Anúncio'),
            label: String(p.label || p.short || 'Anúncio'),
            icon: String(p.icon || '🥖'),
            sortOrder: Number(p.sortOrder) || 0,
            createdAt: toEpochMs(p.createdAt, Date.now()),
          };
          await withDbRetry(() => db.insert(freshBatchPresets).values(payload).onConflictDoNothing());
        }
      }
    } catch (fbpErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar fresh_batch_presets do PostgreSQL:', fbpErr?.message || fbpErr);
    }

    // 5.5. Hidratar Usuários do Painel e sincronizar sequence users_id_seq
    try {
      let userList = await withDbRetry(() => db.select().from(users).orderBy(asc(users.id)));
      if (userList.length === 0) {
        const seedList = memUsers.length > 0 ? memUsers : DEFAULT_USERS;
        for (const u of seedList) {
          const emailClean = String(u.email || '').trim().toLowerCase();
          if (!emailClean) continue;
          const uidVal = String(u.uid || `user_${u.id || Date.now()}_${Math.random().toString(36).substring(2, 6)}`);
          await withDbRetry(() =>
            db.insert(users).values({
              tenantId: 'default',
              uid: uidVal,
              email: emailClean,
              name: String(u.name || emailClean.split('@')[0]),
              role: String(u.role || 'padrao'),
              password: String(u.password || '123456'),
            }).onConflictDoNothing()
          );
        }
        userList = await withDbRetry(() => db.select().from(users).orderBy(asc(users.id)));
      }
      if (userList.length > 0) {
        memUsers = userList;
        persistUsersToDisk(memUsers, true);
        console.log(`[DB Hydrate] ${memUsers.length} usuários carregados do PostgreSQL.`);
      }
      await pool.query(`SELECT setval(pg_get_serial_sequence('users', 'id'), COALESCE((SELECT MAX(id) FROM users), 1), true);`).catch(() => {});
    } catch (usrErr: any) {
      console.warn('[DB Hydrate] Aviso ao carregar users do PostgreSQL:', usrErr?.message || usrErr);
    }

    // 6. Migration final: Aprovar todos os clientes pendentes (regra de negócio atualizada: sem aprovação manual)
    try {
      let migrationCount = 0;
      memCustomers = memCustomers.map(c => {
        if (c.status === 'pending' || !c.status) {
          migrationCount++;
          return { ...c, status: 'approved' };
        }
        return c;
      });
      if (migrationCount > 0) {
        persistCustomersToDisk(memCustomers);
        console.log(`[Migration] Auto-aprovados ${migrationCount} clientes em memória.`);
        if (isDatabaseConfigured()) {
          try {
            await db.update(customers).set({ status: 'approved' }).where(eq(customers.status, 'pending'));
            console.log('[Migration] Auto-aprovados clientes pendentes no PostgreSQL.');
          } catch (migDbErr) {}
        }
      }
    } catch (migErr: any) {
      console.warn('[Migration] Erro ao auto-aprovar clientes:', migErr.message);
    }

    // Persiste o snapshot mestre atualizado em disco
    persistAllStateToMasterFile();
    hydrationStatus.completed = true;
    hydrationStatus.hydratedAt = new Date().toISOString();
    console.log('[DB Hydrate] Hidratação do PostgreSQL concluída com sucesso!');

    // Agenda compactação automática pós-boot para limpar imagens base64 duplicadas e backups antigos no DB
    setTimeout(() => {
      compactDatabaseBloat().then(stats => {
        if (stats.savedBytes > 1024 || stats.updatedPgOrders > 0 || stats.deletedPgTotem > 0) {
          console.log(`[DB Compact] Economia pós-inicialização: ${(stats.savedBytes / 1024 / 1024).toFixed(2)} MB (Pedidos limpos PG: ${stats.updatedPgOrders}, Backups Totem podados: ${stats.deletedPgTotem})`);
        }
      }).catch(() => {});
    }, 5000);
  } catch (globalHydrateErr: any) {
    hydrationStatus.error = globalHydrateErr?.message || String(globalHydrateErr);
    console.error('[DB Hydrate] Erro durante hidratação inicial do PostgreSQL:', globalHydrateErr);
  }
}

export function cleanPhoneDigits(phone?: string | null): string {
  if (!phone) return '';
  return String(phone).replace(/\D/g, '');
}

export async function upsertCustomerLead(leadData: {
  name?: string;
  phone?: string;
  email?: string;
  cpf?: string;
  address?: string;
  street?: string;
  number?: string;
  complement?: string;
  neighborhood?: string;
  cep?: string;
  source?: string;
  orderTotal?: number;
  isOrder?: boolean;
  tags?: string[];
  notes?: string;
}) {
  // REGRA DE NEGÓCIO: Pedidos feitos pelo totem NÃO viram leads no sistema
  if (leadData.source === 'pedido_totem' || leadData.source === 'totem' || leadData.source === 'kiosk') {
    return null;
  }

  const rawName = (leadData.name || '').trim();
  const phone = (leadData.phone || '').trim();
  const digits = cleanPhoneDigits(phone);
  
  if (!rawName && !digits) return null;
  if (rawName.toLowerCase() === 'cliente totem') return null;

  const now = Date.now();
  const cleanName = rawName || (digits ? `Cliente (${digits.slice(-4)})` : 'Cliente');

  // Buscar cliente existente por telefone ou nome
  let existingIndex = -1;
  if (digits && digits.length >= 8) {
    existingIndex = memCustomers.findIndex(c => {
      const cDigits = cleanPhoneDigits(c.phone || '');
      return cDigits && (cDigits === digits || cDigits.endsWith(digits) || digits.endsWith(cDigits));
    });
  }
  
  if (existingIndex === -1 && cleanName && cleanName.toLowerCase() !== 'cliente') {
    existingIndex = memCustomers.findIndex(c => 
      (c.name || '').trim().toLowerCase() === cleanName.toLowerCase() && 
      (!digits || !c.phone || cleanPhoneDigits(c.phone) === digits)
    );
  }

  let customerRecord: any;

  if (existingIndex >= 0) {
    const existing = memCustomers[existingIndex];
    let parsedTags: string[] = [];
    try {
      parsedTags = Array.isArray(existing.tags) 
        ? existing.tags 
        : typeof existing.tags === 'string' 
        ? JSON.parse(existing.tags || '[]') 
        : [];
    } catch {
      parsedTags = [];
    }

    if (leadData.tags && Array.isArray(leadData.tags)) {
      leadData.tags.forEach(t => {
        if (t && !parsedTags.includes(t)) parsedTags.push(t);
      });
    }

    if (leadData.isOrder) {
      if (!parsedTags.includes('Cliente')) parsedTags.push('Cliente');
      if (leadData.source === 'pedido_delivery' && !parsedTags.includes('Delivery')) parsedTags.push('Delivery');
    } else {
      if (!parsedTags.includes('Lead')) parsedTags.push('Lead');
    }

    const updatedTotalOrders = Number(existing.totalOrders || 0) + (leadData.isOrder ? 1 : 0);
    if (updatedTotalOrders >= 2 && !parsedTags.includes('Recorrente')) {
      parsedTags.push('Recorrente');
    }

    customerRecord = {
      ...existing,
      name: (cleanName && cleanName.toLowerCase() !== 'cliente') ? cleanName : existing.name,
      phone: phone || existing.phone,
      email: leadData.email || existing.email || '',
      cpf: leadData.cpf || existing.cpf || '',
      address: leadData.address || existing.address || '',
      street: leadData.street || existing.street || '',
      number: leadData.number || existing.number || '',
      complement: leadData.complement || existing.complement || '',
      neighborhood: leadData.neighborhood || existing.neighborhood || '',
      cep: leadData.cep || existing.cep || '',
      source: existing.source || leadData.source || 'cadastro_cardapio',
      totalOrders: updatedTotalOrders,
      totalSpent: Number(existing.totalSpent || 0) + (Number(leadData.orderTotal) || 0),
      lastOrderAt: leadData.isOrder ? now : (existing.lastOrderAt || null),
      status: existing.status === 'rejected' ? 'rejected' : 'approved',
      tags: JSON.stringify(parsedTags),
      notes: leadData.notes !== undefined ? leadData.notes : (existing.notes || ''),
    };

    memCustomers[existingIndex] = customerRecord;
  } else {
    const initialTags: string[] = leadData.tags ? [...leadData.tags] : [];
    if (leadData.isOrder) {
      initialTags.push('Cliente');
      if (leadData.source === 'pedido_delivery') initialTags.push('Delivery');
    } else {
      initialTags.push('Lead');
    }

    customerRecord = {
      id: `cust_${now}_${Math.random().toString(36).substring(2, 7)}`,
      name: cleanName,
      phone: phone || '',
      email: leadData.email || '',
      cpf: leadData.cpf || '',
      address: leadData.address || '',
      street: leadData.street || '',
      number: leadData.number || '',
      complement: leadData.complement || '',
      neighborhood: leadData.neighborhood || '',
      cep: leadData.cep || '',
      source: leadData.source || 'cadastro_cardapio',
      totalOrders: leadData.isOrder ? 1 : 0,
      totalSpent: Number(leadData.orderTotal) || 0,
      lastOrderAt: leadData.isOrder ? now : null,
      createdAt: now,
      status: 'approved',
      tags: JSON.stringify(initialTags),
      notes: leadData.notes || '',
    };

    memCustomers.unshift(customerRecord);
  }

  persistCustomersToDisk(memCustomers);

  if (isDatabaseConfigured()) {
    try {
      const payload = formatCustomerForDb(customerRecord);
      await executePgWrite('upsertCustomerLead', () =>
        db.insert(customers).values(payload).onConflictDoUpdate({
          target: customers.id,
          set: payload
        })
      );
    } catch (err: any) {
      console.warn('Aviso: Falha ao persistir cliente no DB:', err?.message || err);
    }
  }

  return customerRecord;
}

let latestTvCall: {
  id: string;
  orderId: string;
  orderNumber: string;
  customerName: string;
  type?: string;
  tableOrDesk?: string;
  calledAt: number;
} | null = null;

let latestTvTableOrder: {
  id: string;
  orderId: string;
  orderNumber: string;
  customerName: string;
  tableNumber: string;
  createdAt: number;
} | null = null;

// SSE Connections set for real-time synchronization
const sseClients = new Set<Response>();

export function broadcastSSE(data: any) {
  const payload = `data: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch (e) {
      sseClients.delete(client);
    }
  }
}

// Keep-alive heartbeat every 25 seconds (under proxy 60s idle timeout, reduces background traffic)
setInterval(() => {
  if (sseClients.size > 0) {
    broadcastSSE({ type: 'ping', time: Date.now() });
  }
}, 25000);

export function setupDatabaseRoutes(app: Express, onUpdate?: (target?: string) => void) {
  // SSE Real-Time Sync Endpoint
  app.get('/api/events', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    res.write(`data: ${JSON.stringify({ type: 'connected', time: Date.now() })}\n\n`);
    sseClients.add(res);

    const cleanup = () => {
      sseClients.delete(res);
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('close', cleanup);
  });

  // NTFY Proxy Endpoint (Evita bloqueios de CORS no navegador e garante entrega garantida de notificações)
  app.post('/api/ntfy/send', async (req: Request, res: Response) => {
    try {
      const { topic, title, message, priority, tags, clickUrl } = req.body || {};
      const safeTopic = (topic || 'euadoroisso_pedidos').toString().replace(/[^a-zA-Z0-9_-]/g, '') || 'euadoroisso_pedidos';
      if (safeTopic.toLowerCase().includes('paomania')) {
        return res.status(400).json({ success: false, error: 'Tópico bloqueado para isolamento de ambiente.' });
      }
      
      if (!message) {
        return res.status(400).json({ success: false, error: 'Mensagem é obrigatória' });
      }

      const ntfyPayload: Record<string, any> = {
        topic: safeTopic,
        message: String(message),
        priority: Number(priority) || 4
      };
      if (title) ntfyPayload.title = String(title);
      if (Array.isArray(tags) && tags.length > 0) ntfyPayload.tags = tags;
      if (clickUrl) ntfyPayload.click = String(clickUrl);

      const ntfyRes = await fetch('https://ntfy.sh', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8'
        },
        body: JSON.stringify(ntfyPayload)
      });

      if (ntfyRes.ok) {
        return res.json({ success: true, message: 'Notificação enviada com sucesso via ntfy' });
      } else {
        const errText = await ntfyRes.text();
        return res.status(500).json({ success: false, error: 'Falha no serviço ntfy', details: errText });
      }
    } catch (err: any) {
      console.error('[NTFY Proxy Error]:', err);
      return res.status(500).json({ success: false, error: err?.message || 'Erro interno ao enviar ntfy' });
    }
  });

  // Diagnostic Test Connection Route
  app.get('/api/db/test-connection', async (req: Request, res: Response) => {
    const startTime = Date.now();
    const envDetected = {
      DATABASE_URL: !!getDatabaseUrl(),
      PGHOST: !!process.env.PGHOST,
      SQL_HOST: !!process.env.SQL_HOST,
      nodeEnv: process.env.NODE_ENV
    };

    if (!isDatabaseConfigured()) {
      return res.status(200).json({
        success: false,
        status: 'missing_config',
        message: 'Variável de ambiente do Banco de Dados não configurada.',
        details: 'Configure a variável DATABASE_URL com a URL de conexão do PostgreSQL / Cloud SQL.',
        envDetected,
        responseTimeMs: Date.now() - startTime
      });
    }

    try {
      const result = await pool.query('SELECT NOW() as current_time, current_database() as db_name, version() as pg_version');
      const row = result.rows[0];
      let productCount = 0;
      let categoryCount = 0;
      try {
        const pRes = await pool.query('SELECT COUNT(*) as c FROM products');
        productCount = parseInt(pRes.rows[0]?.c || '0', 10);
      } catch (_) {}

      try {
        const cRes = await pool.query('SELECT COUNT(*) as c FROM categories');
        categoryCount = parseInt(cRes.rows[0]?.c || '0', 10);
      } catch (_) {}

      let customerCount = 0;
      let orderCount = 0;
      try {
        const custRes = await pool.query('SELECT COUNT(*) as c FROM customers');
        customerCount = parseInt(custRes.rows[0]?.c || '0', 10);
      } catch (_) {}

      try {
        const ordRes = await pool.query('SELECT COUNT(*) as c FROM orders');
        orderCount = parseInt(ordRes.rows[0]?.c || '0', 10);
      } catch (_) {}

      return res.status(200).json({
        success: true,
        status: 'connected',
        message: 'Conexão com PostgreSQL estabelecida com sucesso!',
        databaseName: row.db_name,
        dbTime: row.current_time,
        pgVersion: row.pg_version?.split(' ')?.[0] + ' ' + row.pg_version?.split(' ')?.[1],
        productCount,
        categoryCount,
        customerCount,
        orderCount,
        envDetected,
        responseTimeMs: Date.now() - startTime
      });
    } catch (err: any) {
      return res.status(200).json({
        success: false,
        status: 'connection_error',
        message: 'Falha ao conectar no servidor PostgreSQL.',
        details: err?.message || String(err),
        code: err?.code,
        envDetected,
        responseTimeMs: Date.now() - startTime
      });
    }
  });

  // Categories
  app.get('/api/db/categories', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    const fallbackCats = memCategories.length > 0 ? memCategories : DEFAULT_CATEGORIES;
    const etag = `W/"cats-${categoriesVersion}-${fallbackCats.length}"`;
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    res.json(fallbackCats);
  });

  app.post('/api/db/categories', async (req: Request, res: Response) => {
    const data = req.body || {};
    const formatted = formatCategoryForDb({ ...data, id: data.id || `cat_${Date.now()}` });
    const dbCat = { ...formatted, tenantId: 'default' };
    memCategories = [...memCategories.filter(c => c.id !== dbCat.id), dbCat];
    persistCategoriesToDisk(memCategories);

    if (isDatabaseConfigured()) {
      try {
        const result = await executePgWrite('POST /api/db/categories', () =>
          db.insert(categories).values(dbCat).onConflictDoUpdate({
            target: categories.id,
            set: dbCat
          }).returning()
        );
        onUpdate?.('catalog');
        return res.json(result[0] || dbCat);
      } catch (error: any) {
        console.error('[DB Category POST Error]:', error?.message || error);
        return res.status(500).json({ error: 'Falha ao salvar categoria no PostgreSQL', details: error?.message });
      }
    }
    onUpdate?.('catalog');
    res.json(dbCat);
  });

  app.put('/api/db/categories/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    const data = req.body || {};
    const existing = memCategories.find(c => c.id === id) || {};
    const merged = { ...existing, ...data, id };
    const formatted = formatCategoryForDb(merged);
    const dbCat = { ...formatted, tenantId: 'default' };

    const existsInMem = memCategories.some(c => c.id === id);
    memCategories = existsInMem
      ? memCategories.map(c => c.id === id ? dbCat : c)
      : [...memCategories, dbCat];
    persistCategoriesToDisk(memCategories);

    if (isDatabaseConfigured()) {
      try {
        const result = await executePgWrite('PUT /api/db/categories/:id', () =>
          db.insert(categories).values(dbCat).onConflictDoUpdate({
            target: categories.id,
            set: dbCat
          }).returning()
        );
        onUpdate?.('catalog');
        return res.json(result[0] || dbCat);
      } catch (error: any) {
        console.error('[DB Category PUT Error]:', error?.message || error);
        return res.status(500).json({ error: 'Falha ao atualizar categoria no PostgreSQL', details: error?.message });
      }
    }
    onUpdate?.('catalog');
    res.json(dbCat);
  });

  app.delete('/api/db/categories/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    memCategories = memCategories.filter(c => c.id !== id);
    persistCategoriesToDisk(memCategories);

    if (isDatabaseConfigured()) {
      try {
        await db.delete(categories).where(eq(categories.id, id));
      } catch (error: any) {}
    }
    onUpdate?.('catalog');
    res.json({ success: true, id });
  });

  // --- Totem Backups ---
  app.get('/api/db/totem-backups', async (req: Request, res: Response) => {
    const summary = req.query.summary === '1' || req.query.summary === 'true';
    if (summary) {
      const summaries = memTotemBackups.map(b => ({
        id: b.id,
        name: b.name,
        createdAt: b.createdAt,
        activeCategoriesCount: b.activeCategoriesCount || (Array.isArray(b.categories) ? b.categories.length : 0),
        activeProductsCount: b.activeProductsCount || (Array.isArray(b.products) ? b.products.length : 0),
      }));
      return res.json(summaries);
    }
    res.json(memTotemBackups);
  });

  app.post('/api/db/totem-backups', async (req: Request, res: Response) => {
    try {
      const { name } = req.body || {};
      const now = new Date();
      const dateStr = now.toLocaleDateString('pt-BR') + ' ' + now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      const backupName = name && String(name).trim() ? String(name).trim() : `Backup Totem - ${dateStr}`;

      const newBackup = compactTotemBackupEntry({
        id: `totem_bkp_${Date.now()}`,
        name: backupName,
        createdAt: new Date().toISOString(),
        categories: memCategories,
        products: memProducts
      });

      memTotemBackups = [newBackup, ...memTotemBackups].slice(0, 10);
      persistTotemBackupsToDisk(memTotemBackups);

      if (isDatabaseConfigured()) {
        try {
          const keepIds = memTotemBackups.map(b => b.id);
          await executePgWrite('POST /api/db/totem-backups', () =>
            db.insert(totemBackups).values({ ...newBackup, tenantId: 'default' }).onConflictDoUpdate({
              target: totemBackups.id,
              set: { ...newBackup, tenantId: 'default' }
            })
          );
          if (keepIds.length > 0) {
            await withDbRetry(() => db.delete(totemBackups).where(notInArray(totemBackups.id, keepIds))).catch(() => {});
          }
        } catch (dbTbErr) {
          console.warn('[Totem Backup DB Error]:', dbTbErr);
        }
      }

      onUpdate?.('catalog');

      res.json({ success: true, backup: newBackup });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao criar backup' });
    }
  });

  app.post('/api/db/totem-backups/restore', async (req: Request, res: Response) => {
    try {
      const { backupId, customBackup } = req.body || {};
      let targetBackup = customBackup;
      let restoredCatCount = 0;
      let restoredProdCount = 0;

      if (!targetBackup && backupId) {
        targetBackup = memTotemBackups.find(b => b.id === backupId);
      }

      if (!targetBackup || (!Array.isArray(targetBackup.categories) && !Array.isArray(targetBackup.products))) {
        return res.status(400).json({ error: 'Backup inválido ou não encontrado.' });
      }

      if (Array.isArray(targetBackup.categories) && targetBackup.categories.length > 0) {
        const existingCatMap = new Map(memCategories.map(c => [String(c.id), c]));
        const incomingCatMap = new Map(targetBackup.categories.map((c: any) => [String(c.id), c]));
        const mergedCats = memCategories.map(c => {
          const snap: any = incomingCatMap.get(String(c.id));
          if (!snap) return c;
          return {
            ...c,
            isVisible: snap.isVisible !== undefined ? snap.isVisible : c.isVisible,
            availableForDelivery: snap.availableForDelivery !== undefined ? snap.availableForDelivery : c.availableForDelivery,
            availableInStore: snap.availableInStore !== undefined ? snap.availableInStore : c.availableInStore,
            availableForKiosk: snap.availableForKiosk !== undefined ? snap.availableForKiosk : c.availableForKiosk,
            order: snap.order !== undefined ? snap.order : c.order,
          };
        });
        for (const snap of targetBackup.categories) {
          if (snap && snap.id && !existingCatMap.has(String(snap.id))) {
            mergedCats.push(formatCategoryForDb(snap));
          }
        }
        memCategories = mergedCats.sort((a, b) => (a.order || 0) - (b.order || 0));
        persistCategoriesToDisk(memCategories);
        restoredCatCount = memCategories.length;
      }

      if (Array.isArray(targetBackup.products) && targetBackup.products.length > 0) {
        const existingProdMap = new Map(memProducts.map(p => [String(p.id), p]));
        const incomingProdMap = new Map(targetBackup.products.map((p: any) => [String(p.id), p]));
        const mergedProds = memProducts.map(p => {
          const snap: any = incomingProdMap.get(String(p.id));
          if (!snap) return p;
          return {
            ...p,
            isActive: snap.isActive !== undefined ? snap.isActive : p.isActive,
            availableForDelivery: snap.availableForDelivery !== undefined ? snap.availableForDelivery : p.availableForDelivery,
            availableInStore: snap.availableInStore !== undefined ? snap.availableInStore : p.availableInStore,
            availableForKiosk: snap.availableForKiosk !== undefined ? snap.availableForKiosk : p.availableForKiosk,
            ...(snap.price !== undefined ? { price: snap.price } : {}),
            ...(snap.imageUrl ? { imageUrl: snap.imageUrl } : {}),
            ...(snap.description !== undefined ? { description: snap.description } : {}),
          };
        });
        for (const snap of targetBackup.products) {
          if (snap && snap.id && !existingProdMap.has(String(snap.id))) {
            mergedProds.push(formatProductForDb(snap));
          }
        }
        memProducts = mergedProds;
        persistProductsToDisk(memProducts);
        restoredProdCount = memProducts.length;
      }

      persistAllStateToMasterFile();

      if (isDatabaseConfigured()) {
        try {
          if (Array.isArray(targetBackup.categories) && memCategories.length > 0) {
            await saveCategoriesToPostgresBatch(memCategories);
          }
          if (Array.isArray(targetBackup.products) && memProducts.length > 0) {
            await saveProductsToPostgresBatch(memProducts);
          }
        } catch (dbErr) {
          console.warn('[DB Restore] Aviso ao sincronizar com Postgres:', dbErr);
        }
      }

      onUpdate?.('catalog');
      res.json({
        success: true,
        restoredCatCount,
        restoredProdCount,
        backupName: targetBackup.name || 'Backup Restaurado'
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao restaurar backup do totem' });
    }
  });

  app.delete('/api/db/totem-backups/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    memTotemBackups = memTotemBackups.filter(b => b.id !== id);
    persistTotemBackupsToDisk(memTotemBackups);

    if (isDatabaseConfigured()) {
      try {
        await db.delete(totemBackups).where(eq(totemBackups.id, id));
      } catch (dbDelErr) {}
    }

    onUpdate?.('catalog');
    res.json({ success: true, id });
  });

  // Products
  app.get('/api/db/products', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    const fallbackProds = memProducts.length > 0 ? memProducts : DEFAULT_PRODUCTS;
    const etag = `W/"prods-${productsVersion}-${fallbackProds.length}"`;
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    res.json(fallbackProds);
  });

  app.post('/api/db/products', async (req: Request, res: Response) => {
    const data = req.body || {};
    const formatted = formatProductForDb({ ...data, id: data.id || `prod_${Date.now()}` });
    const dbProd = { ...formatted, tenantId: 'default' };
    memProducts = [...memProducts.filter(p => p.id !== dbProd.id), dbProd];
    persistProductsToDisk(memProducts);

    if (isDatabaseConfigured()) {
      try {
        const result = await executePgWrite('POST /api/db/products', () =>
          db.insert(products).values(dbProd).onConflictDoUpdate({
            target: products.id,
            set: dbProd
          }).returning()
        );
        onUpdate?.('catalog');
        return res.json(result[0] || dbProd);
      } catch (error: any) {
        console.error('[DB Product POST Error]:', error?.message || error);
        return res.status(500).json({ error: 'Falha ao salvar produto no PostgreSQL', details: error?.message });
      }
    }
    onUpdate?.('catalog');
    res.json(dbProd);
  });

  app.post('/api/db/products/batch', async (req: Request, res: Response) => {
    try {
      const items: any[] = req.body;
      if (!Array.isArray(items) || items.length === 0) {
        return res.json({ success: true, count: 0 });
      }

      const itemMap = new Map(memProducts.map(p => [p.id, p]));
      const preparedForDb: any[] = [];

      for (const rawItem of items) {
        const formatted = formatProductForDb(rawItem);
        const existing = itemMap.get(formatted.id);
        const resolvedImageUrl = (formatted.imageUrl && formatted.imageUrl.trim() !== '') ? formatted.imageUrl : (existing?.imageUrl || '');
        const mergedItem = { ...(existing || {}), ...formatted, imageUrl: resolvedImageUrl };
        itemMap.set(formatted.id, mergedItem);
        preparedForDb.push(mergedItem);
      }

      memProducts = Array.from(itemMap.values());
      persistProductsToDisk(memProducts);

      let savedCount = preparedForDb.length;
      if (isDatabaseConfigured()) {
        savedCount = await executePgWrite('POST /api/db/products/batch', () =>
          saveProductsToPostgresBatch(preparedForDb)
        );
      }
      onUpdate?.('catalog');
      res.json({ success: true, count: savedCount });
    } catch (error: any) {
      console.error('[DB Product Batch Error]:', error?.message || error);
      res.status(500).json({ success: false, error: 'Falha ao gravar lote de produtos no PostgreSQL', details: error?.message });
    }
  });

  app.put('/api/db/products/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    const body = req.body || {};
    const existing = memProducts.find(p => p.id === id) || {};
    const merged = { ...existing, ...body, id };

    if (merged.description !== undefined) {
      merged.description = cleanProductDescription(merged.description, false);
    }

    const formatted = formatProductForDb(merged);
    const dbPayload = { ...formatted, tenantId: 'default' };
    const existsInMem = memProducts.some(p => p.id === id);
    memProducts = existsInMem
      ? memProducts.map(p => p.id === id ? dbPayload : p)
      : [...memProducts, dbPayload];
    persistProductsToDisk(memProducts);

    if (isDatabaseConfigured()) {
      try {
        const result = await executePgWrite('PUT /api/db/products/:id', () =>
          db.insert(products).values(dbPayload).onConflictDoUpdate({
            target: products.id,
            set: dbPayload
          }).returning()
        );
        onUpdate?.('catalog');
        return res.json(result[0] || dbPayload);
      } catch (error: any) {
        console.error('[DB Product Update Error]:', error?.message || error);
        return res.status(500).json({ error: 'Falha ao atualizar produto no PostgreSQL', details: error?.message });
      }
    }
    onUpdate?.('catalog');
    res.json(dbPayload);
  });

  // Purge/clean all barcodes from descriptions in DB & Memory
  app.post('/api/db/products/clean-barcodes', async (req: Request, res: Response) => {
    try {
      let updatedCount = 0;
      memProducts = memProducts.map(p => {
        const cleaned = cleanProductDescription(p.description, false);
        if (cleaned !== p.description) updatedCount++;
        return { ...p, description: cleaned };
      });
      persistProductsToDisk(memProducts);

      if (isDatabaseConfigured()) {
        const allProds = await db.select().from(products);
        for (const prod of allProds) {
          const cleaned = cleanProductDescription(prod.description, false);
          if (cleaned !== prod.description) {
            await db.update(products).set({ description: cleaned }).where(eq(products.id, prod.id));
            updatedCount++;
          }
        }
      }
      onUpdate?.('catalog');
      res.json({ success: true, updatedCount });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete('/api/db/products/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    memProducts = memProducts.filter(p => p.id !== id);
    persistProductsToDisk(memProducts);

    if (isDatabaseConfigured()) {
      try {
        await db.delete(products).where(eq(products.id, id));
      } catch (error: any) {}
    }
    onUpdate?.();
    res.json({ success: true, id });
  });

  // Orders (ETag / 304 cached + throttled PostgreSQL sync to save Railway egress & DB load)
  app.get('/api/db/orders', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    const forceRefresh = req.query.refresh === '1';
    const now = Date.now();
    const shouldQueryPg =
      isDatabaseConfigured() &&
      (forceRefresh || memOrders.length === 0 || now - lastOrdersPgRefreshAt > 180000);

    if (shouldQueryPg) {
      lastOrdersPgRefreshAt = now;
      try {
        const ordList = await withDbRetry(() => db.select().from(orders).orderBy(desc(orders.createdAt)).limit(1000));
        if (ordList && ordList.length > 0) {
          const prevCount = memOrders.length;
          const prevNewestId = memOrders[0]?.id;
          const orderMap = new Map<string, any>();
          ordList.forEach(o => { if (o && o.id) orderMap.set(String(o.id), o); });
          memOrders.forEach(o => { if (o && o.id && !orderMap.has(String(o.id))) orderMap.set(String(o.id), o); });
          const merged = Array.from(orderMap.values()).sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
          if (merged.length !== prevCount || merged[0]?.id !== prevNewestId) {
            memOrders = merged;
            persistOrdersToDisk(memOrders);
          }
        }
      } catch (err: any) {
        console.warn('[DB Orders GET] Erro ao buscar pedidos do PostgreSQL:', err?.message || err);
      }
    }

    const etag = `W/"orders-${ordersVersion}-${memOrders.length}"`;
    res.setHeader('ETag', etag);
    if (!forceRefresh && req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    return res.json(memOrders);
  });

  app.post('/api/db/orders', async (req: Request, res: Response) => {
    const data = req.body || {};
    
    // Obter lista atualizada de pedidos em memória para calcular o próximo número sequencial garantido sem tráfego desnecessário no banco
    let currentOrders = [...memOrders];
    if (currentOrders.length === 0 && isDatabaseConfigured()) {
      try {
        const dbList = await db.select({ id: orders.id }).from(orders);
        if (Array.isArray(dbList) && dbList.length > 0) {
          currentOrders = dbList;
        }
      } catch (err) {
        console.warn('Erro ao consultar pedidos do banco para numeração:', err);
      }
    }

    // Se o cliente forneceu um ID com 4 dígitos numéricos que ainda não está em uso, utiliza-o; senão calcula o menor número disponível
    let finalId: string;
    if (data.id && /^\d{4}$/.test(String(data.id)) && !currentOrders.some(o => o.id === String(data.id))) {
      finalId = String(data.id);
    } else {
      finalId = calculateNextOrderNumber(currentOrders);
    }

    // Regra de Negócio:
    // 1. Pedidos do Totem (type === 'kiosk' ou canal totem) e Consumo na Loja (Mesa / dine_in) chegam como 'completed' (Entregue).
    //    Eles disparam impressão automática IMEDIATAMENTE (no servidor e no Caixa).
    // 2. Pedidos de Delivery chegam estritamente como 'pending' (Pendente) e NÃO imprimem na chegada;
    //    eles serão impressos automaticamente após 3 minutos pelo temporizador.
    // 3. Pedidos online de Retirada/Balcão feitos pelo smartphone sem mesa chegam como 'pending'.
    const isKiosk = data.type === 'kiosk' || data.mode === 'kiosk' || (data.customerName && String(data.customerName).toLowerCase().includes('totem')) || data.channel === 'totem' || data.channel === 'kiosk';
    const rawTable = String(data.tableNumber || '').trim();
    const hasValidTableNumber = Boolean(
      rawTable &&
      rawTable !== '' &&
      rawTable !== '0' &&
      rawTable.toLowerCase() !== 'null' &&
      rawTable.toLowerCase() !== 'undefined' &&
      rawTable.toLowerCase() !== 'mesa' &&
      !rawTable.toLowerCase().includes('totem') &&
      !rawTable.toLowerCase().includes('balc') &&
      !rawTable.toLowerCase().includes('delivery')
    );
    const isDineIn = hasValidTableNumber || data.type === 'dine_in' || data.deliveryType === 'dine_in';
    const isTotemOrDineIn = isKiosk || isDineIn;

    const isDeliveryOrder = !isTotemOrDineIn && (data.type === 'delivery' || data.deliveryType === 'delivery');

    const initialStatus = data.status || 'completed';
    const initialDeliveryStatus = isDeliveryOrder ? 'delivered' : (isTotemOrDineIn ? (data.deliveryStatus || 'delivered') : 'completed');

    const newOrder = {
      ...data,
      items: sanitizeOrderItems(data.items),
      id: finalId,
      createdAt: data.createdAt || Date.now(),
      status: initialStatus,
      deliveryStatus: initialDeliveryStatus,
      customerName: data.customerName || (isKiosk ? 'Cliente Totem' : 'Cliente')
    };

    memOrders = [newOrder, ...memOrders.filter(o => o.id !== newOrder.id)];
    persistOrdersToDisk(memOrders);

    // Incrementa contador de uso do cupom aplicado (se houver)
    if (data.couponCode) {
      const normalizedCode = String(data.couponCode).trim().toUpperCase();
      const matchedCoupon = memCoupons.find(c => String(c.code || '').trim().toUpperCase() === normalizedCode);
      if (matchedCoupon) {
        const nextCount = (Number(matchedCoupon.usageCount) || 0) + 1;
        matchedCoupon.usageCount = nextCount;
        persistCouponsToDisk(memCoupons);
        if (isDatabaseConfigured()) {
          db.update(coupons).set({ usageCount: nextCount }).where(eq(coupons.id, matchedCoupon.id)).catch(() => {});
        }
      }
    }

    // Auto-capture customer as lead / client for marketing
    // REGRA DE NEGÓCIO: Apenas clientes de delivery e consumo na loja viram leads no sistema.
    // Pedidos feitos pelo totem NÃO viram leads.
    if (newOrder.type !== 'kiosk') {
      const custName = (newOrder.customerName || '').trim();
      const custPhone = (newOrder.customerPhone || '').trim();
      if ((custName && custName.toLowerCase() !== 'cliente' && custName.toLowerCase() !== 'cliente totem') || custPhone) {
        const isDelivery = newOrder.type === 'delivery' || newOrder.deliveryType === 'delivery';
        upsertCustomerLead({
          name: newOrder.customerName,
          phone: newOrder.customerPhone,
          address: newOrder.deliveryAddress || newOrder.address || '',
          source: isDelivery ? 'pedido_delivery' : 'pedido_loja',
          orderTotal: Number(newOrder.total) || 0,
          isOrder: true,
          tags: isDelivery ? ['Cliente', 'Delivery'] : ['Cliente', 'Consumo Loja']
        }).catch(err => console.warn('Erro ao auto-cadastrar lead do pedido:', err));
      }
    }

    // Regra de Negócio:
    // Todos os pedidos (Totem, Consumo na Loja/Mesa e Delivery) disparam impressão automática IMEDIATAMENTE ao chegar,
    // mantendo o status inicial ('completed' para Totem/Mesa e 'pending' para Delivery).
    (newOrder as any).autoPrintedDelivery = true;

    // Enfileira automaticamente para o Agente Windows do Caixa
    queueOrderForAgent(newOrder, memStoreInfo);

    // Impressão automática na Impressora de Rede da Loja (Opção A)
    // Envia diretamente para o IP configurado da impressora térmica (apenas se configurado)
    const targetPrinterIp = (memStoreInfo?.networkPrinterIp || '').trim();
    if (targetPrinterIp && targetPrinterIp !== '192.168.0.90') {
      printOrderToNetworkPrinter(newOrder, { ...memStoreInfo, networkPrinterIp: targetPrinterIp }).then(printRes => {
        if (printRes.success) {
          console.log(`[Auto-Print Servidor] Pedido #${newOrder.id} (${newOrder.type}) impresso imediatamente na impressora de rede (${targetPrinterIp})!`);
        } else {
          console.log(`[Auto-Print Servidor] Envio para impressora de rede: ${printRes.message}`);
        }
      }).catch(err => {
        console.warn(`[Auto-Print Servidor] Aviso na impressora de rede:`, err?.message || err);
      });
    }

    // REGRA DE NEGÓCIO:
    // Apenas pedidos feitos via QR Code da MESA disparam aviso sonoro e de voz na TV.
    // Pedidos do Totem, Delivery e Balcão NÃO devem emitir voz na televisão.
    const isTableQrOrder = hasValidTableNumber && !isKiosk && newOrder.type !== 'delivery' && newOrder.deliveryType !== 'delivery';
    if (isTableQrOrder) {
      const orderNum = String(newOrder.id).slice(-4).padStart(4, '0');
      latestTvTableOrder = {
        id: `table_alert_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        orderId: newOrder.id,
        orderNumber: orderNum,
        customerName: newOrder.customerName || 'Cliente Mesa',
        tableNumber: rawTable,
        createdAt: Date.now()
      };
      broadcastSSE({ type: 'sync', target: 'tv_table_order', tableOrder: latestTvTableOrder, time: Date.now() });
    }

    broadcastSSE({ type: 'sync', target: 'orders', orderId: newOrder.id, isDineIn, tableNumber: newOrder.tableNumber, time: Date.now() });

    if (isDatabaseConfigured()) {
      try {
        const dbPayload = formatOrderForDb(newOrder);
        const result = await executePgWrite('POST /api/db/orders', () =>
          db.insert(orders).values(dbPayload).onConflictDoUpdate({
            target: orders.id,
            set: dbPayload
          }).returning()
        );
        onUpdate?.('orders');
        return res.json(result[0] || newOrder);
      } catch (error: any) {
        console.error('[DB Order Insert Error] Falha ao persistir pedido no PostgreSQL:', error?.message || error);
        onUpdate?.('orders');
        return res.json(newOrder);
      }
    }
    onUpdate?.('orders');
    res.json(newOrder);
  });

  app.post('/api/db/orders/batch', async (req: Request, res: Response) => {
    try {
      const items: any[] = req.body;
      if (!Array.isArray(items) || items.length === 0) {
        return res.json({ success: true, count: 0 });
      }
      const orderMap = new Map<string, any>();
      (memOrders || []).forEach(o => { if (o && o.id) orderMap.set(String(o.id), o); });
      items.forEach(item => {
        if (item && item.id) {
          orderMap.set(String(item.id), { ...(orderMap.get(String(item.id)) || {}), ...item });
        }
      });
      memOrders = Array.from(orderMap.values()).sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
      persistOrdersToDisk(memOrders);

      if (isDatabaseConfigured()) {
        await saveOrdersToPostgresBatch(items);
      }
      onUpdate?.();
      res.json({ success: true, count: items.length });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Erro ao sincronizar lote de pedidos' });
    }
  });

  // TV Call Order & Table Order Alert endpoints
  app.get('/api/db/tv-events', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    const serverNow = Date.now();
    const call = latestTvCall || { calledAt: 0 };
    const tableOrder = latestTvTableOrder
      ? {
          ...latestTvTableOrder,
          serverNow,
          ageMs: Math.max(0, serverNow - (Number(latestTvTableOrder.createdAt) || 0)),
        }
      : { createdAt: 0, ageMs: 999999, serverNow };
    const freshBatch =
      memFreshBatch && memFreshBatch.active && memFreshBatch.expiresAt > serverNow
        ? memFreshBatch
        : { active: false };

    const callKey = ('id' in call ? call.id : '') || call.calledAt || 0;
    const tableKey = ('id' in tableOrder ? tableOrder.id : '') || 0;
    const batchKey = freshBatch.active ? ((freshBatch as any).id || 1) : 0;
    const etag = `W/"tvev-${callKey}-${tableKey}-${batchKey}"`;
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    res.json({ call, tableOrder, freshBatch });
  });

  app.get('/api/db/tv-call-order', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json(latestTvCall || { calledAt: 0 });
  });

  app.get('/api/db/tv-table-order', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (!latestTvTableOrder) {
      return res.json({ createdAt: 0, ageMs: 999999, serverNow: Date.now() });
    }
    const serverNow = Date.now();
    res.json({
      ...latestTvTableOrder,
      serverNow,
      ageMs: Math.max(0, serverNow - (Number(latestTvTableOrder.createdAt) || 0)),
    });
  });

  app.post('/api/db/tv-table-order', (req: Request, res: Response) => {
    try {
      const data = req.body || {};
      const tableNum = String(data.tableNumber || '01').replace(/^mesa\s*/i, '').trim() || '01';
      const orderNum = String(data.orderNumber || (data.orderId ? String(data.orderId).slice(-4).padStart(4, '0') : '0099')).replace('#', '');
      latestTvTableOrder = {
        id: `table_alert_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        orderId: String(data.orderId || `test_${Date.now()}`),
        orderNumber: orderNum,
        customerName: String(data.customerName || 'Cliente Mesa (Teste)'),
        tableNumber: tableNum,
        createdAt: Date.now(),
      };
      broadcastSSE({ type: 'sync', target: 'tv_table_order', tableOrder: latestTvTableOrder, time: Date.now() });
      onUpdate?.('tv_table_order');
      res.json({ success: true, tableOrder: latestTvTableOrder });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to broadcast TV table order alert' });
    }
  });

  app.post('/api/db/tv-call-order', (req: Request, res: Response) => {
    try {
      const data = req.body || {};
      const orderNumber = data.orderNumber || (data.orderId ? String(data.orderId).slice(-4).padStart(4, '0') : '0001');
      latestTvCall = {
        id: `call_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        orderId: data.orderId || `ord_${Date.now()}`,
        orderNumber: String(orderNumber).replace('#', ''),
        customerName: data.customerName || 'Cliente',
        type: data.type || 'balcao',
        tableOrDesk: data.tableOrDesk || '',
        calledAt: Date.now()
      };
      broadcastSSE({ type: 'sync', target: 'tv_call', call: latestTvCall, time: Date.now() });
      onUpdate?.('tv_call');
      res.json({ success: true, call: latestTvCall });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to broadcast TV call' });
    }
  });

  // ============================================================================
  // OPÇÃO 1: ALERTA DE FORNADA QUENTINHA + CUPONS DE DESCONTO
  // ============================================================================
  app.get('/api/db/fresh-batch', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (memFreshBatch && memFreshBatch.active && memFreshBatch.expiresAt > Date.now()) {
      return res.json(memFreshBatch);
    }
    if (memFreshBatch && memFreshBatch.active && memFreshBatch.expiresAt <= Date.now()) {
      memFreshBatch = { ...memFreshBatch, active: false };
      persistFreshBatchToDisk(memFreshBatch);
    }
    return res.json({ active: false });
  });

  function launchFreshBatchNow(opts: {
    label?: string;
    voiceMessage?: string;
    durationMinutes?: number;
    voiceEnabled?: boolean;
    voiceRepeatCount?: number;
    scheduledId?: string;
  }) {
    const cleanLabel = String(opts.label || 'Pão Francês Quentinho saindo agora!').trim().slice(0, 120);
    const cleanVoiceMsg = String(opts.voiceMessage || '').trim().slice(0, 220);
    const mins = Math.max(1, Math.min(120, Number(opts.durationMinutes) || 10));
    const voiceEnabled = opts.voiceEnabled !== false;
    const voiceRepeatCount = Math.max(1, Math.min(3, Number(opts.voiceRepeatCount) || 1));
    const now = Date.now();
    memFreshBatch = {
      id: `batch_${now}_${Math.random().toString(36).slice(2, 6)}`,
      label: cleanLabel,
      voiceMessage: cleanVoiceMsg,
      voiceEnabled,
      voiceRepeatCount,
      scheduledId: opts.scheduledId || undefined,
      active: true,
      startedAt: now,
      expiresAt: now + mins * 60 * 1000,
    };
    persistFreshBatchToDisk(memFreshBatch);
    broadcastSSE({ type: 'sync', target: 'fresh_batch', freshBatch: memFreshBatch, time: now });
    return memFreshBatch;
  }

  function getSaoPauloClockParts(ts = Date.now()): { dateKey: string; timeHHmm: string; dayOfWeek: number } {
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
      const hour = map.hour === '24' ? '00' : (map.hour || '00');
      const minute = map.minute || '00';
      const wkMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
      return {
        dateKey: `${map.year}-${map.month}-${map.day}`,
        timeHHmm: `${hour}:${minute}`,
        dayOfWeek: wkMap[map.weekday || 'Sun'] ?? new Date(ts).getDay(),
      };
    } catch {
      const d = new Date(ts);
      const pad = (n: number) => String(n).padStart(2, '0');
      return {
        dateKey: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
        timeHHmm: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
        dayOfWeek: d.getDay(),
      };
    }
  }

  async function checkAndTriggerFreshBatchSchedules() {
    if (!Array.isArray(memFreshBatchSchedules) || memFreshBatchSchedules.length === 0) return;
    const { dateKey, timeHHmm, dayOfWeek } = getSaoPauloClockParts(Date.now());
    const triggerKey = `${dateKey} ${timeHHmm}`;

    let changed = false;
    for (let i = 0; i < memFreshBatchSchedules.length; i++) {
      const sched = memFreshBatchSchedules[i];
      if (!sched || sched.active === false) continue;
      if (String(sched.time || '').trim() !== timeHHmm) continue;
      const days = Array.isArray(sched.daysOfWeek) ? sched.daysOfWeek.map(Number) : [0, 1, 2, 3, 4, 5, 6];
      if (!days.includes(dayOfWeek)) continue;
      if (sched.lastTriggeredDate === triggerKey) continue;

      const updatedSched = { ...sched, lastTriggeredDate: triggerKey };
      memFreshBatchSchedules[i] = updatedSched;
      changed = true;

      launchFreshBatchNow({
        label: updatedSched.label,
        voiceMessage: updatedSched.voiceMessage,
        durationMinutes: updatedSched.durationMinutes,
        voiceEnabled: updatedSched.voiceEnabled !== false,
        voiceRepeatCount: updatedSched.voiceRepeatCount || 1,
        scheduledId: updatedSched.id,
      });

      if (isDatabaseConfigured()) {
        executePgWrite('scheduler:fresh_batch', () =>
          db.update(freshBatchSchedules).set({ lastTriggeredDate: triggerKey }).where(eq(freshBatchSchedules.id, updatedSched.id))
        ).catch(() => {});
      }
      console.log(`[Fornada Agendada] Disparando "${updatedSched.label}" às ${timeHHmm} (America/Sao_Paulo).`);
    }

    if (changed) {
      persistFreshBatchSchedulesToDisk(memFreshBatchSchedules);
      broadcastSSE({ type: 'sync', target: 'fresh_batch_schedules', time: Date.now() });
    }
  }

  if (!freshBatchSchedulerStarted) {
    freshBatchSchedulerStarted = true;
    setInterval(() => {
      checkAndTriggerFreshBatchSchedules().catch(() => {});
    }, 15000);
  }

  app.post('/api/db/fresh-batch', (req: Request, res: Response) => {
    try {
      const { label, durationMinutes, voiceEnabled, voiceMessage, voiceRepeatCount } = req.body || {};
      const batch = launchFreshBatchNow({ label, durationMinutes, voiceEnabled, voiceMessage, voiceRepeatCount });
      return res.json({ success: true, freshBatch: batch });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao disparar alerta de fornada' });
    }
  });

  app.delete('/api/db/fresh-batch', (req: Request, res: Response) => {
    memFreshBatch = memFreshBatch ? { ...memFreshBatch, active: false, expiresAt: Date.now() } : { id: `batch_${Date.now()}`, label: '', active: false, startedAt: Date.now(), expiresAt: Date.now() };
    persistFreshBatchToDisk(memFreshBatch);
    broadcastSSE({ type: 'sync', target: 'fresh_batch', freshBatch: { active: false }, time: Date.now() });
    return res.json({ success: true });
  });

  app.get('/api/db/fresh-batch-schedules', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (isDatabaseConfigured()) {
      try {
        const dbScheds = await withDbRetry(() => db.select().from(freshBatchSchedules).orderBy(freshBatchSchedules.time));
        if (Array.isArray(dbScheds)) {
          const schedMap = new Map<string, any>();
          dbScheds.forEach(s => { if (s && s.id) schedMap.set(String(s.id), s); });
          memFreshBatchSchedules.forEach(s => { if (s && s.id && !schedMap.has(String(s.id))) schedMap.set(String(s.id), s); });
          memFreshBatchSchedules = Array.from(schedMap.values());
          persistFreshBatchSchedulesToDisk(memFreshBatchSchedules);
        }
      } catch (err: any) {
        console.warn('[DB FreshBatchSchedules GET] Erro ao buscar do PostgreSQL:', err?.message || err);
      }
    }
    const sorted = [...memFreshBatchSchedules].sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
    return res.json(sorted);
  });

  app.post('/api/db/fresh-batch-schedules', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const rawTime = String(body.time || '').trim();
      if (!/^\d{2}:\d{2}$/.test(rawTime)) {
        return res.status(400).json({ error: 'Informe um horário válido no formato HH:MM.' });
      }
      const record = {
        id: String(body.id || `sched_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`),
        tenantId: 'default',
        label: String(body.label || 'Pão Francês Quentinho saindo agora!').trim().slice(0, 220),
        voiceMessage: String(body.voiceMessage || '').trim().slice(0, 300),
        time: rawTime,
        daysOfWeek: Array.isArray(body.daysOfWeek) && body.daysOfWeek.length > 0
          ? body.daysOfWeek.map(Number).filter((n: number) => n >= 0 && n <= 6)
          : [0, 1, 2, 3, 4, 5, 6],
        durationMinutes: Math.max(1, Math.min(120, Number(body.durationMinutes) || 10)),
        voiceEnabled: body.voiceEnabled !== false,
        voiceRepeatCount: Math.max(1, Math.min(3, Number(body.voiceRepeatCount) || 1)),
        active: body.active !== false,
        lastTriggeredDate: String(body.lastTriggeredDate || ''),
        createdAt: Number(body.createdAt) || Date.now(),
      };
      memFreshBatchSchedules = [...memFreshBatchSchedules.filter((s) => s.id !== record.id), record];
      persistFreshBatchSchedulesToDisk(memFreshBatchSchedules);

      if (isDatabaseConfigured()) {
        await executePgWrite('POST /api/db/fresh-batch-schedules', () =>
          db.insert(freshBatchSchedules).values(record).onConflictDoUpdate({
            target: freshBatchSchedules.id,
            set: record,
          })
        );
      }
      broadcastSSE({ type: 'sync', target: 'fresh_batch_schedules', time: Date.now() });
      return res.json(record);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao salvar horário programado de fornada' });
    }
  });

  app.put('/api/db/fresh-batch-schedules/:id', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const patch = req.body || {};
      const current = memFreshBatchSchedules.find((s) => s.id === id);
      if (!current) return res.status(404).json({ error: 'Horário programado não encontrado.' });

      const rawTime = patch.time !== undefined ? String(patch.time).trim() : current.time;
      if (!/^\d{2}:\d{2}$/.test(rawTime)) {
        return res.status(400).json({ error: 'Informe um horário válido no formato HH:MM.' });
      }

      const updated = {
        id: current.id,
        tenantId: 'default',
        label: patch.label !== undefined ? String(patch.label).trim().slice(0, 220) : current.label,
        voiceMessage: patch.voiceMessage !== undefined ? String(patch.voiceMessage || '').trim().slice(0, 300) : (current.voiceMessage || ''),
        time: rawTime,
        daysOfWeek: Array.isArray(patch.daysOfWeek) && patch.daysOfWeek.length > 0
          ? patch.daysOfWeek.map(Number).filter((n: number) => n >= 0 && n <= 6)
          : (Array.isArray(current.daysOfWeek) ? current.daysOfWeek : [0, 1, 2, 3, 4, 5, 6]),
        durationMinutes: patch.durationMinutes !== undefined
          ? Math.max(1, Math.min(120, Number(patch.durationMinutes) || 10))
          : (Number(current.durationMinutes) || 10),
        voiceEnabled: patch.voiceEnabled !== undefined ? Boolean(patch.voiceEnabled) : (current.voiceEnabled !== false),
        voiceRepeatCount: patch.voiceRepeatCount !== undefined
          ? Math.max(1, Math.min(3, Number(patch.voiceRepeatCount) || 1))
          : (Number(current.voiceRepeatCount) || 1),
        active: patch.active !== undefined ? Boolean(patch.active) : (current.active !== false),
        lastTriggeredDate: patch.time !== undefined && patch.time !== current.time ? '' : (current.lastTriggeredDate || ''),
        createdAt: Number(current.createdAt) || Date.now(),
      };

      memFreshBatchSchedules = memFreshBatchSchedules.map((s) => (s.id === id ? updated : s));
      persistFreshBatchSchedulesToDisk(memFreshBatchSchedules);

      if (isDatabaseConfigured()) {
        await executePgWrite('PUT /api/db/fresh-batch-schedules/:id', () =>
          db.insert(freshBatchSchedules).values(updated).onConflictDoUpdate({
            target: freshBatchSchedules.id,
            set: updated,
          })
        );
      }
      broadcastSSE({ type: 'sync', target: 'fresh_batch_schedules', time: Date.now() });
      return res.json(updated);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao atualizar horário programado' });
    }
  });

  app.delete('/api/db/fresh-batch-schedules/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    memFreshBatchSchedules = memFreshBatchSchedules.filter((s) => s.id !== id);
    persistFreshBatchSchedulesToDisk(memFreshBatchSchedules);
    if (isDatabaseConfigured()) {
      try {
        await executePgWrite('DELETE /api/db/fresh-batch-schedules/:id', () =>
          db.delete(freshBatchSchedules).where(eq(freshBatchSchedules.id, id))
        );
      } catch {}
    }
    broadcastSSE({ type: 'sync', target: 'fresh_batch_schedules', time: Date.now() });
    return res.json({ success: true, id });
  });

  app.post('/api/db/fresh-batch-schedules/:id/trigger', (req: Request, res: Response) => {
    const { id } = req.params;
    const sched = memFreshBatchSchedules.find((s) => s.id === id);
    if (!sched) return res.status(404).json({ error: 'Horário programado não encontrado.' });
    const batch = launchFreshBatchNow({
      label: sched.label,
      voiceMessage: sched.voiceMessage,
      durationMinutes: sched.durationMinutes,
      voiceEnabled: sched.voiceEnabled !== false,
      voiceRepeatCount: sched.voiceRepeatCount || 1,
      scheduledId: sched.id,
    });
    return res.json({ success: true, freshBatch: batch });
  });

  app.get('/api/db/fresh-batch-presets', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (isDatabaseConfigured()) {
      try {
        const dbPresets = await withDbRetry(() =>
          db.select().from(freshBatchPresets).orderBy(asc(freshBatchPresets.sortOrder), asc(freshBatchPresets.createdAt))
        );
        if (Array.isArray(dbPresets)) {
          if (dbPresets.length > 0) {
            memFreshBatchPresets = dbPresets;
            freshBatchPresetsInitialized = true;
            persistFreshBatchPresetsToDisk(memFreshBatchPresets, true);
          } else if (!freshBatchPresetsInitialized) {
            memFreshBatchPresets = [...DEFAULT_FRESH_BATCH_PRESETS];
            freshBatchPresetsInitialized = true;
            for (const p of memFreshBatchPresets) {
              await withDbRetry(() => db.insert(freshBatchPresets).values(p).onConflictDoNothing());
            }
            persistFreshBatchPresetsToDisk(memFreshBatchPresets, true);
          } else {
            memFreshBatchPresets = [];
            persistFreshBatchPresetsToDisk(memFreshBatchPresets, true);
          }
        }
      } catch (err: any) {
        console.warn('[DB FreshBatchPresets GET] Erro ao buscar do PostgreSQL:', err?.message || err);
      }
    }
    const sorted = [...memFreshBatchPresets].sort((a, b) => {
      const orderDiff = (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0);
      if (orderDiff !== 0) return orderDiff;
      return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
    });
    return res.json(sorted);
  });

  app.post('/api/db/fresh-batch-presets', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const short = String(body.short || '').trim().slice(0, 80);
      const label = String(body.label || '').trim().slice(0, 300);
      const icon = String(body.icon || '📢').trim().slice(0, 12) || '📢';
      if (!short || !label) {
        return res.status(400).json({ error: 'Informe o nome do botão e a mensagem exata que será falada.' });
      }
      const maxOrder = memFreshBatchPresets.reduce((max, p) => Math.max(max, Number(p.sortOrder) || 0), 0);
      const record = {
        id: String(body.id || `preset_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`),
        tenantId: 'default',
        short,
        label,
        icon,
        sortOrder: body.sortOrder !== undefined ? Number(body.sortOrder) || 0 : maxOrder + 1,
        createdAt: Number(body.createdAt) || Date.now(),
      };
      memFreshBatchPresets = [...memFreshBatchPresets.filter((p) => p.id !== record.id), record];
      freshBatchPresetsInitialized = true;
      persistFreshBatchPresetsToDisk(memFreshBatchPresets);

      if (isDatabaseConfigured()) {
        await executePgWrite('POST /api/db/fresh-batch-presets', () =>
          db.insert(freshBatchPresets).values(record).onConflictDoUpdate({
            target: freshBatchPresets.id,
            set: record,
          })
        );
      }
      broadcastSSE({ type: 'sync', target: 'fresh_batch_presets', time: Date.now() });
      return res.json(record);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao cadastrar botão rápido de anúncio' });
    }
  });

  app.put('/api/db/fresh-batch-presets/:id', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const patch = req.body || {};
      const current = memFreshBatchPresets.find((p) => p.id === id);
      if (!current) return res.status(404).json({ error: 'Botão de anúncio não encontrado.' });

      const short = patch.short !== undefined ? String(patch.short).trim().slice(0, 80) : current.short;
      const label = patch.label !== undefined ? String(patch.label).trim().slice(0, 300) : current.label;
      const icon = patch.icon !== undefined ? (String(patch.icon).trim().slice(0, 12) || '📢') : (current.icon || '📢');
      if (!short || !label) {
        return res.status(400).json({ error: 'Informe o nome do botão e a mensagem exata que será falada.' });
      }

      const updated = {
        id: current.id,
        tenantId: 'default',
        short,
        label,
        icon,
        sortOrder: patch.sortOrder !== undefined ? Number(patch.sortOrder) || 0 : (Number(current.sortOrder) || 0),
        createdAt: Number(current.createdAt) || Date.now(),
      };

      memFreshBatchPresets = memFreshBatchPresets.map((p) => (p.id === id ? updated : p));
      freshBatchPresetsInitialized = true;
      persistFreshBatchPresetsToDisk(memFreshBatchPresets);

      if (isDatabaseConfigured()) {
        await executePgWrite('PUT /api/db/fresh-batch-presets/:id', () =>
          db.insert(freshBatchPresets).values(updated).onConflictDoUpdate({
            target: freshBatchPresets.id,
            set: updated,
          })
        );
      }
      broadcastSSE({ type: 'sync', target: 'fresh_batch_presets', time: Date.now() });
      return res.json(updated);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao atualizar botão rápido de anúncio' });
    }
  });

  app.delete('/api/db/fresh-batch-presets/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    memFreshBatchPresets = memFreshBatchPresets.filter((p) => p.id !== id);
    freshBatchPresetsInitialized = true;
    persistFreshBatchPresetsToDisk(memFreshBatchPresets);
    if (isDatabaseConfigured()) {
      try {
        await executePgWrite('DELETE /api/db/fresh-batch-presets/:id', () =>
          db.delete(freshBatchPresets).where(eq(freshBatchPresets.id, id))
        );
      } catch {}
    }
    broadcastSSE({ type: 'sync', target: 'fresh_batch_presets', time: Date.now() });
    return res.json({ success: true, id });
  });

  app.post('/api/db/fresh-batch-presets/reset-defaults', async (req: Request, res: Response) => {
    try {
      memFreshBatchPresets = [...DEFAULT_FRESH_BATCH_PRESETS];
      freshBatchPresetsInitialized = true;
      persistFreshBatchPresetsToDisk(memFreshBatchPresets);
      if (isDatabaseConfigured()) {
        for (const p of memFreshBatchPresets) {
          await executePgWrite('POST /api/db/fresh-batch-presets/reset-defaults', () =>
            db.insert(freshBatchPresets).values(p).onConflictDoUpdate({
              target: freshBatchPresets.id,
              set: p,
            })
          );
        }
      }
      broadcastSSE({ type: 'sync', target: 'fresh_batch_presets', time: Date.now() });
      return res.json(memFreshBatchPresets);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao restaurar botões padrão' });
    }
  });

  app.get('/api/db/coupons', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const sorted = [...memCoupons].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    return res.json(sorted);
  });

  app.post('/api/db/coupons', async (req: Request, res: Response) => {
    try {
      const data = req.body || {};
      const code = String(data.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
      if (!code || code.length < 2) {
        return res.status(400).json({ error: 'Código do cupom inválido (mínimo 2 caracteres alfanuméricos).' });
      }
      const existing = memCoupons.find(c => String(c.code || '').toUpperCase() === code);
      const record = {
        id: existing ? existing.id : (data.id || `cpn_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`),
        tenantId: 'default',
        code,
        description: String(data.description || '').trim(),
        discountType: data.discountType === 'fixed' ? 'fixed' : 'percent',
        discountValue: Math.max(0.01, parseFloat(data.discountValue) || 10),
        minOrderValue: Math.max(0, parseFloat(data.minOrderValue) || 0),
        isActive: data.isActive !== false,
        usageCount: existing ? (Number(existing.usageCount) || 0) : (Number(data.usageCount) || 0),
        createdAt: existing ? (Number(existing.createdAt) || Date.now()) : Date.now(),
      };
      memCoupons = [record, ...memCoupons.filter(c => c.id !== record.id)];
      persistCouponsToDisk(memCoupons);

      if (isDatabaseConfigured()) {
        try {
          await withDbRetry(() => db.insert(coupons).values(record).onConflictDoUpdate({
            target: coupons.id,
            set: record
          }));
        } catch (dbErr) {
          console.warn('[DB Coupons] Erro ao salvar cupom no PostgreSQL:', dbErr);
        }
      }
      broadcastSSE({ type: 'sync', target: 'coupons', time: Date.now() });
      return res.json(record);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao criar cupom' });
    }
  });

  app.put('/api/db/coupons/:id', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const patch = req.body || {};
      const current = memCoupons.find(c => c.id === id);
      if (!current) return res.status(404).json({ error: 'Cupom não encontrado' });
      const updated = {
        id: current.id,
        tenantId: current.tenantId || 'default',
        code: patch.code ? String(patch.code).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') : current.code,
        description: patch.description !== undefined ? String(patch.description || '') : (current.description || ''),
        discountType: patch.discountType ? (patch.discountType === 'fixed' ? 'fixed' : 'percent') : current.discountType,
        discountValue: patch.discountValue !== undefined ? Math.max(0.01, parseFloat(patch.discountValue) || current.discountValue) : current.discountValue,
        minOrderValue: patch.minOrderValue !== undefined ? Math.max(0, parseFloat(patch.minOrderValue) || 0) : (current.minOrderValue || 0),
        isActive: patch.isActive !== undefined ? Boolean(patch.isActive) : (current.isActive ?? true),
        usageCount: patch.usageCount !== undefined ? (parseInt(patch.usageCount, 10) || 0) : (current.usageCount || 0),
        createdAt: current.createdAt || Date.now(),
      };
      memCoupons = memCoupons.map(c => c.id === id ? updated : c);
      persistCouponsToDisk(memCoupons);

      if (isDatabaseConfigured()) {
        try {
          await executePgWrite('PUT /api/db/coupons/:id', () =>
            db.insert(coupons).values(updated).onConflictDoUpdate({
              target: coupons.id,
              set: updated,
            })
          );
        } catch (dbErr) {
          console.warn('[DB Coupons] Erro ao atualizar cupom no PostgreSQL:', dbErr);
        }
      }
      broadcastSSE({ type: 'sync', target: 'coupons', time: Date.now() });
      return res.json(updated);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao atualizar cupom' });
    }
  });

  app.delete('/api/db/coupons/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    memCoupons = memCoupons.filter(c => c.id !== id);
    persistCouponsToDisk(memCoupons);
    if (isDatabaseConfigured()) {
      try {
        await withDbRetry(() => db.delete(coupons).where(eq(coupons.id, id)));
      } catch (dbErr) {}
    }
    broadcastSSE({ type: 'sync', target: 'coupons', time: Date.now() });
    return res.json({ success: true, id });
  });

  app.post('/api/db/coupons/validate', (req: Request, res: Response) => {
    const { code, subtotal } = req.body || {};
    const cleanCode = String(code || '').trim().toUpperCase();
    const orderSub = Math.max(0, parseFloat(subtotal) || 0);
    if (!cleanCode) {
      return res.json({ valid: false, message: 'Informe um código de cupom.' });
    }
    const coupon = memCoupons.find(c => String(c.code || '').trim().toUpperCase() === cleanCode);
    if (!coupon) {
      return res.json({ valid: false, message: 'Cupom não encontrado.' });
    }
    if (!coupon.isActive) {
      return res.json({ valid: false, message: 'Este cupom está inativo no momento.' });
    }
    const minVal = Number(coupon.minOrderValue) || 0;
    if (orderSub < minVal) {
      return res.json({
        valid: false,
        message: `Pedido mínimo de R$ ${minVal.toFixed(2).replace('.', ',')} para usar este cupom.`
      });
    }
    const rawDiscount = coupon.discountType === 'fixed'
      ? Number(coupon.discountValue)
      : (orderSub * (Number(coupon.discountValue) || 0)) / 100;
    const discountAmount = Math.min(orderSub, Math.round(rawDiscount * 100) / 100);
    return res.json({
      valid: true,
      coupon,
      discountAmount,
      message: `Cupom ${coupon.code} aplicado!`
    });
  });

  // ============================================================================
  // OPÇÃO 2: CHAMADOS DE MESA & CONTA CONSOLIDADA DA MESA
  // ============================================================================
  const getOpenOrdersForTable = (tableNumber: string | number) => {
    const normTable = String(tableNumber || '').trim();
    const cutoff = Date.now() - 18 * 60 * 60 * 1000; // Últimas 18h para evitar tabs antigas
    return memOrders.filter(o => {
      if (!o) return false;
      const oTable = String(o.tableNumber || '').trim();
      if (!oTable || oTable !== normTable) return false;
      if (o.type === 'delivery' || o.deliveryType === 'delivery') return false;
      if (o.status === 'cancelled') return false;
      if (o.deliveryStatus === 'bill_closed') return false;
      const created = Number(o.createdAt) || 0;
      return created >= cutoff;
    });
  };

  app.get('/api/db/tables/:tableNumber/open-bill', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const { tableNumber } = req.params;
    const openOrders = getOpenOrdersForTable(tableNumber);
    const subtotal = openOrders.reduce((sum, o) => sum + (Number(o.total) || 0), 0);
    return res.json({
      tableNumber: String(tableNumber),
      orders: openOrders,
      ordersCount: openOrders.length,
      subtotal: Math.round(subtotal * 100) / 100
    });
  });

  app.post('/api/db/tables/:tableNumber/close-bill', async (req: Request, res: Response) => {
    try {
      const { tableNumber } = req.params;
      const normTable = String(tableNumber || '').trim();
      const openOrders = getOpenOrdersForTable(normTable);
      const openIds = new Set(openOrders.map(o => o.id));
      const totalClosed = Math.round(openOrders.reduce((sum, o) => sum + (Number(o.total) || 0), 0) * 100) / 100;
      const now = Date.now();

      if (openIds.size > 0) {
        memOrders = memOrders.map(o => openIds.has(o.id) ? { ...o, deliveryStatus: 'bill_closed', deliveryCompletedAt: o.deliveryCompletedAt || now } : o);
        persistOrdersToDisk(memOrders);
        if (isDatabaseConfigured()) {
          for (const ordId of openIds) {
            db.update(orders).set({ deliveryStatus: 'bill_closed', deliveryCompletedAt: now }).where(eq(orders.id, ordId)).catch(() => {});
          }
        }
      }

      // Resolve chamados pendentes da mesa
      const resolvedCallIds: string[] = [];
      memTableCalls = memTableCalls.map(c => {
        if (String(c.tableNumber).trim() === normTable && c.status === 'pending') {
          resolvedCallIds.push(c.id);
          return { ...c, status: 'resolved', resolvedAt: now };
        }
        return c;
      });
      if (resolvedCallIds.length > 0) {
        persistTableCallsToDisk(memTableCalls);
        if (isDatabaseConfigured()) {
          for (const cid of resolvedCallIds) {
            db.update(tableCalls).set({ status: 'resolved', resolvedAt: now }).where(eq(tableCalls.id, cid)).catch(() => {});
          }
        }
      }

      // Libera status da mesa para 'available'
      let freedTableId: string | null = null;
      memTables = memTables.map(t => {
        if (String(t.number) === normTable) {
          freedTableId = t.id;
          return { ...t, status: 'available' };
        }
        return t;
      });
      if (freedTableId) {
        persistTablesToDisk(memTables);
        if (isDatabaseConfigured()) {
          db.update(restaurantTables).set({ status: 'available' }).where(eq(restaurantTables.id, freedTableId)).catch(() => {});
        }
      }

      broadcastSSE({ type: 'sync', target: 'orders', action: 'table_bill_closed', tableNumber: normTable, time: now });
      broadcastSSE({ type: 'sync', target: 'table_calls', tableNumber: normTable, time: now });
      onUpdate?.('orders');

      return res.json({
        success: true,
        tableNumber: normTable,
        closedOrdersCount: openIds.size,
        totalClosed
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Erro ao fechar conta da mesa' });
    }
  });

  app.get('/api/db/table-calls', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const statusFilter = req.query.status ? String(req.query.status) : null;
    const list = statusFilter
      ? memTableCalls.filter(c => c.status === statusFilter)
      : memTableCalls;
    return res.json([...list].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)));
  });

  app.post('/api/db/table-calls', async (req: Request, res: Response) => {
    try {
      const data = req.body || {};
      const tableNum = String(data.tableNumber || '').trim();
      if (!tableNum) {
        return res.status(400).json({ error: 'Número da mesa é obrigatório.' });
      }
      const openOrders = getOpenOrdersForTable(tableNum);
      const computedBill = Math.round(openOrders.reduce((sum, o) => sum + (Number(o.total) || 0), 0) * 100) / 100;
      const now = Date.now();
      const record = {
        id: `tcall_${now}_${Math.random().toString(36).substring(2, 6)}`,
        tenantId: 'default',
        tableNumber: tableNum,
        callType: data.callType === 'bill' ? 'bill' : 'attendant',
        paymentPreference: String(data.paymentPreference || '').trim(),
        note: String(data.note || '').trim().slice(0, 240),
        billTotal: data.billTotal !== undefined ? (parseFloat(data.billTotal) || computedBill) : computedBill,
        splitCount: Math.max(1, Math.min(30, parseInt(data.splitCount, 10) || 1)),
        status: 'pending',
        createdAt: now,
        resolvedAt: null,
      };
      memTableCalls = [record, ...memTableCalls.slice(0, 199)];
      persistTableCallsToDisk(memTableCalls);

      if (isDatabaseConfigured()) {
        try {
          await withDbRetry(() => db.insert(tableCalls).values(record));
        } catch (dbErr) {
          console.warn('[DB TableCalls] Erro ao salvar chamado no PostgreSQL:', dbErr);
        }
      }

      broadcastSSE({ type: 'sync', target: 'table_calls', call: record, time: now });
      return res.json({ success: true, call: record });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao registrar chamado de mesa' });
    }
  });

  app.patch('/api/db/table-calls/:id', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const status = req.body?.status === 'pending' ? 'pending' : 'resolved';
      const now = Date.now();
      const existing = memTableCalls.find(c => c.id === id);
      if (!existing) return res.status(404).json({ error: 'Chamado não encontrado' });
      const updated = {
        ...existing,
        status,
        resolvedAt: status === 'resolved' ? now : null
      };
      memTableCalls = memTableCalls.map(c => c.id === id ? updated : c);
      persistTableCallsToDisk(memTableCalls);
      if (isDatabaseConfigured()) {
        try {
          await withDbRetry(() => db.update(tableCalls).set({ status, resolvedAt: updated.resolvedAt }).where(eq(tableCalls.id, id)));
        } catch (dbErr) {}
      }
      broadcastSSE({ type: 'sync', target: 'table_calls', call: updated, time: now });
      return res.json({ success: true, call: updated });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao atualizar chamado' });
    }
  });

  app.put('/api/db/orders/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    const data = { ...req.body };

    // Sincronizar deliveryStatus automaticamente conforme o status do pedido para pedidos de delivery
    if (data.status) {
      if (data.status === 'out_for_delivery') {
        data.deliveryStatus = data.deliveryStatus || 'in_transit';
        if (!data.deliveryAcceptedAt) data.deliveryAcceptedAt = Date.now();
      } else if (data.status === 'completed') {
        data.deliveryStatus = data.deliveryStatus || 'delivered';
        if (!data.deliveryCompletedAt) data.deliveryCompletedAt = Date.now();
      } else if (data.status === 'ready_for_delivery') {
        if (!data.deliveryStatus || data.deliveryStatus === 'pending') {
          data.deliveryStatus = 'ready';
        }
      } else if (data.status === 'cancelled') {
        data.deliveryStatus = 'cancelled';
      }
    }

    const existingOrder = memOrders.find(o => o.id === id) || {};
    const mergedOrder = { ...existingOrder, ...data, id };
    if (mergedOrder.items) {
      mergedOrder.items = sanitizeOrderItems(mergedOrder.items);
    }

    const existsOrderInMem = memOrders.some(o => o.id === id);
    memOrders = existsOrderInMem
      ? memOrders.map(o => o.id === id ? mergedOrder : o)
      : [mergedOrder, ...memOrders];
    persistOrdersToDisk(memOrders);

    if (data.status === 'ready' || data.status === 'ready_for_pickup') {
      const orderData = mergedOrder;
      latestTvCall = {
        id: `call_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        orderId: id,
        orderNumber: String(id).slice(-4).padStart(4, '0'),
        customerName: orderData.customerName || 'Cliente',
        type: orderData.type || 'balcao',
        tableOrDesk: orderData.table || orderData.tableNumber || '',
        calledAt: Date.now()
      };
    }

    broadcastSSE({
      type: 'sync',
      target: 'orders',
      action: 'status_updated',
      orderId: id,
      status: data.status,
      deliveryStatus: data.deliveryStatus,
      time: Date.now()
    });

    if (isDatabaseConfigured()) {
      try {
        const dbOrderPayload = formatOrderForDb(mergedOrder);
        const result = await executePgWrite('PUT /api/db/orders/:id', () =>
          db.insert(orders).values(dbOrderPayload).onConflictDoUpdate({
            target: orders.id,
            set: dbOrderPayload
          }).returning()
        );
        onUpdate?.('orders');
        return res.json(result[0] || mergedOrder);
      } catch (error: any) {
        console.error('[DB Order PUT Error]:', error?.message || error);
        onUpdate?.('orders');
        return res.json(mergedOrder);
      }
    }
    onUpdate?.('orders');
    res.json(mergedOrder);
  });

  app.delete('/api/db/orders', async (req: Request, res: Response) => {
    memOrders = [];
    persistOrdersToDisk(memOrders);
    broadcastSSE({ type: 'sync', target: 'orders', action: 'clear_all', time: Date.now() });

    if (isDatabaseConfigured()) {
      try {
        await db.delete(orders);
      } catch (error: any) {
        console.warn('Erro ao limpar todos os pedidos no DB:', error);
      }
    }
    onUpdate?.('orders');
    res.json({ success: true, message: 'Todos os pedidos foram zerados com sucesso.' });
  });

  app.delete('/api/db/orders/:id', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const targetId = String(id).trim();
      console.log(`[API] DELETE order requested: "${targetId}"`);
      
      const beforeCount = memOrders.length;
      memOrders = memOrders.filter(o => String(o.id).trim() !== targetId);
      const afterCount = memOrders.length;
      
      console.log(`[API] memOrders count: ${beforeCount} -> ${afterCount}`);
      persistOrdersToDisk(memOrders);

      broadcastSSE({ type: 'sync', target: 'orders', orderId: targetId, action: 'delete', time: Date.now() });

      if (isDatabaseConfigured()) {
        try {
          const deleted = await withDbRetry(() => db.delete(orders).where(eq(orders.id, targetId)).returning());
          console.log(`[API] DB delete result:`, deleted);
        } catch (error: any) {
          console.error(`[API] DB delete error:`, error?.message || error);
        }
      }
      onUpdate?.('orders');
      res.json({ success: true, id: targetId });
    } catch (err: any) {
      console.error(`[API] Global delete error:`, err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // Store Info (ETag / 304 cached)
  app.get('/api/db/store-info', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    const etag = `W/"store-${storeInfoVersion}"`;
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    res.json(sanitizeStoreInfoPrinters(memStoreInfo));
  });

  app.put('/api/db/store-info', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const sanitized: any = { id: 'default' };

      if (body.name !== undefined) sanitized.name = String(body.name);
      if (body.themeColor !== undefined) sanitized.themeColor = String(body.themeColor);
      if (body.addButtonColor !== undefined) sanitized.addButtonColor = String(body.addButtonColor);
      if (body.iconColor !== undefined) sanitized.iconColor = String(body.iconColor);
      if (body.headerPhrase !== undefined) sanitized.headerPhrase = String(body.headerPhrase);
      if (body.logoUrl !== undefined && body.logoUrl !== null) {
        const strLogo = String(body.logoUrl).trim();
        // Do not let empty string or default overwrite an already uploaded logo unless explicitly intended
        if (strLogo && strLogo !== '') {
          sanitized.logoUrl = strLogo;
        } else if (memStoreInfo.logoUrl) {
          sanitized.logoUrl = memStoreInfo.logoUrl;
        }
      }
      if (body.address !== undefined) sanitized.address = String(body.address);
      if (body.hours !== undefined) sanitized.hours = String(body.hours);
      if (body.instagram !== undefined) sanitized.instagram = String(body.instagram);
      if (body.whatsapp !== undefined) sanitized.whatsapp = String(body.whatsapp);
      if (body.categoryTitleColor !== undefined) sanitized.categoryTitleColor = String(body.categoryTitleColor);
      if (body.deliveryEnabled !== undefined) sanitized.deliveryEnabled = Boolean(body.deliveryEnabled);
      if (body.deliveryMarkupPercent !== undefined) {
        const parsedPct = Number(String(body.deliveryMarkupPercent).replace(',', '.'));
        sanitized.deliveryMarkupPercent = Number.isFinite(parsedPct) && parsedPct >= 0
          ? Math.min(500, Math.round(parsedPct * 100) / 100)
          : 0;
      }
      if (body.deliveryScheduleEnabled !== undefined) sanitized.deliveryScheduleEnabled = Boolean(body.deliveryScheduleEnabled);
      if (body.deliveryScheduleSlots !== undefined) {
        sanitized.deliveryScheduleSlots = typeof body.deliveryScheduleSlots === 'string'
          ? body.deliveryScheduleSlots
          : JSON.stringify(body.deliveryScheduleSlots);
      }
      if (body.inStoreEnabled !== undefined) sanitized.inStoreEnabled = Boolean(body.inStoreEnabled);
      if (body.kioskEnabled !== undefined) sanitized.kioskEnabled = Boolean(body.kioskEnabled);
      if (body.requireQrCodeForOrdering !== undefined) sanitized.requireQrCodeForOrdering = Boolean(body.requireQrCodeForOrdering);
      if (body.isOpen !== undefined) sanitized.isOpen = Boolean(body.isOpen);
      if (body.ntfyTopic !== undefined) sanitized.ntfyTopic = String(body.ntfyTopic);
      if (body.ntfyEnabled !== undefined) sanitized.ntfyEnabled = Boolean(body.ntfyEnabled);
      if (body.tvTickerText !== undefined) sanitized.tvTickerText = String(body.tvTickerText);
      if (body.tvMode !== undefined) sanitized.tvMode = String(body.tvMode);
      if (body.tvSoundEnabled !== undefined) sanitized.tvSoundEnabled = Boolean(body.tvSoundEnabled);
      if (body.tvShowClock !== undefined) sanitized.tvShowClock = Boolean(body.tvShowClock);
      if (body.tvShowCaptions !== undefined) sanitized.tvShowCaptions = Boolean(body.tvShowCaptions);
      if (body.isMaintenance !== undefined) sanitized.isMaintenance = Boolean(body.isMaintenance);
      if (body.maintenanceMessage !== undefined) sanitized.maintenanceMessage = String(body.maintenanceMessage);
      if (body.weeklySchedule !== undefined) {
        sanitized.weeklySchedule = typeof body.weeklySchedule === 'string'
          ? body.weeklySchedule
          : JSON.stringify(body.weeklySchedule);
      }
      if (body.autoOpenClose !== undefined) sanitized.autoOpenClose = Boolean(body.autoOpenClose);
      if (body.forceOpen !== undefined) sanitized.forceOpen = Boolean(body.forceOpen);
      if (body.closedMessage !== undefined) sanitized.closedMessage = String(body.closedMessage);
      if (body.aiAgentEnabled !== undefined) sanitized.aiAgentEnabled = Boolean(body.aiAgentEnabled);
      if (body.aiAgentName !== undefined) sanitized.aiAgentName = String(body.aiAgentName);
      if (body.aiAgentTone !== undefined) sanitized.aiAgentTone = String(body.aiAgentTone);
      if (body.aiAgentCustomPrompt !== undefined) sanitized.aiAgentCustomPrompt = String(body.aiAgentCustomPrompt);
      if (body.aiAgentWhatsAppPhone !== undefined) sanitized.aiAgentWhatsAppPhone = String(body.aiAgentWhatsAppPhone);
      if (body.aiAgentWhatsAppDefaultMessage !== undefined) sanitized.aiAgentWhatsAppDefaultMessage = String(body.aiAgentWhatsAppDefaultMessage);
      if (body.aiAgentTrainingExamples !== undefined) {
        sanitized.aiAgentTrainingExamples = typeof body.aiAgentTrainingExamples === 'string'
          ? body.aiAgentTrainingExamples
          : JSON.stringify(body.aiAgentTrainingExamples);
      }
      if (body.aiAgentKnowledgeBase !== undefined) sanitized.aiAgentKnowledgeBase = String(body.aiAgentKnowledgeBase);
      if (body.aiAgentForbiddenPhrases !== undefined) sanitized.aiAgentForbiddenPhrases = String(body.aiAgentForbiddenPhrases);
      if (body.aiAgentCreativity !== undefined) sanitized.aiAgentCreativity = Number(body.aiAgentCreativity) || 0.65;
      if (body.aiAgentAntiRepeat !== undefined) sanitized.aiAgentAntiRepeat = Boolean(body.aiAgentAntiRepeat);
      if (body.preferredPrinterName !== undefined) sanitized.preferredPrinterName = String(body.preferredPrinterName);
      if (body.caixaPrinterName !== undefined) sanitized.caixaPrinterName = String(body.caixaPrinterName);
      if (body.autoPrintOrdersOnCaixa !== undefined) sanitized.autoPrintOrdersOnCaixa = Boolean(body.autoPrintOrdersOnCaixa);
      if (body.printerConnectionType !== undefined) sanitized.printerConnectionType = String(body.printerConnectionType);
      if (body.networkPrinterIp !== undefined) sanitized.networkPrinterIp = String(body.networkPrinterIp);
      if (body.networkPrinterPort !== undefined) sanitized.networkPrinterPort = Number(body.networkPrinterPort) || 9100;
      if (body.printerCutMode !== undefined) sanitized.printerCutMode = String(body.printerCutMode);
      if (body.printerCopies !== undefined) sanitized.printerCopies = Number(body.printerCopies) || 2;
      if (body.totemPrinterCutMode !== undefined) sanitized.totemPrinterCutMode = String(body.totemPrinterCutMode);
      if (body.totemPrinterCopies !== undefined) sanitized.totemPrinterCopies = Number(body.totemPrinterCopies) || 2;
      if (body.totemPrinterBottomSpaceCm !== undefined) sanitized.totemPrinterBottomSpaceCm = Number(body.totemPrinterBottomSpaceCm) || 2.5;
      if (body.windowsPrinterCutMode !== undefined) sanitized.windowsPrinterCutMode = String(body.windowsPrinterCutMode);
      if (body.windowsPrinterCopies !== undefined) sanitized.windowsPrinterCopies = Number(body.windowsPrinterCopies) || 2;
      if (body.windowsPrinterBottomSpaceCm !== undefined) sanitized.windowsPrinterBottomSpaceCm = Number(body.windowsPrinterBottomSpaceCm) || 6.0;
      if (body.configuredPrinters !== undefined) {
        sanitized.configuredPrinters = typeof body.configuredPrinters === 'string'
          ? body.configuredPrinters
          : JSON.stringify(body.configuredPrinters);
      }
      if (body.tvSelectedCategories !== undefined) {
        sanitized.tvSelectedCategories = typeof body.tvSelectedCategories === 'string'
          ? body.tvSelectedCategories
          : JSON.stringify(body.tvSelectedCategories);
      }
      if (body.mercadoPagoEnabled !== undefined || body.onlinePaymentEnabled !== undefined) {
        const onlineVal = body.onlinePaymentEnabled !== undefined
          ? Boolean(body.onlinePaymentEnabled)
          : Boolean(body.mercadoPagoEnabled);
        sanitized.mercadoPagoEnabled = onlineVal;
        sanitized.onlinePaymentEnabled = onlineVal;
      }
      if (body.onlinePaymentOperator !== undefined) sanitized.onlinePaymentOperator = String(body.onlinePaymentOperator);
      if (body.onlinePaymentPublicKey !== undefined) sanitized.onlinePaymentPublicKey = String(body.onlinePaymentPublicKey);
      if (body.onlinePaymentSecretKey !== undefined) sanitized.onlinePaymentSecretKey = String(body.onlinePaymentSecretKey);
      if (body.mercadoPagoAccessToken !== undefined) sanitized.mercadoPagoAccessToken = String(body.mercadoPagoAccessToken);
      if (body.mercadoPagoPublicKey !== undefined) sanitized.mercadoPagoPublicKey = String(body.mercadoPagoPublicKey);
      if (body.mercadoPagoPixKey !== undefined) sanitized.mercadoPagoPixKey = String(body.mercadoPagoPixKey);
      if (body.deliveryEstimatedTimeMin !== undefined) sanitized.deliveryEstimatedTimeMin = Number(body.deliveryEstimatedTimeMin) || 35;
      if (body.deliveryEstimatedTimeMax !== undefined) sanitized.deliveryEstimatedTimeMax = Number(body.deliveryEstimatedTimeMax) || 50;
      if (body.showProductDescriptions !== undefined) sanitized.showProductDescriptions = Boolean(body.showProductDescriptions);
      if (body.padraoTablesEnabled !== undefined) sanitized.padraoTablesEnabled = Boolean(body.padraoTablesEnabled);

      // Preserve existing memory properties if not explicitly provided
      memStoreInfo = { ...memStoreInfo, ...sanitized };
      persistStoreInfoToDisk(memStoreInfo);

      if (isDatabaseConfigured()) {
        try {
          let currentDbRow = {};
          try {
            const list = await withDbRetry(() => db.select().from(storeInfo).where(eq(storeInfo.id, 'default')));
            if (list.length > 0) currentDbRow = list[0];
          } catch (e: any) {
            console.warn('[DB] Select prévio em store_info:', e?.message);
          }

          const fullRecordToPersist = { ...DEFAULT_STORE_INFO, ...currentDbRow, ...memStoreInfo, ...sanitized, id: 'default', tenantId: 'default' };
          memStoreInfo = fullRecordToPersist;
          persistStoreInfoToDisk(memStoreInfo);

          const validStoreKeys = new Set(Object.keys(storeInfo));
          const cleanStorePayload: any = {};
          for (const k of Object.keys(fullRecordToPersist)) {
            if (validStoreKeys.has(k)) {
              cleanStorePayload[k] = fullRecordToPersist[k];
            }
          }

          await executePgWrite('PUT /api/db/store-info', () =>
            db.insert(storeInfo)
              .values(cleanStorePayload)
              .onConflictDoUpdate({
                target: storeInfo.id,
                set: cleanStorePayload
              })
          );
          console.log('[DB] store_info salvo com sucesso no PostgreSQL!');

          onUpdate?.('tv');
          return res.json(memStoreInfo);
        } catch (dbErr: any) {
          console.error('Database update error for storeInfo:', dbErr);
          return res.status(500).json({ error: 'Falha ao salvar configurações no PostgreSQL', details: dbErr?.message });
        }
      }
      onUpdate?.('tv');
      return res.json(memStoreInfo);
    } catch (error: any) {
      console.error('Error in PUT /api/db/store-info:', error);
      return res.status(500).json({ error: error.message || 'Erro ao atualizar dados' });
    }
  });

  // Diagnostic DB connection endpoint
  app.get('/api/db-status', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const configured = isDatabaseConfigured();
    let connected = false;
    let dbHost = 'Nenhum (Modo Local/Memória)';
    let error: string | null = null;

    if (configured) {
      try {
        const testRes = await testDatabaseConnection();
        connected = testRes.ok;
        if (testRes.host) dbHost = testRes.host;
        if (testRes.error) error = testRes.error;
      } catch (err: any) {
        connected = false;
        error = err?.message || String(err);
      }
    }

    const salesSummary = computeSalesSummary(memOrders);

    res.json({
      configured,
      connected,
      dbHost,
      error,
      mode: connected ? 'postgresql' : (configured ? 'postgresql_error' : 'memory_fallback'),
      hydrationStatus,
      dbWriteStats,
      counts: {
        products: memProducts.length,
        categories: memCategories.length,
        orders: memOrders.length,
        customers: memCustomers.length,
        tables: memTables.length,
        tvMedia: memTvMedia.length,
        totemBackups: memTotemBackups.length,
      },
      salesSummary: {
        today: salesSummary.today,
        accumulated: salesSummary.accumulated,
      },
      storeName: memStoreInfo?.name || DEFAULT_STORE_INFO.name,
      serverTime: new Date().toISOString()
    });
  });

  // Dynamic App Icon endpoint (serves the exact store logo as real PNG/image for PWA and favicon)
  app.get(['/api/app-icon.png', '/api/app-icon', '/app-icon.png'], (req: Request, res: Response) => {
    try {
      const currentLogo = memStoreInfo?.logoUrl || DEFAULT_STORE_INFO.logoUrl;
      if (currentLogo && currentLogo.startsWith('data:image/')) {
        const matches = currentLogo.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
        if (matches) {
          const mimeType = matches[1] === 'svg+xml' ? 'image/svg+xml' : `image/${matches[1]}`;
          const buffer = Buffer.from(matches[2], 'base64');
          res.setHeader('Content-Type', mimeType);
          res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=43200');
          return res.send(buffer);
        }
      }
      
      // External URL redirect or fallback
      if (currentLogo && currentLogo.startsWith('http')) {
        return res.redirect(currentLogo);
      }
      
      const cleanPath = (currentLogo || 'logo.svg').replace(/^\//, '');
      const localFile = path.join(process.cwd(), 'public', cleanPath);
      if (fs.existsSync(localFile)) {
        res.setHeader('Cache-Control', 'public, max-age=86400');
        if (cleanPath.endsWith('.svg')) res.setHeader('Content-Type', 'image/svg+xml');
        if (cleanPath.endsWith('.png')) res.setHeader('Content-Type', 'image/png');
        return res.sendFile(localFile);
      }
      return res.sendFile(path.join(process.cwd(), 'public', 'logo.svg'));
    } catch (err) {
      return res.sendFile(path.join(process.cwd(), 'public', 'logo.svg'));
    }
  });

  // Auth
  app.post('/api/auth/login', async (req: Request, res: Response) => {
    try {
      const { email, password } = req.body;
      if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required' });
      }

      const emailClean = email.trim().toLowerCase();
      let user = memUsers.find(u => u.email?.toLowerCase() === emailClean);

      if (isDatabaseConfigured()) {
        try {
          const dbUsers = await db.select().from(users).where(eq(users.email, emailClean));
          if (dbUsers.length > 0) {
            user = dbUsers[0];
          }
        } catch (_) {}
      }

      if (!user) {
        return res.status(401).json({ error: 'User not found' });
      }

      if (user.password !== password) {
        return res.status(401).json({ error: 'Invalid password' });
      }

      res.json({ 
        success: true, 
        user: {
          id: user.id,
          uid: user.uid,
          name: user.name,
          email: user.email,
          role: user.role
        }
      });
    } catch (error: any) {
      res.status(500).json({ error: 'Login failed', details: error.message });
    }
  });

  // Users
  const syncUsersIdSequence = async () => {
    try {
      await pool.query(`SELECT setval(pg_get_serial_sequence('users', 'id'), COALESCE((SELECT MAX(id) FROM users), 1), true);`);
    } catch (_) {}
  };

  app.get('/api/db/users', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (!isDatabaseConfigured()) {
      return res.json(memUsers);
    }
    try {
      let list = await withDbRetry(() => db.select().from(users).orderBy(asc(users.id)));
      if (list.length === 0) {
        for (const admin of DEFAULT_USERS) {
          await db.insert(users).values({
            tenantId: 'default',
            uid: admin.uid,
            email: admin.email.trim().toLowerCase(),
            name: admin.name,
            role: admin.role,
            password: admin.password,
          }).onConflictDoNothing();
        }
        await syncUsersIdSequence();
        list = await withDbRetry(() => db.select().from(users).orderBy(asc(users.id)));
      }
      memUsers = list;
      persistUsersToDisk(memUsers, true);
      return res.json(list);
    } catch (error: any) {
      console.warn('[DB Users GET] Fallback para memória:', error?.message || error);
      return res.json(memUsers);
    }
  });

  app.post('/api/db/users', async (req: Request, res: Response) => {
    const data = { ...req.body };
    const emailClean = (data.email || '').trim().toLowerCase();
    if (!emailClean) {
      return res.status(400).json({ error: 'Email é obrigatório' });
    }

    const uid = String(
      data.uid ||
      (data.id && isNaN(Number(data.id)) ? String(data.id) : null) ||
      `user_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
    );

    const userData = {
      tenantId: 'default',
      uid,
      email: emailClean,
      name: String(data.name || emailClean.split('@')[0]).trim(),
      role: String(data.role || 'padrao').trim(),
      password: String(data.password || '123456'),
    };

    if (isDatabaseConfigured()) {
      try {
        await syncUsersIdSequence();
        const existing = await withDbRetry(() =>
          db.select().from(users).where(sql`LOWER(${users.email}) = ${emailClean}`)
        );
        let savedRow: any = null;

        if (existing.length > 0) {
          const updatePayload: any = {
            name: userData.name,
            role: userData.role,
            email: emailClean,
          };
          if (data.password) {
            updatePayload.password = String(data.password);
          }
          const updated = await executePgWrite('POST /api/db/users (update existing)', () =>
            db.update(users).set(updatePayload).where(eq(users.id, existing[0].id)).returning()
          );
          savedRow = updated[0] || { ...existing[0], ...updatePayload };
        } else {
          try {
            const result = await executePgWrite('POST /api/db/users (insert)', () =>
              db.insert(users).values(userData).returning()
            );
            savedRow = result[0];
          } catch (insertErr: any) {
            // Se houve colisão de sequence (users_pkey), ressincroniza e tenta novamente
            await syncUsersIdSequence();
            const retryUid = `user_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
            const result = await executePgWrite('POST /api/db/users (insert retry)', () =>
              db.insert(users).values({ ...userData, uid: retryUid }).returning()
            );
            savedRow = result[0];
          }
        }

        if (!savedRow) {
          return res.status(500).json({ error: 'Não foi possível confirmar a gravação do usuário no banco de dados.' });
        }

        const refreshed = await withDbRetry(() => db.select().from(users).orderBy(asc(users.id))).catch(() => null);
        if (Array.isArray(refreshed) && refreshed.length > 0) {
          memUsers = refreshed;
        } else {
          memUsers = [
            ...memUsers.filter(u => (u.email || '').toLowerCase() !== emailClean && u.uid !== savedRow.uid && String(u.id) !== String(savedRow.id)),
            savedRow,
          ];
        }
        persistUsersToDisk(memUsers);
        broadcastSSE({ type: 'sync', target: 'users', time: Date.now() });
        return res.json(savedRow);
      } catch (error: any) {
        console.error('[DB Users POST] Falha ao cadastrar usuário no PostgreSQL:', error?.message || error);
        return res.status(500).json({ error: `Erro ao cadastrar usuário no banco de dados: ${error?.message || 'Falha interna'}` });
      }
    }

    const localRecord = { id: Date.now(), ...userData };
    memUsers = [...memUsers.filter(u => (u.email || '').toLowerCase() !== emailClean && u.uid !== uid), localRecord];
    persistUsersToDisk(memUsers);
    broadcastSSE({ type: 'sync', target: 'users', time: Date.now() });
    return res.json(localRecord);
  });

  app.put('/api/db/users/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    const raw = { ...req.body };
    const data: any = {};
    if (raw.name !== undefined) data.name = String(raw.name).trim();
    if (raw.email !== undefined) data.email = String(raw.email).trim().toLowerCase();
    if (raw.role !== undefined) data.role = String(raw.role).trim();
    if (raw.password !== undefined && String(raw.password).length > 0) data.password = String(raw.password);

    if (isDatabaseConfigured()) {
      try {
        let result: any[] = [];
        if (/^\d+$/.test(String(id))) {
          result = await executePgWrite('PUT /api/db/users/:id', () =>
            db.update(users).set(data).where(eq(users.id, Number(id))).returning()
          );
        } else {
          result = await executePgWrite('PUT /api/db/users/:id (uid)', () =>
            db.update(users).set(data).where(eq(users.uid, String(id))).returning()
          );
        }
        const savedRow = result[0] || { id, ...data };
        memUsers = memUsers.map(u => (String(u.id) === String(id) || u.uid === id) ? { ...u, ...savedRow } : u);
        persistUsersToDisk(memUsers);
        broadcastSSE({ type: 'sync', target: 'users', time: Date.now() });
        return res.json(savedRow);
      } catch (error: any) {
        console.error('[DB Users PUT] Erro ao atualizar usuário:', error?.message || error);
        return res.status(500).json({ error: `Erro ao atualizar usuário: ${error?.message || 'Falha interna'}` });
      }
    }

    memUsers = memUsers.map(u => (String(u.id) === String(id) || u.uid === id) ? { ...u, ...data } : u);
    persistUsersToDisk(memUsers);
    broadcastSSE({ type: 'sync', target: 'users', time: Date.now() });
    return res.json({ id, ...data });
  });

  app.delete('/api/db/users/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    if (isDatabaseConfigured()) {
      try {
        if (/^\d+$/.test(String(id))) {
          await executePgWrite('DELETE /api/db/users/:id', () =>
            db.delete(users).where(eq(users.id, Number(id)))
          );
        } else {
          await executePgWrite('DELETE /api/db/users/:id (uid)', () =>
            db.delete(users).where(eq(users.uid, String(id)))
          );
        }
      } catch (error: any) {
        console.error('[DB Users DELETE] Erro ao excluir usuário:', error?.message || error);
        return res.status(500).json({ error: `Erro ao excluir usuário: ${error?.message || 'Falha interna'}` });
      }
    }
    memUsers = memUsers.filter(u => String(u.id) !== String(id) && u.uid !== id);
    persistUsersToDisk(memUsers);
    broadcastSSE({ type: 'sync', target: 'users', time: Date.now() });
    return res.json({ success: true, id });
  });

  // Smart TV Media Playlist (ETag / 304 cached — saves huge Railway egress!)
  app.get('/api/db/tv-media', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    const etag = `W/"tv-${tvMediaVersion}-${memTvMedia.length}"`;
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    return res.json(memTvMedia);
  });

  app.post('/api/db/tv-media', async (req: Request, res: Response) => {
    const data = { ...req.body };
    const id = String(data.id || `tv_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`);
    
    const url = String(data.url || '').trim();
    let type = String(data.type || 'video');

    if (url.startsWith('data:video') || url.startsWith('blob:') || /\.(mp4|webm|mov|m4v|ogg|avi|mkv)(\?.*)?$/i.test(url)) {
      type = 'video';
    } else if (url.startsWith('data:image') || /\.(jpg|jpeg|png|webp|gif|svg)(\?.*)?$/i.test(url)) {
      type = 'image';
    } else if (type === 'youtube' || url.includes('youtube.com') || url.includes('youtu.be')) {
      type = 'youtube';
    }

    const insertData = {
      id,
      title: String(data.title || 'Vídeo TV').trim(),
      type,
      url,
      durationSeconds: Number(data.durationSeconds || data.duration_seconds || 15),
      order: Number(data.order ?? memTvMedia.length + 1),
      showCaptions: data.showCaptions !== undefined ? Boolean(data.showCaptions) : (data.show_captions !== undefined ? Boolean(data.show_captions) : false),
      fitMode: String(data.fitMode || data.fit_mode || (url.includes('/shorts/') ? 'vertical_smartphone' : 'fit')),
      isActive: data.isActive !== undefined ? Boolean(data.isActive) : true
    };

    memTvMedia = [...memTvMedia.filter(m => String(m.id) !== id), insertData];
    persistTvMediaToDisk(memTvMedia);

    if (isDatabaseConfigured()) {
      try {
        const result = await db.insert(tvMedia).values(insertData).onConflictDoUpdate({
          target: tvMedia.id,
          set: insertData
        }).returning();
        onUpdate?.('tv');
        return res.json(result[0] || insertData);
      } catch {
        onUpdate?.('tv');
        return res.json(insertData);
      }
    }
    onUpdate?.('tv');
    res.json(insertData);
  });

  app.put('/api/db/tv-media/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    const data = { ...req.body };
    delete data.id;

    const updateData: any = {};
    if (data.title !== undefined) updateData.title = String(data.title).trim();
    if (data.type !== undefined) updateData.type = String(data.type);
    if (data.url !== undefined) {
      updateData.url = String(data.url).trim();
      if (updateData.url.startsWith('data:video') || updateData.url.startsWith('blob:') || /\.(mp4|webm|mov|m4v|ogg|avi|mkv)(\?.*)?$/i.test(updateData.url)) {
        updateData.type = 'video';
      } else if (updateData.url.startsWith('data:image') || /\.(jpg|jpeg|png|webp|gif|svg)(\?.*)?$/i.test(updateData.url)) {
        updateData.type = 'image';
      } else if (updateData.url.includes('youtube.com') || updateData.url.includes('youtu.be')) {
        updateData.type = 'youtube';
      }
    }
    if (data.durationSeconds !== undefined || data.duration_seconds !== undefined) {
      updateData.durationSeconds = Number(data.durationSeconds ?? data.duration_seconds);
    }
    if (data.order !== undefined) updateData.order = Number(data.order);
    if (data.showCaptions !== undefined || data.show_captions !== undefined) {
      updateData.showCaptions = Boolean(data.showCaptions ?? data.show_captions);
    }
    if (data.fitMode !== undefined || data.fit_mode !== undefined) {
      updateData.fitMode = String(data.fitMode ?? data.fit_mode);
    }
    if (data.isActive !== undefined || data.is_active !== undefined) {
      updateData.isActive = Boolean(data.isActive ?? data.is_active);
    }

    memTvMedia = memTvMedia.map(m => String(m.id) === String(id) ? { ...m, ...updateData } : m);
    persistTvMediaToDisk(memTvMedia);

    if (isDatabaseConfigured()) {
      try {
        const result = await db.update(tvMedia).set(updateData).where(eq(tvMedia.id, id)).returning();
        onUpdate?.('tv');
        return res.json(result[0] || { id, ...updateData });
      } catch (updateErr: any) {
        onUpdate?.('tv');
        return res.json({ id, ...updateData });
      }
    }
    onUpdate?.('tv');
    res.json({ id, ...updateData });
  });

  app.delete('/api/db/tv-media/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    memTvMedia = memTvMedia.filter(m => String(m.id) !== String(id));
    persistTvMediaToDisk(memTvMedia);

    if (isDatabaseConfigured()) {
      try {
        await db.delete(tvMedia).where(eq(tvMedia.id, id));
      } catch (delErr: any) {}
    }
    onUpdate?.('tv');
    res.json({ success: true, id });
  });

  // App Installations (PWA tracking)
  app.get('/api/db/app-installs', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (!isDatabaseConfigured()) {
      return res.json({
        count: memAppInstalls.length,
        installs: memAppInstalls
      });
    }
    try {
      const list = await db.select().from(appInstalls).orderBy(desc(appInstalls.installedAt));
      memAppInstalls = list;
      return res.json({
        count: list.length,
        installs: list
      });
    } catch (err: any) {
      return res.json({
        count: memAppInstalls.length,
        installs: memAppInstalls
      });
    }
  });

  app.post('/api/db/app-installs', async (req: Request, res: Response) => {
    const data = req.body || {};
    const id = String(data.id || `install_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`);
    const installedAt = Number(data.installedAt || Date.now());
    const platform = String(data.platform || 'unknown');
    const browser = String(data.browser || 'unknown');
    const deviceType = String(data.deviceType || 'mobile');
    const userAgent = String(data.userAgent || req.headers['user-agent'] || '');

    const record = {
      id,
      platform,
      browser,
      deviceType,
      installedAt,
      userAgent
    };

    // Deduplicate in memory
    const existingIndex = memAppInstalls.findIndex(i => i.id === id);
    if (existingIndex >= 0) {
      memAppInstalls[existingIndex] = record;
    } else {
      memAppInstalls = [record, ...memAppInstalls];
    }

    if (isDatabaseConfigured()) {
      try {
        const result = await db.insert(appInstalls).values(record).onConflictDoUpdate({
          target: appInstalls.id,
          set: record
        }).returning();
        onUpdate?.('catalog');
        return res.json({ success: true, install: result[0] || record, count: memAppInstalls.length });
      } catch (err: any) {
        onUpdate?.('catalog');
        return res.json({ success: true, install: record, count: memAppInstalls.length });
      }
    }

    onUpdate?.('catalog');
    return res.json({ success: true, install: record, count: memAppInstalls.length });
  });

  // Customers & Leads Management Endpoints
  app.get('/api/db/customers', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (isDatabaseConfigured()) {
      try {
        const dbCustList = await withDbRetry(() => db.select().from(customers));
        if (dbCustList && dbCustList.length > 0 && dbCustList.length !== memCustomers.length) {
          const custMap = new Map<string, any>();
          memCustomers.forEach(c => {
            const key = (c.phone ? cleanPhoneDigits(c.phone) : '') || String(c.id);
            if (key) custMap.set(key, c);
          });
          dbCustList.forEach(c => {
            const key = (c.phone ? cleanPhoneDigits(c.phone) : '') || String(c.id);
            if (key) {
              const existing = custMap.get(key) || {};
              custMap.set(key, { ...existing, ...c });
            }
          });
          memCustomers = Array.from(custMap.values());
          persistCustomersToDisk(memCustomers);
        }
      } catch (err: any) {
        console.warn('[DB Customers GET] Erro ao buscar do PostgreSQL:', err?.message || err);
      }
    }
    return res.json(memCustomers);
  });

  app.post('/api/db/customers', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const saved = await upsertCustomerLead({
        name: body.name,
        phone: body.phone,
        email: body.email,
        cpf: body.cpf,
        address: body.address,
        street: body.street,
        number: body.number,
        complement: body.complement,
        neighborhood: body.neighborhood,
        cep: body.cep,
        source: body.source || 'cadastro_cardapio',
        orderTotal: Number(body.orderTotal) || 0,
        isOrder: !!body.isOrder,
        tags: Array.isArray(body.tags) ? body.tags : typeof body.tags === 'string' ? JSON.parse(body.tags || '[]') : [],
        notes: body.notes
      });
      onUpdate?.('catalog');
      return res.json(saved || { success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao salvar cliente' });
    }
  });

  app.put('/api/db/customers/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    const data = req.body || {};
    const existingIndex = memCustomers.findIndex(c => c.id === id);
    const base = existingIndex >= 0 ? memCustomers[existingIndex] : { id };
    const merged = {
      ...base,
      ...data,
      id,
      tags: Array.isArray(data.tags) ? JSON.stringify(data.tags) : (data.tags ?? base.tags ?? '[]')
    };

    if (existingIndex >= 0) {
      memCustomers[existingIndex] = merged;
    } else {
      memCustomers.unshift(merged);
    }
    persistCustomersToDisk(memCustomers);

    if (isDatabaseConfigured()) {
      try {
        const dbPayload = formatCustomerForDb(merged);
        const result = await executePgWrite('PUT /api/db/customers/:id', () =>
          db.insert(customers).values(dbPayload).onConflictDoUpdate({
            target: customers.id,
            set: dbPayload
          }).returning()
        );
        onUpdate?.('catalog');
        return res.json(result[0] || merged);
      } catch (err: any) {
        console.error('[DB Customer Update Error]:', err?.message || err);
        return res.status(500).json({ error: 'Falha ao atualizar cliente no PostgreSQL', details: err?.message });
      }
    }
    onUpdate?.('catalog');
    res.json(merged);
  });

  app.delete('/api/db/customers/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    memCustomers = memCustomers.filter(c => c.id !== id);
    persistCustomersToDisk(memCustomers);

    if (isDatabaseConfigured()) {
      try {
        await db.delete(customers).where(eq(customers.id, id));
      } catch (err: any) {}
    }
    onUpdate?.('catalog');
    res.json({ success: true, id });
  });

    app.post('/api/db/customer-register', async (req: Request, res: Response) => {
    try {
      const { name, phone, email, cpf, password, address, cep, street, number, complement, neighborhood, status } = req.body;
      if (!name || !phone || !password) {
        return res.status(400).json({ error: 'Preencha todos os campos obrigatórios (Nome, WhatsApp e Senha).' });
      }

      const cleanPhone = String(phone).replace(/\D/g, '');
      const cleanEmail = email ? String(email).trim().toLowerCase() : '';

      const existing = memCustomers.find(c => 
        (cleanEmail && c.email && c.email.trim().toLowerCase() === cleanEmail) || 
        (c.phone && String(c.phone).replace(/\D/g, '') === cleanPhone) ||
        (cpf && c.cpf && c.cpf === cpf)
      );

      if (existing) {
        return res.status(400).json({ error: 'E-mail, telefone ou CPF já cadastrados.' });
      }

      const finalAddress = address?.trim() || `${street || ''}, ${number || ''}${complement ? ` (${complement})` : ''} - ${neighborhood || ''}${cep ? ` - CEP: ${cep}` : ''}`.replace(/^, /, '').trim();

      const newCustomer = {
        id: `cust_${Date.now()}`,
        name: name.trim(),
        phone: phone.trim(),
        email: cleanEmail,
        cpf: cpf ? cpf.trim() : '',
        password: password.trim(),
        address: finalAddress,
        street: street?.trim() || '',
        number: number?.trim() || '',
        complement: complement?.trim() || '',
        neighborhood: neighborhood?.trim() || '',
        cep: cep?.trim() || '',
        source: 'cadastro_cliente',
        totalOrders: 0,
        totalSpent: 0,
        createdAt: Date.now(),
        status: 'approved',
        tags: JSON.stringify(['cliente_cadastrado', 'aprovado']),
        notes: cep ? `CEP Cadastrado: ${cep}` : ''
      };

      memCustomers = [newCustomer, ...memCustomers];
      persistCustomersToDisk(memCustomers);

      if (isDatabaseConfigured()) {
        try {
          const custPayload = formatCustomerForDb(newCustomer);
          await withDbRetry(() => db.insert(customers).values(custPayload).onConflictDoUpdate({
            target: customers.id,
            set: custPayload
          }));
        } catch (e: any) {
          console.error('[DB Customer Register Error] Erro ao gravar cliente no PostgreSQL:', e?.message || e);
        }
      }

      res.json({ 
        success: true, 
        pendingApproval: false,
        message: 'Cadastro realizado com sucesso! Você já pode realizar seus pedidos.',
        customer: newCustomer 
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao cadastrar cliente' });
    }
  });

  app.post('/api/db/customer-login', async (req: Request, res: Response) => {
    try {
      const { identifier, password } = req.body;
      if (!identifier || !password) {
        return res.status(400).json({ error: 'Informe o e-mail e a senha.' });
      }

      const cleanId = String(identifier).trim().toLowerCase();
      const cleanPhone = String(identifier).replace(/\D/g, '');

      const cust = memCustomers.find(c => {
        const cEmail = (c.email || '').trim().toLowerCase();
        const cPhone = String(c.phone || '').replace(/\D/g, '');
        const matchId = (cEmail.length > 0 && cEmail === cleanId) || (cleanPhone.length >= 8 && cPhone === cleanPhone);
        const matchPass = (c.password || '123456') === password.trim();
        return matchId && matchPass;
      });

      if (!cust) {
        return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
      }

      // Se o cliente estava pendente em dados anteriores, aprova automaticamente
      if (cust.status === 'pending') {
        cust.status = 'approved';
        persistCustomersToDisk(memCustomers);
        if (isDatabaseConfigured()) {
          try {
            await db.update(customers).set({ status: 'approved' }).where(eq(customers.id, cust.id));
          } catch (e) {}
        }
      }

      res.json({ success: true, customer: cust });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao realizar login' });
    }
  });

  app.post('/api/db/customer-forgot', async (req: Request, res: Response) => {
    try {
      const { identifier } = req.body;
      if (!identifier) {
        return res.status(400).json({ error: 'Informe o e-mail ou telefone cadastrado.' });
      }
      const cleanId = String(identifier).trim().toLowerCase();
      const cust = memCustomers.find(c => (c.email || '').trim().toLowerCase() === cleanId || String(c.phone).replace(/\D/g, '') === String(identifier).replace(/\D/g, ''));

      if (!cust) {
        return res.status(404).json({ error: 'Cliente não encontrado com este e-mail ou telefone.' });
      }

      res.json({ 
        success: true, 
        message: 'Senha recuperada com sucesso!',
        password: cust.password || '123456'
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao recuperar senha' });
    }
  });

  // Endereços do Cliente
  app.get('/api/db/customers/:id/addresses', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      if (isDatabaseConfigured()) {
        try {
          const addr = await db.select().from(customerAddresses).where(eq(customerAddresses.customerId, id));
          return res.json(addr || []);
        } catch (dbErr) {
          console.warn('[DB] Fallback addresses query:', dbErr);
        }
      }
      res.json([]);
    } catch (err: any) {
      res.json([]);
    }
  });

  app.post('/api/db/customers/:id/addresses', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const data = req.body;
      const newAddr = {
        id: `addr-${Date.now()}`,
        customerId: id,
        alias: data.alias || 'Endereço',
        street: data.street,
        number: data.number,
        complement: data.complement || '',
        neighborhood: data.neighborhood,
        cep: data.cep,
        reference: data.reference || '',
        isDefault: data.isDefault || false,
        createdAt: Date.now()
      };

      if (isDatabaseConfigured()) {
        try {
          if (newAddr.isDefault) {
            await db.update(customerAddresses).set({ isDefault: false }).where(eq(customerAddresses.customerId, id));
          }
          await db.insert(customerAddresses).values({ ...newAddr, tenantId: 'default' });
        } catch (dbErr) {
          console.warn('[DB] Fallback insert address:', dbErr);
        }
      }

      res.json({ success: true, address: newAddr });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/db/customers/addresses/:id', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      if (isDatabaseConfigured()) {
        try {
          await db.delete(customerAddresses).where(eq(customerAddresses.id, id));
        } catch (dbErr) {
          console.warn('[DB] Fallback delete address:', dbErr);
        }
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Histórico de Pedidos do Cliente
  app.get('/api/db/customers/:id/orders', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      if (isDatabaseConfigured()) {
        try {
          const customerOrders = await db.select().from(orders).where(eq(orders.customerId, id)).orderBy(desc(orders.createdAt));
          if (Array.isArray(customerOrders) && customerOrders.length > 0) {
            return res.json(customerOrders);
          }
        } catch (dbErr) {
          console.warn('[DB] Fallback orders query:', dbErr);
        }
      }
      // fallback in-memory
      const filtered = memOrders.filter(o => 
        (o.customerId && o.customerId === id) || 
        (o.customerPhone && id && id.includes(o.customerPhone.replace(/\D/g, '')))
      ).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      res.json(filtered);
    } catch (err: any) {
      res.json([]);
    }
  });

  // Sync historical leads from orders table
  app.post('/api/db/customers/sync-from-orders', async (req: Request, res: Response) => {
    try {
      let ordersToProcess = [...memOrders];
      if (isDatabaseConfigured()) {
        try {
          const dbOrders = await db.select().from(orders);
          if (dbOrders && dbOrders.length > 0) {
            ordersToProcess = dbOrders;
          }
        } catch (dbErr) {
          // fallback to memOrders
        }
      }

      let count = 0;
      for (const ord of ordersToProcess) {
        // REGRA DE NEGÓCIO: Pedidos feitos pelo totem NÃO viram leads. Apenas delivery e consumo na loja.
        if (ord.type === 'kiosk') continue;

        const custName = (ord.customerName || '').trim();
        const custPhone = (ord.customerPhone || '').trim();
        if ((custName && custName.toLowerCase() !== 'cliente' && custName.toLowerCase() !== 'cliente totem') || custPhone) {
          const isDelivery = ord.type === 'delivery' || ord.deliveryType === 'delivery';
          await upsertCustomerLead({
            name: ord.customerName,
            phone: ord.customerPhone,
            address: ord.deliveryAddress || ord.address || '',
            source: isDelivery ? 'pedido_delivery' : 'pedido_loja',
            orderTotal: Number(ord.total) || 0,
            isOrder: true,
            tags: isDelivery ? ['Cliente', 'Delivery'] : ['Cliente', 'Consumo Loja']
          });
          count++;
        }
      }

      onUpdate?.();
      return res.json({ success: true, synced: count, totalCustomers: memCustomers.length });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao sincronizar clientes dos pedidos' });
    }
  });

  // Tables & QR Codes endpoints (ETag / 304 cached)
  app.get('/api/db/tables', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    const etag = `W/"tables-${tablesVersion}-${memTables.length}"`;
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    res.json(memTables);
  });

  app.post('/api/db/tables', async (req: Request, res: Response) => {
    try {
      const data = req.body || {};
      const num = parseInt(data.number, 10) || (memTables.length > 0 ? Math.max(...memTables.map(t => t.number || 0)) + 1 : 1);
      const newTable = {
        id: data.id || `table-${num}-${Date.now()}`,
        number: num,
        name: data.name || `Mesa ${String(num).padStart(2, '0')}`,
        section: data.section || 'Salão Principal',
        capacity: parseInt(data.capacity, 10) || 4,
        status: data.status || 'available',
        isActive: data.isActive !== false,
        createdAt: data.createdAt || Date.now(),
      };

      memTables = [...memTables.filter(t => t.id !== newTable.id), newTable].sort((a, b) => (a.number || 0) - (b.number || 0));
      persistTablesToDisk(memTables);

      if (isDatabaseConfigured()) {
        try {
          const result = await db.insert(restaurantTables).values(newTable).onConflictDoUpdate({
            target: restaurantTables.id,
            set: newTable,
          }).returning();
          onUpdate?.('catalog');
          return res.json(result[0] || newTable);
        } catch (dbErr) {
          console.warn('Erro ao salvar mesa no Postgres:', dbErr);
        }
      }

      onUpdate?.('catalog');
      return res.json(newTable);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao criar mesa' });
    }
  });

  app.post('/api/db/tables/batch', async (req: Request, res: Response) => {
    try {
      const { tables: newTablesList } = req.body || {};
      if (!Array.isArray(newTablesList) || newTablesList.length === 0) {
        return res.status(400).json({ error: 'Nenhuma mesa enviada para criação em lote' });
      }

      const createdList: any[] = [];
      for (const item of newTablesList) {
        const num = parseInt(item.number, 10) || 1;
        const record = {
          id: item.id || `table-${num}-${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
          number: num,
          name: item.name || `Mesa ${String(num).padStart(2, '0')}`,
          section: item.section || 'Salão Principal',
          capacity: parseInt(item.capacity, 10) || 4,
          status: item.status || 'available',
          isActive: item.isActive !== false,
          createdAt: Date.now(),
        };
        createdList.push(record);
      }

      // Merge into memTables
      for (const c of createdList) {
        const idx = memTables.findIndex(t => t.number === c.number || t.id === c.id);
        if (idx >= 0) {
          memTables[idx] = c;
        } else {
          memTables.push(c);
        }
      }
      memTables.sort((a, b) => (a.number || 0) - (b.number || 0));
      persistTablesToDisk(memTables);

      if (isDatabaseConfigured()) {
        for (const c of createdList) {
          try {
            await db.insert(restaurantTables).values(c).onConflictDoUpdate({
              target: restaurantTables.id,
              set: c
            });
          } catch (err) {}
        }
      }

      onUpdate?.('catalog');
      return res.json({ success: true, count: createdList.length, tables: memTables });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao processar mesas em lote' });
    }
  });

  app.put('/api/db/tables/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    const data = req.body || {};
    const existing = memTables.find(t => t.id === id) || {};
    const merged = { ...existing, ...data, id };
    const dbTable = {
      id: String(merged.id),
      tenantId: 'default',
      number: Number(merged.number) || 1,
      name: String(merged.name || `Mesa ${merged.number || 1}`),
      section: String(merged.section || 'Salão Principal'),
      capacity: Number(merged.capacity) || 4,
      status: String(merged.status || 'available'),
      isActive: merged.isActive !== false,
      createdAt: toEpochMs(merged.createdAt, Date.now()),
    };

    const existsInMem = memTables.some(t => t.id === id);
    memTables = (existsInMem ? memTables.map(t => t.id === id ? dbTable : t) : [...memTables, dbTable])
      .sort((a, b) => (a.number || 0) - (b.number || 0));
    persistTablesToDisk(memTables);

    if (isDatabaseConfigured()) {
      try {
        const result = await executePgWrite('PUT /api/db/tables/:id', () =>
          db.insert(restaurantTables).values(dbTable).onConflictDoUpdate({
            target: restaurantTables.id,
            set: dbTable
          }).returning()
        );
        onUpdate?.('catalog');
        return res.json(result[0] || dbTable);
      } catch (error: any) {
        console.error('[DB Table Update Error]:', error?.message || error);
        onUpdate?.('catalog');
        return res.json(dbTable);
      }
    }
    onUpdate?.('catalog');
    res.json(dbTable);
  });

  app.delete('/api/db/tables/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    memTables = memTables.filter(t => t.id !== id);
    persistTablesToDisk(memTables);

    if (isDatabaseConfigured()) {
      try {
        await db.delete(restaurantTables).where(eq(restaurantTables.id, id));
      } catch (err: any) {}
    }
    onUpdate?.('catalog');
    res.json({ success: true, id });
  });

  // Compact database & memory bloat endpoint (removes duplicated base64 in orders and trims totem backups)
  app.post('/api/db/compact', async (req: Request, res: Response) => {
    try {
      const stats = await compactDatabaseBloat();
      res.json({
        success: true,
        ...stats,
        message: `Compactação concluída! Tamanho estimado do backup reduzido em ${(stats.savedBytes / (1024 * 1024)).toFixed(2)} MB.`
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Erro ao compactar banco e backups' });
    }
  });

  // Full System Data Backup & Restore endpoints (Compact & complete: Clientes, Categorias, Produtos, Config Totem, Vendas Diárias e Acumuladas)
  app.get('/api/db/backup', (req: Request, res: Response) => {
    const includeMedia = req.query.includeMedia === 'true';
    const payload = buildLeanBackupPayload({ includeMedia });
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="euadoroisso-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    res.send(JSON.stringify(payload));
  });

  app.post('/api/db/restore', async (req: Request, res: Response) => {
    try {
      const data = req.body || {};
      const mergeMode = Boolean(data.mergeMode);
      const isFinalChunk = data.isFinalChunk !== false;
      let restoredCount = 0;

      if (data.storeInfo && typeof data.storeInfo === 'object') {
        memStoreInfo = sanitizeStoreInfoPrinters({ ...DEFAULT_STORE_INFO, ...memStoreInfo, ...data.storeInfo, id: 'default' });
        persistStoreInfoToDisk(memStoreInfo, true);
        restoredCount++;
      }

      if (Array.isArray(data.tvMedia)) {
        if (mergeMode) {
          const map = new Map<string, any>();
          memTvMedia.forEach(m => { if (m && m.id) map.set(String(m.id), m); });
          data.tvMedia.forEach((m: any) => {
            if (m && m.id) {
              const existing = map.get(String(m.id));
              const resolvedUrl = (m.url && String(m.url).trim() !== '' && !m.omittedLargeBlob) ? m.url : (existing?.url || '');
              map.set(String(m.id), { ...(existing || {}), ...m, url: resolvedUrl });
            }
          });
          memTvMedia = Array.from(map.values());
        } else {
          memTvMedia = data.tvMedia;
        }
        persistTvMediaToDisk(memTvMedia, true);
        restoredCount++;
      }

      if (Array.isArray(data.categories)) {
        if (mergeMode) {
          const map = new Map<string, any>();
          memCategories.forEach(c => { if (c && c.id) map.set(String(c.id), c); });
          data.categories.forEach((c: any) => { if (c && c.id) map.set(String(c.id), c); });
          memCategories = Array.from(map.values());
        } else if (data.categories.length > 0) {
          memCategories = data.categories;
        }
        persistCategoriesToDisk(memCategories, true);
        restoredCount++;
      }

      if (Array.isArray(data.products)) {
        if (mergeMode) {
          const map = new Map<string, any>();
          memProducts.forEach(p => { if (p && p.id) map.set(String(p.id), p); });
          data.products.forEach((p: any) => { if (p && p.id) map.set(String(p.id), p); });
          memProducts = Array.from(map.values());
        } else if (data.products.length > 0) {
          memProducts = data.products;
        }
        persistProductsToDisk(memProducts, true);
        restoredCount++;
      }

      if (Array.isArray(data.users)) {
        if (mergeMode) {
          const map = new Map<string, any>();
          memUsers.forEach(u => { const k = String(u.uid || u.email || u.id); if (k) map.set(k, u); });
          data.users.forEach((u: any) => { const k = String(u.uid || u.email || u.id); if (k) map.set(k, u); });
          memUsers = Array.from(map.values());
        } else if (data.users.length > 0) {
          memUsers = data.users;
        }
        persistUsersToDisk(memUsers, true);
        restoredCount++;
      }

      if (Array.isArray(data.tables)) {
        if (mergeMode) {
          const map = new Map<string, any>();
          memTables.forEach(t => { if (t && t.id) map.set(String(t.id), t); });
          data.tables.forEach((t: any) => { if (t && t.id) map.set(String(t.id), t); });
          memTables = Array.from(map.values());
        } else if (data.tables.length > 0) {
          memTables = data.tables;
        }
        persistTablesToDisk(memTables, true);
        restoredCount++;
      }

      if (Array.isArray(data.customers)) {
        const custMap = new Map<string, any>();
        memCustomers.forEach(c => {
          const key = (c.phone ? cleanPhoneDigits(c.phone) : '') || String(c.id);
          if (key) custMap.set(key, c);
        });
        data.customers.forEach((c: any) => {
          const key = (c.phone ? cleanPhoneDigits(c.phone) : '') || String(c.id);
          if (key) {
            const existing = custMap.get(key) || {};
            custMap.set(key, { ...existing, ...c });
          }
        });
        memCustomers = Array.from(custMap.values());
        persistCustomersToDisk(memCustomers, true);
        restoredCount++;
      }

      if (Array.isArray(data.orders)) {
        const orderMap = new Map<string, any>();
        if (mergeMode) {
          memOrders.forEach(o => { if (o && o.id) orderMap.set(String(o.id), o); });
        }
        data.orders.forEach((o: any, idx: number) => {
          if (!o || typeof o !== 'object') return;
          const oid = String(o.id || o.orderId || `restored_${Date.now()}_${idx}`);
          const normalized = { ...o, id: oid, items: sanitizeOrderItems(o.items), createdAt: toEpochMs(o.createdAt, Date.now()) };
          orderMap.set(oid, { ...(orderMap.get(oid) || {}), ...normalized });
        });
        memOrders = Array.from(orderMap.values()).sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
        persistOrdersToDisk(memOrders, true);
        restoredCount++;
      }

      if (Array.isArray(data.totemBackups)) {
        if (mergeMode) {
          const map = new Map<string, any>();
          memTotemBackups.forEach(b => { if (b && b.id) map.set(String(b.id), compactTotemBackupEntry(b)); });
          data.totemBackups.forEach((b: any) => { if (b && b.id) map.set(String(b.id), compactTotemBackupEntry(b)); });
          memTotemBackups = Array.from(map.values()).slice(0, 10);
        } else {
          memTotemBackups = data.totemBackups.map((b: any) => compactTotemBackupEntry(b)).slice(0, 10);
        }
        persistTotemBackupsToDisk(memTotemBackups, true);
        restoredCount++;
      }

      if (Array.isArray(data.coupons)) {
        const map = new Map<string, any>();
        memCoupons.forEach(c => { if (c && c.id) map.set(String(c.id), c); });
        data.coupons.forEach((c: any) => { if (c && c.id) map.set(String(c.id), c); });
        memCoupons = Array.from(map.values());
        persistCouponsToDisk(memCoupons, true);
        restoredCount++;
      }

      if (Array.isArray(data.drivers)) {
        memDrivers = data.drivers;
        persistDriversToDisk(memDrivers, true);
        restoredCount++;
      }

      if (Array.isArray(data.deliveryZones)) {
        memDeliveryZones = data.deliveryZones;
        persistDeliveryZonesToDisk(memDeliveryZones, true);
        restoredCount++;
      }

      if (Array.isArray(data.freshBatchSchedules)) {
        const schedMap = new Map<string, any>();
        memFreshBatchSchedules.forEach((s: any) => { if (s && s.id) schedMap.set(String(s.id), s); });
        data.freshBatchSchedules.forEach((s: any) => { if (s && s.id) schedMap.set(String(s.id), s); });
        memFreshBatchSchedules = Array.from(schedMap.values());
        persistFreshBatchSchedulesToDisk(memFreshBatchSchedules, true);
        restoredCount++;
      }

      if (Array.isArray(data.freshBatchPresets)) {
        const presetMap = new Map<string, any>();
        memFreshBatchPresets.forEach((p: any) => { if (p && p.id) presetMap.set(String(p.id), p); });
        data.freshBatchPresets.forEach((p: any) => { if (p && p.id) presetMap.set(String(p.id), p); });
        memFreshBatchPresets = Array.from(presetMap.values());
        freshBatchPresetsInitialized = true;
        persistFreshBatchPresetsToDisk(memFreshBatchPresets, true);
        restoredCount++;
      }

      if (isFinalChunk) {
        persistAllStateToMasterFile();
      }

      // If Postgres DB is configured, sync restored items to Postgres tables
      if (isDatabaseConfigured()) {
        try {
          if (data.storeInfo) {
            const stringifyIfNeeded = (val: any, fallback: string) =>
              typeof val === 'string' ? val : (val !== undefined && val !== null ? JSON.stringify(val) : fallback);
            const storePayload: any = {
              ...DEFAULT_STORE_INFO,
              ...memStoreInfo,
              id: 'default',
              tenantId: 'default',
              deliveryScheduleSlots: stringifyIfNeeded(memStoreInfo.deliveryScheduleSlots, DEFAULT_STORE_INFO.deliveryScheduleSlots),
              tvSelectedCategories: stringifyIfNeeded(memStoreInfo.tvSelectedCategories, '[]'),
              weeklySchedule: stringifyIfNeeded(memStoreInfo.weeklySchedule, DEFAULT_STORE_INFO.weeklySchedule),
              aiAgentTrainingExamples: stringifyIfNeeded(memStoreInfo.aiAgentTrainingExamples, '[]'),
              configuredPrinters: stringifyIfNeeded(memStoreInfo.configuredPrinters, DEFAULT_STORE_INFO.configuredPrinters),
            };
            // Keep only keys defined in storeInfo table schema
            const validStoreKeys = new Set(Object.keys(storeInfo));
            const cleanStorePayload: any = {};
            for (const k of Object.keys(storePayload)) {
              if (validStoreKeys.has(k)) cleanStorePayload[k] = storePayload[k];
            }
            await withDbRetry(() => db.insert(storeInfo).values(cleanStorePayload).onConflictDoUpdate({
              target: storeInfo.id,
              set: cleanStorePayload
            }));
          }
          if (Array.isArray(data.categories) && data.categories.length > 0) {
            await saveCategoriesToPostgresBatch(data.categories);
          }
          if (Array.isArray(data.products) && data.products.length > 0) {
            await saveProductsToPostgresBatch(data.products);
          }
          if (Array.isArray(data.customers) && data.customers.length > 0) {
            await saveCustomersToPostgresBatch(data.customers);
          }
          if (Array.isArray(data.orders) && data.orders.length > 0) {
            await saveOrdersToPostgresBatch(data.orders);
          }
          if (Array.isArray(data.tvMedia) && data.tvMedia.length > 0) {
            for (const m of data.tvMedia) {
              if (!m || !m.id || m.omittedLargeBlob || !m.url) continue;
              const tvPayload = {
                id: String(m.id),
                tenantId: 'default',
                title: String(m.title || 'Mídia Smart TV'),
                type: String(m.type || 'video'),
                url: String(m.url || ''),
                durationSeconds: Number(m.durationSeconds ?? 15) || 15,
                order: Number(m.order ?? 0) || 0,
                showCaptions: Boolean(m.showCaptions),
                fitMode: String(m.fitMode || 'fit'),
                isActive: m.isActive !== false,
              };
              await db.insert(tvMedia).values(tvPayload).onConflictDoUpdate({ target: tvMedia.id, set: tvPayload });
            }
          }
          if (Array.isArray(data.tables) && data.tables.length > 0) {
            for (const t of data.tables) {
              if (!t || !t.id) continue;
              const tblPayload = {
                id: String(t.id),
                tenantId: 'default',
                number: Number(t.number) || 1,
                name: String(t.name || `Mesa ${t.number || 1}`),
                section: String(t.section || 'Salão Principal'),
                capacity: Number(t.capacity) || 4,
                status: String(t.status || 'available'),
                isActive: t.isActive !== false,
                createdAt: toEpochMs(t.createdAt, Date.now()),
              };
              await db.insert(restaurantTables).values(tblPayload).onConflictDoUpdate({ target: restaurantTables.id, set: tblPayload });
            }
          }
          if (Array.isArray(data.totemBackups) && data.totemBackups.length > 0) {
            for (const tb of memTotemBackups) {
              if (!tb || !tb.id) continue;
              const compactTb = compactTotemBackupEntry(tb);
              const tbPayload = {
                ...compactTb,
                tenantId: 'default',
              };
              await db.insert(totemBackups).values(tbPayload).onConflictDoUpdate({ target: totemBackups.id, set: tbPayload });
            }
          }
          if (Array.isArray(data.coupons) && data.coupons.length > 0) {
            for (const cp of data.coupons) {
              if (!cp || !cp.id) continue;
              const cpPayload = {
                id: String(cp.id),
                tenantId: 'default',
                code: String(cp.code || ''),
                description: String(cp.description || ''),
                discountType: cp.discountType === 'fixed' ? 'fixed' : 'percent',
                discountValue: Number(cp.discountValue) || 10,
                minOrderValue: Number(cp.minOrderValue) || 0,
                isActive: cp.isActive !== false,
                usageCount: Number(cp.usageCount) || 0,
                createdAt: toEpochMs(cp.createdAt, Date.now()),
              };
              await db.insert(coupons).values(cpPayload).onConflictDoUpdate({ target: coupons.id, set: cpPayload });
            }
          }
          if (Array.isArray(data.freshBatchSchedules) && data.freshBatchSchedules.length > 0) {
            const schedMap = new Map<string, any>();
            memFreshBatchSchedules.forEach((s: any) => { if (s && s.id) schedMap.set(String(s.id), s); });
            data.freshBatchSchedules.forEach((s: any) => { if (s && s.id) schedMap.set(String(s.id), s); });
            memFreshBatchSchedules = Array.from(schedMap.values());
            persistFreshBatchSchedulesToDisk(memFreshBatchSchedules, true);
            for (const s of data.freshBatchSchedules) {
              if (!s || !s.id) continue;
              const sPayload = {
                id: String(s.id),
                tenantId: 'default',
                label: String(s.label || 'Pão Francês Quentinho saindo agora!'),
                voiceMessage: String(s.voiceMessage || ''),
                time: String(s.time || '06:30'),
                daysOfWeek: Array.isArray(s.daysOfWeek) ? s.daysOfWeek : [0, 1, 2, 3, 4, 5, 6],
                durationMinutes: Number(s.durationMinutes) || 10,
                voiceEnabled: s.voiceEnabled !== false,
                voiceRepeatCount: Number(s.voiceRepeatCount) || 1,
                active: s.active !== false,
                lastTriggeredDate: String(s.lastTriggeredDate || ''),
                createdAt: toEpochMs(s.createdAt, Date.now()),
              };
              await db.insert(freshBatchSchedules).values(sPayload).onConflictDoUpdate({ target: freshBatchSchedules.id, set: sPayload });
            }
          }
          if (Array.isArray(data.freshBatchPresets) && data.freshBatchPresets.length > 0) {
            const presetMap = new Map<string, any>();
            memFreshBatchPresets.forEach((p: any) => { if (p && p.id) presetMap.set(String(p.id), p); });
            data.freshBatchPresets.forEach((p: any) => { if (p && p.id) presetMap.set(String(p.id), p); });
            memFreshBatchPresets = Array.from(presetMap.values());
            freshBatchPresetsInitialized = true;
            persistFreshBatchPresetsToDisk(memFreshBatchPresets, true);
            for (const p of data.freshBatchPresets) {
              if (!p || !p.id) continue;
              const pPayload = {
                id: String(p.id),
                tenantId: 'default',
                short: String(p.short || 'Botão de Anúncio'),
                label: String(p.label || p.short || 'Anúncio'),
                icon: String(p.icon || '🥖'),
                sortOrder: Number(p.sortOrder) || 0,
                createdAt: toEpochMs(p.createdAt, Date.now()),
              };
              await db.insert(freshBatchPresets).values(pPayload).onConflictDoUpdate({ target: freshBatchPresets.id, set: pPayload });
            }
          }
          if (Array.isArray(data.users) && data.users.length > 0) {
            await syncUsersIdSequence();
            for (const u of data.users) {
              if (!u || !u.email) continue;
              const emailClean = String(u.email).trim().toLowerCase();
              const uidVal = String(u.uid || `user_${u.id || Date.now()}_${Math.random().toString(36).substring(2, 6)}`);
              const existing = await db.select().from(users).where(sql`LOWER(${users.email}) = ${emailClean}`);
              if (existing.length > 0) {
                await db.update(users).set({
                  name: String(u.name || emailClean.split('@')[0]),
                  role: String(u.role || 'padrao'),
                  ...(u.password ? { password: String(u.password) } : {}),
                }).where(eq(users.id, existing[0].id));
              } else {
                await db.insert(users).values({
                  tenantId: 'default',
                  uid: uidVal,
                  email: emailClean,
                  name: String(u.name || emailClean.split('@')[0]),
                  role: String(u.role || 'padrao'),
                  password: String(u.password || '123456'),
                }).onConflictDoNothing();
              }
            }
            await syncUsersIdSequence();
            const restoredUsers = await db.select().from(users).orderBy(asc(users.id));
            if (restoredUsers.length > 0) {
              memUsers = restoredUsers;
              persistUsersToDisk(memUsers, true);
            }
          }
          if (Array.isArray(data.drivers) && data.drivers.length > 0) {
            for (const d of data.drivers) {
              if (!d || !d.id) continue;
              const drvPayload = {
                id: String(d.id),
                tenantId: 'default',
                name: String(d.name || 'Motoboy'),
                phone: String(d.phone || ''),
                vehicle: String(d.vehicle || 'Moto'),
                pixKey: String(d.pixKey || ''),
                status: String(d.status || 'available'),
                pinCode: String(d.pinCode || '1234'),
                createdAt: toEpochMs(d.createdAt, Date.now()),
              };
              await db.insert(drivers).values(drvPayload).onConflictDoUpdate({ target: drivers.id, set: drvPayload });
            }
          }
          if (Array.isArray(data.deliveryZones) && data.deliveryZones.length > 0) {
            for (const z of data.deliveryZones) {
              if (!z || !z.id) continue;
              const zonePayload = {
                id: String(z.id),
                tenantId: 'default',
                neighborhood: String(z.neighborhood || 'Centro'),
                cepStart: String(z.cepStart || '00000000'),
                cepEnd: String(z.cepEnd || '99999999'),
                fee: Number(z.fee) || 0,
                isActive: z.isActive !== false,
                createdAt: toEpochMs(z.createdAt, Date.now()),
              };
              await db.insert(deliveryZones).values(zonePayload).onConflictDoUpdate({ target: deliveryZones.id, set: zonePayload });
            }
          }
        } catch (dbErr) {
          console.warn('Aviso: Falha parcial ao restaurar no PostgreSQL:', dbErr);
        }
      }

      if (isFinalChunk) {
        onUpdate?.();
      }
      return res.json({
        success: true,
        message: 'Backup restaurado com sucesso!',
        restoredCategories: memCategories.length,
        restoredProducts: memProducts.length,
        restoredOrders: memOrders.length,
        restoredCustomers: memCustomers.length,
        restoredTvMedia: memTvMedia.length,
        restoredTables: memTables.length
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao restaurar backup' });
    }
  });

  // Snapshot de segurança automático (compacto e leve)
  app.post('/api/db/backup-snapshot', async (req: Request, res: Response) => {
    try {
      const reason = req.body?.reason || 'Snapshot de Segurança';
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10);
      const timeStr = `${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}-${String(now.getSeconds()).padStart(2, '0')}`;
      const filename = `euadoroisso-backup-pre-sync-${dateStr}_${timeStr}.json`;
      const filepath = path.join(AUTO_BACKUP_DIR, filename);

      const payload = buildLeanBackupPayload({ includeMedia: false, reason });
      const serialized = JSON.stringify(payload);

      if (!fs.existsSync(AUTO_BACKUP_DIR)) {
        fs.mkdirSync(AUTO_BACKUP_DIR, { recursive: true });
      }
      fs.writeFileSync(filepath, serialized, 'utf8');

      // Mantém no máximo 5 snapshots pré-sync em disco
      const preSyncFiles = fs.readdirSync(AUTO_BACKUP_DIR)
        .filter(f => f.startsWith('euadoroisso-backup-pre-sync-') && f.endsWith('.json'))
        .sort();
      if (preSyncFiles.length > 5) {
        for (const f of preSyncFiles.slice(0, preSyncFiles.length - 5)) {
          try { fs.unlinkSync(path.join(AUTO_BACKUP_DIR, f)); } catch (_) {}
        }
      }

      const latestPreSyncPath = path.join(AUTO_BACKUP_DIR, 'euadoroisso-backup-latest-pre-sync.json');
      fs.writeFileSync(latestPreSyncPath, serialized, 'utf8');

      console.log(`[Backup Snapshot] Snapshot pré-sincronização salvo (${Math.round(Buffer.byteLength(serialized) / 1024)} KB): ${filename} (${reason})`);
      res.json({ success: true, filename, createdAt: now.toISOString() });
    } catch (err: any) {
      console.error('[Backup Snapshot] Erro ao salvar snapshot:', err);
      res.status(500).json({ error: err?.message || 'Erro ao criar snapshot' });
    }
  });

  // Restauração em 1 clique para o snapshot pré-sincronização
  app.post('/api/db/restore-pre-sync', async (req: Request, res: Response) => {
    try {
      const latestPreSyncPath = path.join(AUTO_BACKUP_DIR, 'euadoroisso-backup-latest-pre-sync.json');
      if (!fs.existsSync(latestPreSyncPath)) {
        return res.status(404).json({ error: 'Nenhum snapshot pré-sincronização recente foi encontrado.' });
      }
      const raw = fs.readFileSync(latestPreSyncPath, 'utf8');
      const data = JSON.parse(raw);

      if (data.categories && Array.isArray(data.categories)) {
        memCategories = data.categories;
        persistCategoriesToDisk(memCategories);
      }
      if (data.products && Array.isArray(data.products)) {
        memProducts = data.products;
        persistProductsToDisk(memProducts);
      }
      if (data.storeInfo) {
        memStoreInfo = { ...DEFAULT_STORE_INFO, ...memStoreInfo, ...data.storeInfo };
        persistStoreInfoToDisk(memStoreInfo);
      }
      if (data.totemBackups && Array.isArray(data.totemBackups)) {
        memTotemBackups = data.totemBackups.map((b: any) => compactTotemBackupEntry(b)).slice(0, 10);
        persistTotemBackupsToDisk(memTotemBackups);
      }
      persistAllStateToMasterFile();

      if (isDatabaseConfigured()) {
        try {
          if (Array.isArray(data.categories)) {
            await saveCategoriesToPostgresBatch(data.categories);
          }
          if (Array.isArray(data.products)) {
            await saveProductsToPostgresBatch(data.products);
          }
        } catch (_) {}
      }

      onUpdate?.();
      return res.json({
        success: true,
        message: 'Snapshot pré-sincronização restaurado com sucesso!',
        categoriesCount: memCategories.length,
        productsCount: memProducts.length
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao restaurar snapshot' });
    }
  });

  app.get('/api/db/storage-status', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const leanPayload = buildLeanBackupPayload({ includeMedia: false });
    const estimatedBackupBytes = Buffer.byteLength(JSON.stringify(leanPayload), 'utf8');
    res.json({
      success: true,
      hasPostgres: isDatabaseConfigured(),
      hydrationStatus,
      dbWriteStats,
      estimatedBackupBytes,
      estimatedBackupMb: Number((estimatedBackupBytes / (1024 * 1024)).toFixed(2)),
      salesSummary: leanPayload.salesSummary,
      diskFiles: {
        storeInfo: fs.existsSync(STORE_INFO_FILE),
        tvMedia: fs.existsSync(TV_MEDIA_FILE),
        categories: fs.existsSync(CATEGORIES_FILE),
        products: fs.existsSync(PRODUCTS_FILE),
        orders: fs.existsSync(ORDERS_FILE),
        users: fs.existsSync(USERS_FILE),
        tables: fs.existsSync(TABLES_FILE),
        customers: fs.existsSync(CUSTOMERS_FILE),
        masterBackup: fs.existsSync(MASTER_STATE_FILE)
      },
      counts: {
        categories: memCategories.length,
        products: memProducts.length,
        tvMedia: memTvMedia.length,
        tables: memTables.length,
        orders: memOrders.length,
        users: memUsers.length,
        customers: memCustomers.length,
        totemBackups: memTotemBackups.length
      },
      storeName: memStoreInfo.name,
      isOpen: memStoreInfo.isOpen,
      aiAgentEnabled: memStoreInfo.aiAgentEnabled,
      hasCustomLogo: !!(memStoreInfo.logoUrl && memStoreInfo.logoUrl !== '/logo.svg')
    });
  });

  // Automated Hourly Backup Setup & Endpoints
  const AUTO_BACKUP_DIR = path.join(process.cwd(), 'backups');
  try {
    if (!fs.existsSync(AUTO_BACKUP_DIR)) {
      fs.mkdirSync(AUTO_BACKUP_DIR, { recursive: true });
    }
  } catch (e) {}

  function runHourlyBackup() {
    try {
      if (!fs.existsSync(AUTO_BACKUP_DIR)) {
        fs.mkdirSync(AUTO_BACKUP_DIR, { recursive: true });
      }
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10);
      const hourStr = String(now.getHours()).padStart(2, '0');
      const filename = `euadoroisso-backup-hourly-${dateStr}_${hourStr}-00.json`;
      const filepath = path.join(AUTO_BACKUP_DIR, filename);

      const payload = buildLeanBackupPayload({ includeMedia: false, isAutomatedHourly: true });
      const serialized = JSON.stringify(payload);
      fs.writeFileSync(filepath, serialized, 'utf8');
      console.log(`[Hourly Backup] Backup automático compacto criado (${Math.round(Buffer.byteLength(serialized) / 1024)} KB): ${filename}`);

      // Retention: keep last 24 hourly backups (1 full day) to avoid filling container disk
      const files = fs.readdirSync(AUTO_BACKUP_DIR)
        .filter(f => f.startsWith('euadoroisso-backup-hourly-') && f.endsWith('.json'))
        .sort();
      
      if (files.length > 24) {
        const filesToDelete = files.slice(0, files.length - 24);
        for (const fileToDel of filesToDelete) {
          try {
            fs.unlinkSync(path.join(AUTO_BACKUP_DIR, fileToDel));
          } catch (err) {}
        }
      }
    } catch (err) {
      console.error('[Hourly Backup] Erro ao gerar backup automático:', err);
    }
  }

  // Run initial hourly backup after 15 seconds of server startup
  setTimeout(() => {
    runHourlyBackup();
  }, 15000);

  // Then run every 1 hour
  setInterval(() => {
    runHourlyBackup();
  }, 60 * 60 * 1000);

  app.get('/api/db/hourly-backups', (req: Request, res: Response) => {
    try {
      if (!fs.existsSync(AUTO_BACKUP_DIR)) {
        return res.json({ success: true, backups: [] });
      }
      const files = fs.readdirSync(AUTO_BACKUP_DIR)
        .filter(f => f.startsWith('euadoroisso-backup-hourly-') && f.endsWith('.json'))
        .sort()
        .reverse();

      const list = files.map(filename => {
        const filepath = path.join(AUTO_BACKUP_DIR, filename);
        const stats = fs.statSync(filepath);
        return {
          filename,
          sizeKb: Math.round(stats.size / 1024),
          createdAt: stats.mtime.toISOString()
        };
      });

      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.json({ success: true, backups: list });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao listar backups automáticos' });
    }
  });

  app.get('/api/db/hourly-backups/download/:filename', (req: Request, res: Response) => {
    try {
      const { filename } = req.params;
      const safeName = path.basename(filename);
      const filepath = path.join(AUTO_BACKUP_DIR, safeName);
      if (!fs.existsSync(filepath)) {
        return res.status(404).json({ error: 'Arquivo de backup não encontrado' });
      }
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('Content-Type', 'application/json');
      const content = fs.readFileSync(filepath, 'utf8');
      res.send(content);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao baixar backup' });
    }
  });

  app.post('/api/db/hourly-backups/restore/:filename', async (req: Request, res: Response) => {
    try {
      const { filename } = req.params;
      const safeName = path.basename(filename);
      const filepath = path.join(AUTO_BACKUP_DIR, safeName);
      if (!fs.existsSync(filepath)) {
        return res.status(404).json({ error: 'Arquivo de backup não encontrado' });
      }
      const raw = fs.readFileSync(filepath, 'utf8');
      const data = JSON.parse(raw);

      if (data.storeInfo && typeof data.storeInfo === 'object') {
        memStoreInfo = { ...DEFAULT_STORE_INFO, ...memStoreInfo, ...data.storeInfo, id: 'default' };
        persistStoreInfoToDisk(memStoreInfo);
      }
      if (Array.isArray(data.tvMedia)) {
        memTvMedia = data.tvMedia;
        persistTvMediaToDisk(memTvMedia);
      }
      if (Array.isArray(data.categories) && data.categories.length > 0) {
        memCategories = data.categories;
        persistCategoriesToDisk(memCategories);
      }
      if (Array.isArray(data.products) && data.products.length > 0) {
        memProducts = data.products;
        persistProductsToDisk(memProducts);
      }
      if (Array.isArray(data.users) && data.users.length > 0) {
        memUsers = data.users;
        persistUsersToDisk(memUsers);
      }
      if (Array.isArray(data.tables) && data.tables.length > 0) {
        memTables = data.tables;
        persistTablesToDisk(memTables);
      }
      if (Array.isArray(data.customers)) {
        const custMap = new Map<string, any>();
        memCustomers.forEach(c => {
          const key = (c.phone ? cleanPhoneDigits(c.phone) : '') || String(c.id);
          if (key) custMap.set(key, c);
        });
        data.customers.forEach((c: any) => {
          const key = (c.phone ? cleanPhoneDigits(c.phone) : '') || String(c.id);
          if (key) {
            const existing = custMap.get(key) || {};
            custMap.set(key, { ...existing, ...c });
          }
        });
        memCustomers = Array.from(custMap.values());
        persistCustomersToDisk(memCustomers);
      }
      if (Array.isArray(data.orders)) {
        memOrders = data.orders;
        persistOrdersToDisk(memOrders);
      }
      persistAllStateToMasterFile();

      if (isDatabaseConfigured()) {
        try {
          if (Array.isArray(data.categories) && data.categories.length > 0) {
            await saveCategoriesToPostgresBatch(data.categories);
          }
          if (Array.isArray(data.products) && data.products.length > 0) {
            await saveProductsToPostgresBatch(data.products);
          }
          if (Array.isArray(data.customers) && data.customers.length > 0) {
            await saveCustomersToPostgresBatch(data.customers);
          }
          if (Array.isArray(data.orders) && data.orders.length > 0) {
            await saveOrdersToPostgresBatch(data.orders);
          }
        } catch (dbErr) {
          console.warn('Aviso ao sincronizar backup horário com PostgreSQL:', dbErr);
        }
      }

      onUpdate?.();

      return res.json({ success: true, message: 'Backup horário restaurado com sucesso!' });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao restaurar backup horário' });
    }
  });

  // Drivers & Delivery API
  app.get('/api/db/drivers', async (req: Request, res: Response) => {
    try {
      if (isDatabaseConfigured()) {
        try {
          const list = await db.select().from(drivers);
          if (list.length > 0) {
            memDrivers = list;
            persistDriversToDisk(memDrivers);
            return res.json(memDrivers);
          }
        } catch (e) {}
      }
      if (memDrivers.length === 0) {
        if (fs.existsSync(DRIVERS_FILE)) {
          try {
            memDrivers = JSON.parse(fs.readFileSync(DRIVERS_FILE, 'utf8'));
          } catch (e) {}
        }
        if (memDrivers.length === 0) {
          memDrivers = DEFAULT_DRIVERS;
          persistDriversToDisk(memDrivers);
        }
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.json(memDrivers);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao listar motoboys' });
    }
  });

  app.post('/api/db/drivers', async (req: Request, res: Response) => {
    try {
      const data = req.body;
      const newDriver = {
        id: data.id || `driver_${Date.now()}`,
        name: data.name || 'Novo Motoboy',
        phone: data.phone || '',
        vehicle: data.vehicle || 'Moto (Honda Fan - Placa XXX-0000)',
        pixKey: data.pixKey || '',
        status: data.status || 'available',
        pinCode: data.pinCode || '1234',
        createdAt: data.createdAt || Date.now()
      };
      memDrivers = [...memDrivers.filter(d => d.id !== newDriver.id), newDriver];
      persistDriversToDisk(memDrivers);

      if (isDatabaseConfigured()) {
        try {
          await (db as any).insert(drivers).values({ ...newDriver, tenantId: (req as any).tenantId || 'default' }).onConflictDoUpdate({
            target: drivers.id,
            set: { ...newDriver, tenantId: (req as any).tenantId || 'default' }
          });
        } catch (e) {}
      }
      onUpdate?.('catalog');
      res.json({ success: true, driver: newDriver });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao salvar motoboy' });
    }
  });

  app.put('/api/db/drivers/:id', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const data = req.body;
      const existing = memDrivers.find(d => d.id === id);
      const updatedDriver = {
        id,
        name: data.name !== undefined ? data.name : (existing?.name || 'Motoboy'),
        phone: data.phone !== undefined ? data.phone : (existing?.phone || ''),
        vehicle: data.vehicle !== undefined ? data.vehicle : (existing?.vehicle || 'Moto'),
        pixKey: data.pixKey !== undefined ? data.pixKey : (existing?.pixKey || ''),
        status: data.status !== undefined ? data.status : (existing?.status || 'available'),
        pinCode: data.pinCode !== undefined ? String(data.pinCode) : (existing?.pinCode || '1234'),
        createdAt: existing?.createdAt || Date.now()
      };
      memDrivers = [...memDrivers.filter(d => d.id !== id), updatedDriver];
      persistDriversToDisk(memDrivers);

      if (isDatabaseConfigured()) {
        try {
          await (db as any).insert(drivers).values({ ...updatedDriver, tenantId: (req as any).tenantId || 'default' }).onConflictDoUpdate({
            target: drivers.id,
            set: { ...updatedDriver, tenantId: (req as any).tenantId || 'default' }
          });
        } catch (e) {}
      }
      onUpdate?.('catalog');
      res.json({ success: true, driver: updatedDriver });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao atualizar motoboy' });
    }
  });

  app.delete('/api/db/drivers/:id', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      memDrivers = memDrivers.filter(d => d.id !== id);
      persistDriversToDisk(memDrivers);

      if (isDatabaseConfigured()) {
        try {
          await db.delete(drivers).where(eq(drivers.id, id));
        } catch (e) {}
      }
      onUpdate?.('catalog');
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao excluir motoboy' });
    }
  });

  // Delivery Zones / CEP Validation API
  app.get('/api/db/delivery-zones', async (req: Request, res: Response) => {
    try {
      if (memDeliveryZones.length === 0) {
        if (fs.existsSync(DELIVERY_ZONES_FILE)) {
          try {
            memDeliveryZones = JSON.parse(fs.readFileSync(DELIVERY_ZONES_FILE, 'utf8'));
          } catch (e) {}
        }
        if (memDeliveryZones.length === 0) {
          memDeliveryZones = DEFAULT_DELIVERY_ZONES;
          persistDeliveryZonesToDisk(memDeliveryZones);
        }
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.json(memDeliveryZones);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao listar zonas de entrega' });
    }
  });

  app.post('/api/db/delivery-zones', async (req: Request, res: Response) => {
    try {
      const data = req.body;
      const newZone = {
        id: data.id || `zone_${Date.now()}`,
        neighborhood: data.neighborhood || 'Novo Bairro',
        cepStart: data.cepStart || data.cep || '38000000',
        cepEnd: data.cepEnd || data.cep || '38099999',
        fee: Number(data.fee) || 5.00,
        isActive: data.isActive !== false,
        createdAt: data.createdAt || Date.now()
      };
      memDeliveryZones = [...memDeliveryZones.filter(z => z.id !== newZone.id), newZone];
      persistDeliveryZonesToDisk(memDeliveryZones);

      if (isDatabaseConfigured()) {
        try {
          await db.insert(deliveryZones).values(newZone).onConflictDoUpdate({
            target: deliveryZones.id,
            set: newZone
          });
        } catch (e) {}
      }
      onUpdate?.('catalog');
      res.json({ success: true, zone: newZone });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao salvar zona de entrega' });
    }
  });

  app.delete('/api/db/delivery-zones/:id', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      memDeliveryZones = memDeliveryZones.filter(z => z.id !== id);
      persistDeliveryZonesToDisk(memDeliveryZones);

      if (isDatabaseConfigured()) {
        try {
          await db.delete(deliveryZones).where(eq(deliveryZones.id, id));
        } catch (e) {}
      }
      onUpdate?.('catalog');
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao excluir zona de entrega' });
    }
  });

  app.post('/api/db/check-cep', async (req: Request, res: Response) => {
    try {
      const { cep } = req.body;
      if (!cep) {
        return res.status(400).json({ error: 'CEP não informado' });
      }
      const cleanCep = String(cep).replace(/\D/g, '');
      if (cleanCep.length !== 8) {
        return res.status(400).json({ error: 'CEP inválido. Informe 8 dígitos.' });
      }

      const fetchWithTimeout = async (url: string, timeoutMs = 4500) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          return await fetch(url, {
            signal: controller.signal,
            headers: { Accept: 'application/json' }
          });
        } finally {
          clearTimeout(timer);
        }
      };

      const normalizeText = (s: string) =>
        String(s || '')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .trim();

      let viaStreet = '';
      let viaBairro = '';
      let viaCity = '';
      let viaState = '';
      let cepFoundInOfficialApi = false;
      let explicitNotFound = false;

      // 1. Consulta primária: ViaCEP (base oficial dos Correios)
      try {
        const viaRes = await fetchWithTimeout(`https://viacep.com.br/ws/${cleanCep}/json/`, 4500);
        if (viaRes.ok) {
          const viaData: any = await viaRes.json();
          if (viaData && (viaData.erro === true || viaData.erro === 'true')) {
            explicitNotFound = true;
          } else if (viaData) {
            const returnedCep = String(viaData.cep || '').replace(/\D/g, '');
            if (!returnedCep || returnedCep === cleanCep) {
              viaStreet = String(viaData.logradouro || '').trim();
              viaBairro = String(viaData.bairro || '').trim();
              viaCity = String(viaData.localidade || '').trim();
              viaState = String(viaData.uf || '').trim();
              cepFoundInOfficialApi = true;
            }
          }
        }
      } catch (vErr) {}

      // 2. Fallback 1: BrasilAPI v2 (Correios + OpenCEP + WideNet) se ViaCEP falhar ou vier incompleto
      if (!cepFoundInOfficialApi || (!viaStreet && !viaBairro)) {
        try {
          const brRes = await fetchWithTimeout(`https://brasilapi.com.br/api/cep/v2/${cleanCep}`, 4500);
          if (brRes.ok) {
            const brData: any = await brRes.json();
            const returnedCep = String(brData?.cep || '').replace(/\D/g, '');
            if (brData && (!returnedCep || returnedCep === cleanCep)) {
              viaStreet = String(brData.street || viaStreet || '').trim();
              viaBairro = String(brData.neighborhood || viaBairro || '').trim();
              viaCity = String(brData.city || viaCity || '').trim();
              viaState = String(brData.state || viaState || '').trim();
              cepFoundInOfficialApi = true;
              explicitNotFound = false;
            }
          }
        } catch (bErr) {}
      }

      // 3. Fallback 2: OpenCEP caso ambos falhem
      if (!cepFoundInOfficialApi) {
        try {
          const opRes = await fetchWithTimeout(`https://opencep.com/v1/${cleanCep}`, 4500);
          if (opRes.ok) {
            const opData: any = await opRes.json();
            const returnedCep = String(opData?.cep || '').replace(/\D/g, '');
            if (opData && !opData.error && (!returnedCep || returnedCep === cleanCep)) {
              viaStreet = String(opData.logradouro || '').trim();
              viaBairro = String(opData.bairro || '').trim();
              viaCity = String(opData.localidade || '').trim();
              viaState = String(opData.uf || '').trim();
              cepFoundInOfficialApi = true;
              explicitNotFound = false;
            }
          }
        } catch (oErr) {}
      }

      if (explicitNotFound && !cepFoundInOfficialApi) {
        return res.json({
          success: true,
          valid: false,
          cepNotFound: true,
          cep: cleanCep,
          street: '',
          neighborhood: '',
          city: '',
          state: '',
          message: 'CEP não encontrado nos Correios. Verifique os 8 números digitados.'
        });
      }

      const numCep = parseInt(cleanCep, 10);
      const bNorm = normalizeText(viaBairro);

      // Encontra todas as zonas ativas cuja faixa de CEP cobre o CEP informado
      const rangeMatches = memDeliveryZones.filter(z => {
        if (!z.isActive) return false;
        const startClean = parseInt(String(z.cepStart || z.cep || '0').replace(/\D/g, '').padEnd(8, '0'), 10);
        const endClean = parseInt(String(z.cepEnd || z.cep || '0').replace(/\D/g, '').padEnd(8, '0'), 10);
        return numCep >= startClean && numCep <= endClean;
      });

      let matchedZone: any = null;

      if (rangeMatches.length > 0) {
        // Prioridade 1: dentre as faixas compatíveis, escolhe a que também bate com o bairro oficial dos Correios
        if (bNorm) {
          matchedZone = rangeMatches.find(z => {
            const zn = normalizeText(z.neighborhood || '');
            return zn && (zn === bNorm || bNorm.includes(zn) || zn.includes(bNorm));
          });
        }
        // Prioridade 2: escolhe a faixa mais específica (menor intervalo entre cepStart e cepEnd)
        if (!matchedZone) {
          matchedZone = [...rangeMatches].sort((a, b) => {
            const spanA =
              parseInt(String(a.cepEnd || a.cep || '0').replace(/\D/g, '').padEnd(8, '0'), 10) -
              parseInt(String(a.cepStart || a.cep || '0').replace(/\D/g, '').padEnd(8, '0'), 10);
            const spanB =
              parseInt(String(b.cepEnd || b.cep || '0').replace(/\D/g, '').padEnd(8, '0'), 10) -
              parseInt(String(b.cepStart || b.cep || '0').replace(/\D/g, '').padEnd(8, '0'), 10);
            return spanA - spanB;
          })[0];
        }
      }

      // Se não bateu por faixa, tenta bater pelo nome oficial do bairro APENAS se o CEP pertencer à mesma região postal (mesmos 3 primeiros dígitos) das zonas cadastradas
      if (!matchedZone && bNorm) {
        const cleanPrefix = cleanCep.slice(0, 3);
        const storeCityNorm = normalizeText(memStoreInfo?.address || '');
        const cityNorm = normalizeText(viaCity);
        const isSameCity = !cityNorm || !storeCityNorm || storeCityNorm.includes(cityNorm);
        matchedZone = memDeliveryZones.find(z => {
          if (!z.isActive) return false;
          const zonePrefix = String(z.cepStart || z.cep || '').replace(/\D/g, '').slice(0, 3);
          if (zonePrefix && zonePrefix !== cleanPrefix) return false;
          if (!isSameCity) return false;
          const zn = normalizeText(z.neighborhood || '');
          return zn && (zn === bNorm || bNorm.includes(zn) || zn.includes(bNorm));
        });
      }

      res.setHeader('Cache-Control', 'no-store');

      if (matchedZone) {
        return res.json({
          success: true,
          valid: true,
          cep: cleanCep,
          neighborhood: viaBairro || matchedZone.neighborhood || 'Área de Entrega',
          zoneName: matchedZone.neighborhood || 'Área de Entrega',
          fee: Number(matchedZone.fee) || 0,
          street: viaStreet,
          city: viaCity,
          state: viaState
        });
      } else {
        // Fallback temporário: permite qualquer CEP válido para nenhum cliente ficar travado
        const defaultFee = memDeliveryZones.find(z => z.isActive)?.fee ?? 6.00;
        return res.json({
          success: true,
          valid: true,
          cep: cleanCep,
          neighborhood: viaBairro || 'Área de Entrega',
          zoneName: 'Área de Entrega',
          fee: defaultFee,
          street: viaStreet,
          city: viaCity,
          state: viaState
        });
      }
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao validar CEP' });
    }
  });

  app.post('/api/db/orders/:id/accept-delivery', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { driverId, driverName } = req.body;

      const orderIdx = memOrders.findIndex(o => String(o.id) === String(id));
      if (orderIdx === -1) {
        return res.status(404).json({ error: 'Pedido não encontrado' });
      }

      const ord = memOrders[orderIdx];
      if (ord.driverId && ord.driverId !== driverId && ord.deliveryStatus === 'in_transit') {
        return res.status(400).json({ error: 'Este pedido já foi aceito por outro motoboy!' });
      }

      const matchedDriver = memDrivers.find(d => d.id === driverId);
      const updatedOrder = {
        ...ord,
        driverId,
        driverName: driverName || matchedDriver?.name || 'Motoboy',
        driverPhone: matchedDriver?.phone || null,
        driverVehicle: matchedDriver?.vehicle || null,
        deliveryStatus: 'in_transit',
        deliveryAcceptedAt: Date.now(),
        status: 'out_for_delivery'
      };

      memOrders[orderIdx] = updatedOrder;
      persistOrdersToDisk(memOrders);

      if (isDatabaseConfigured()) {
        try {
          await db.update(orders)
            .set({
              driverId,
              driverName: updatedOrder.driverName,
              deliveryStatus: 'in_transit',
              deliveryAcceptedAt: updatedOrder.deliveryAcceptedAt,
              status: 'out_for_delivery'
            })
            .where(eq(orders.id, id));
        } catch (e) {}
      }

      broadcastSSE({ type: 'sync', target: 'orders', action: 'order_accepted', orderId: id, time: Date.now() });
      res.json({ success: true, order: updatedOrder });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao aceitar entrega' });
    }
  });

  app.post('/api/db/orders/:id/complete-delivery', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const orderIdx = memOrders.findIndex(o => String(o.id) === String(id));
      if (orderIdx === -1) {
        return res.status(404).json({ error: 'Pedido não encontrado' });
      }

      const ord = memOrders[orderIdx];
      const updatedOrder = {
        ...ord,
        deliveryStatus: 'delivered',
        deliveryCompletedAt: Date.now(),
        status: 'completed'
      };

      memOrders[orderIdx] = updatedOrder;
      persistOrdersToDisk(memOrders);

      if (isDatabaseConfigured()) {
        try {
          await db.update(orders)
            .set({
              deliveryStatus: 'delivered',
              deliveryCompletedAt: updatedOrder.deliveryCompletedAt,
              status: 'completed'
            })
            .where(eq(orders.id, id));
        } catch (e) {}
      }

      broadcastSSE({ type: 'sync', target: 'orders', action: 'order_completed', orderId: id, time: Date.now() });
      res.json({ success: true, order: updatedOrder });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao concluir entrega' });
    }
  });

  app.post('/api/db/orders/:id/assign-driver', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { driverId, driverName } = req.body;
      const orderIdx = memOrders.findIndex(o => String(o.id) === String(id));
      if (orderIdx === -1) {
        return res.status(404).json({ error: 'Pedido não encontrado' });
      }
      const ord = memOrders[orderIdx];
      const matchedDriver = driverId ? memDrivers.find(d => d.id === driverId) : null;
      const updatedOrder = {
        ...ord,
        driverId: driverId || null,
        driverName: driverName || matchedDriver?.name || null,
        driverPhone: matchedDriver?.phone || null,
        driverVehicle: matchedDriver?.vehicle || null,
        deliveryStatus: driverId ? 'in_transit' : 'pending',
        deliveryAcceptedAt: driverId ? (ord.deliveryAcceptedAt || Date.now()) : null,
        status: driverId ? 'out_for_delivery' : ord.status
      };
      memOrders[orderIdx] = updatedOrder;
      persistOrdersToDisk(memOrders);

      if (isDatabaseConfigured()) {
        try {
          await db.update(orders)
            .set({
              driverId: updatedOrder.driverId,
              driverName: updatedOrder.driverName,
              deliveryStatus: updatedOrder.deliveryStatus,
              deliveryAcceptedAt: updatedOrder.deliveryAcceptedAt,
              status: updatedOrder.status
            })
            .where(eq(orders.id, id));
        } catch (e) {}
      }

      broadcastSSE({ type: 'sync', target: 'orders', action: 'driver_assigned', orderId: id, time: Date.now() });
      res.json({ success: true, order: updatedOrder });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao atribuir motoboy' });
    }
  });

  // =========================================================================
  // Live GPS Tracking Endpoints (Estilo iFood)
  // =========================================================================

  // Endpoint chamado periodicamente pelo App do Motoboy para enviar coordenadas
  app.post('/api/db/drivers/:id/location', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { lat, lng, heading, speed } = req.body;
      if (typeof lat !== 'number' || typeof lng !== 'number') {
        return res.status(400).json({ error: 'Coordenadas lat e lng inválidas' });
      }

      const coords = {
        lat,
        lng,
        heading: typeof heading === 'number' ? heading : 0,
        speed: typeof speed === 'number' ? speed : 0,
        updatedAt: Date.now()
      };

      // Atualiza coordenadas no motoboy
      const drvIdx = memDrivers.findIndex(d => d.id === id);
      if (drvIdx !== -1) {
        memDrivers[drvIdx] = { ...memDrivers[drvIdx], currentCoords: coords };
      }

      // Atualiza coordenadas nos pedidos em rota desse motoboy
      let ordersUpdated = false;
      memOrders = memOrders.map(o => {
        if (o.driverId === id && (o.deliveryStatus === 'in_transit' || o.status === 'out_for_delivery')) {
          ordersUpdated = true;
          return { ...o, driverCoords: coords };
        }
        return o;
      });

      if (ordersUpdated) {
        persistOrdersToDisk(memOrders);
      }

      // Notifica todos os clientes acompanhando em tempo real via SSE
      broadcastSSE({
        type: 'driver_location',
        driverId: id,
        coords,
        time: Date.now()
      });

      res.json({ success: true, coords });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao registrar localização do motoboy' });
    }
  });

  // Endpoint chamado pela tela do Cliente para obter dados completos de rastreamento
  app.get('/api/db/orders/:id/tracking', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      let order = memOrders.find(o => String(o.id) === String(id));
      if (!order && isDatabaseConfigured()) {
        try {
          const dbOrders = await db.select().from(orders).where(eq(orders.id, id));
          if (dbOrders && dbOrders.length > 0) {
            order = dbOrders[0] as any;
          }
        } catch (dbErr) {
          console.warn('[DB] Tracking order query fallback error:', dbErr);
        }
      }
      if (!order) {
        return res.status(404).json({ error: 'Pedido não encontrado' });
      }

      const driver = order.driverId ? memDrivers.find(d => d.id === order.driverId) : null;
      const storeCoords = {
        lat: Number(memStoreInfo.inStoreLatitude) || -23.5505,
        lng: Number(memStoreInfo.inStoreLongitude) || -46.6333
      };

      res.json({
        order,
        store: {
          name: memStoreInfo.name || 'Eu Adoro Isso',
          address: memStoreInfo.address || 'Av. Principal, 100 - Centro',
          phone: memStoreInfo.phone || '',
          coords: storeCoords
        },
        driver: driver ? {
          id: driver.id,
          name: driver.name,
          phone: driver.phone,
          vehicle: driver.vehicle,
          coords: driver.currentCoords || order.driverCoords || null
        } : null
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao buscar dados de rastreamento' });
    }
  });

  // Endpoints para Módulo Pagamento Online (Mercado Pago)
  app.post('/api/mercadopago/create-pix', async (req: Request, res: Response) => {
    try {
      const { orderId, amount, description, payer } = req.body;
      if (!amount || Number(amount) <= 0) {
        return res.status(400).json({ error: 'Valor inválido para cobrança Pix' });
      }

      const pixResult = await createPixPayment({
        orderId: String(orderId || Date.now()),
        amount: Number(amount),
        description,
        payer: payer || {},
        storeInfo: memStoreInfo
      });

      res.json(pixResult);
    } catch (err: any) {
      console.error('[Mercado Pago API] Erro ao criar cobrança Pix:', err);
      res.status(500).json({ error: err?.message || 'Erro ao gerar pagamento Pix' });
    }
  });

  app.get('/api/mercadopago/check-status/:paymentId', async (req: Request, res: Response) => {
    try {
      const { paymentId } = req.params;
      const statusResult = await checkPixStatus(paymentId, memStoreInfo);
      res.json(statusResult);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao consultar status do pagamento' });
    }
  });

  app.post('/api/mercadopago/confirm-pix/:paymentId', async (req: Request, res: Response) => {
    try {
      const { paymentId } = req.params;
      const result = confirmPixPayment(paymentId);
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao confirmar Pix' });
    }
  });

  app.post('/api/mercadopago/process-card', async (req: Request, res: Response) => {
    try {
      const { amount, cardType, card, payer, orderId } = req.body;
      if (!amount || Number(amount) <= 0) {
        return res.status(400).json({ success: false, message: 'Valor inválido para pagamento' });
      }
      if (!card || !card.number) {
        return res.status(400).json({ success: false, message: 'Dados do cartão incompletos' });
      }

      const cardResult = await processCardPayment({
        amount: Number(amount),
        cardType: cardType === 'debit' ? 'debit' : 'credit',
        card,
        payer: payer || {},
        orderId: String(orderId || Date.now()),
        storeInfo: memStoreInfo
      });

      res.json(cardResult);
    } catch (err: any) {
      console.error('[Mercado Pago API] Erro ao processar cartão:', err);
      res.status(500).json({ success: false, message: err?.message || 'Erro ao processar cartão' });
    }
  });

  // Background Automation Loop for Delivery Orders (Auto-Print after 3 min, Auto-Status progression)
  setInterval(async () => {
    try {
      const now = Date.now();
      let updated = false;

      memOrders = memOrders.map(order => {
        if ((order.type === 'delivery' || order.deliveryType === 'delivery') && order.status !== 'completed' && order.status !== 'cancelled') {
          const createdAt = order.createdAt ? new Date(order.createdAt).getTime() : now;
          const elapsedMinutes = (now - createdAt) / 60000;

          let newStatus = order.status;
          let newDeliveryStatus = order.deliveryStatus;
          let needsPrint = false;

          // 1. Auto-Print imediatamente (independente de atendente, via socket de rede exatamente como o totem)
          if (elapsedMinutes >= 0 && !(order as any).autoPrintedDelivery) {
            (order as any).autoPrintedDelivery = true;
            needsPrint = true;
            updated = true;
          }

          // 2. Progressão de Status:
          // 5 min -> preparing
          // 10 min -> ready_for_delivery
          if (elapsedMinutes >= 10 && order.status === 'preparing') {
            newStatus = 'ready_for_delivery';
            newDeliveryStatus = 'ready_for_delivery';
            updated = true;
          } else if (elapsedMinutes >= 5 && order.status === 'pending') {
            newStatus = 'preparing';
            newDeliveryStatus = 'preparing';
            updated = true;
          }

          if (needsPrint) {
            queueOrderForAgent(order, memStoreInfo);
            printOrderToNetworkPrinter(order, memStoreInfo).then(res => {
              console.log(`[Auto-Print Delivery] Pedido #${order.id} impresso automaticamente após 3 min:`, res.success);
            }).catch(err => {
              console.warn('[Auto-Print Delivery] Erro na impressão automática:', err);
            });
          }

          if (newStatus !== order.status || newDeliveryStatus !== order.deliveryStatus || needsPrint) {
            const updatedOrd = { ...order, status: newStatus, deliveryStatus: newDeliveryStatus };
            if (isDatabaseConfigured()) {
              db.update(orders)
                .set({ status: newStatus, deliveryStatus: newDeliveryStatus })
                .where(eq(orders.id, order.id))
                .catch(() => {});
            }
            return updatedOrd;
          }
        }
        return order;
      });

      if (updated) {
        persistOrdersToDisk(memOrders);
        broadcastSSE({ type: 'sync', target: 'orders', action: 'delivery_automation', time: Date.now() });
      }
    } catch (err) {
      console.warn('[Delivery Automation] Erro no loop de automação:', err);
    }
  }, 30000);

  // Mount AI Virtual Agent endpoints
  registerAiRoutes(app, () => ({
    categories: memCategories,
    products: memProducts,
    storeInfo: memStoreInfo
  }));
}


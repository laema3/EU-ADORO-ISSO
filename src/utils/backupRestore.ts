export interface RestoreProgress {
  step: number;
  totalSteps: number;
  label: string;
}

export interface RestoreResult {
  success: boolean;
  restoredCategories: number;
  restoredProducts: number;
  restoredOrders: number;
  restoredCustomers: number;
  restoredTvMedia: number;
  restoredTables: number;
  skippedOversizedMedia: number;
}

const encoder = new TextEncoder();

function byteLengthOf(obj: unknown): number {
  return encoder.encode(JSON.stringify(obj)).length;
}

async function postRestoreChunk(payload: Record<string, any>, attempt = 1): Promise<{ status: number; data: any }> {
  try {
    const res = await fetch('/api/db/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }

    if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < 3) {
      await new Promise((r) => setTimeout(r, attempt * 1500));
      return postRestoreChunk(payload, attempt + 1);
    }

    if (!res.ok || !data?.success) {
      const err: any = new Error(
        data?.error ||
          (res.status === 413
            ? 'Lote excedeu o limite de tamanho do proxy (HTTP 413).'
            : `Erro HTTP ${res.status}${text ? ': ' + text.replace(/<[^>]*>/g, ' ').trim().slice(0, 140) : ''}`)
      );
      err.status = res.status;
      throw err;
    }

    return { status: res.status, data };
  } catch (err: any) {
    if (!err?.status && attempt < 3) {
      await new Promise((r) => setTimeout(r, attempt * 1500));
      return postRestoreChunk(payload, attempt + 1);
    }
    throw err;
  }
}

function buildArrayBatches(key: string, list: any[], maxChunkBytes = 120_000): Array<Record<string, any>> {
  if (!Array.isArray(list) || list.length === 0) return [];
  const batches: Array<Record<string, any>> = [];
  let current: any[] = [];
  let currentBytes = 48; // overhead for {"mergeMode":true,"isFinalChunk":false,"<key>":[]}

  for (const item of list) {
    const itemBytes = byteLengthOf(item) + 2;
    if (current.length > 0 && currentBytes + itemBytes > maxChunkBytes) {
      batches.push({ mergeMode: true, [key]: current });
      current = [];
      currentBytes = 48;
    }
    current.push(item);
    currentBytes += itemBytes;
  }

  if (current.length > 0) {
    batches.push({ mergeMode: true, [key]: current });
  }

  return batches;
}

export function isValidBackupObject(parsed: any): boolean {
  if (!parsed || typeof parsed !== 'object') return false;
  return Boolean(
    parsed.storeInfo ||
      Array.isArray(parsed.products) ||
      Array.isArray(parsed.orders) ||
      Array.isArray(parsed.categories) ||
      Array.isArray(parsed.customers) ||
      Array.isArray(parsed.tables) ||
      Array.isArray(parsed.tvMedia) ||
      Array.isArray(parsed.drivers) ||
      Array.isArray(parsed.deliveryZones)
  );
}

function sanitizeOrderItemForRestore(item: any) {
  if (!item || typeof item !== 'object') return item;
  const clean: any = { ...item };
  if (typeof clean.imageUrl === 'string' && (clean.imageUrl.startsWith('data:') || clean.imageUrl.length > 512)) {
    delete clean.imageUrl;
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
}

function sanitizeLegacyOrder(order: any) {
  if (!order || typeof order !== 'object') return order;
  const cleanOrder: any = { ...order };
  let itemsArr: any[] = [];
  if (Array.isArray(cleanOrder.items)) {
    itemsArr = cleanOrder.items;
  } else if (typeof cleanOrder.items === 'string') {
    try {
      const parsed = JSON.parse(cleanOrder.items);
      if (Array.isArray(parsed)) itemsArr = parsed;
    } catch {
      itemsArr = [];
    }
  }
  cleanOrder.items = itemsArr.map(sanitizeOrderItemForRestore);
  return cleanOrder;
}

function compactLegacyTotemBackup(b: any) {
  if (!b || typeof b !== 'object') return null;
  const rawCats = Array.isArray(b.categories) ? b.categories : [];
  const rawProds = Array.isArray(b.products) ? b.products : [];
  const categories = rawCats.map((c: any) => ({
    id: String(c?.id || ''),
    name: c?.name ? String(c.name) : '',
    availableForKiosk: c?.availableForKiosk !== false,
    availableForDelivery: c?.availableForDelivery !== false,
    availableInStore: c?.availableInStore !== false,
    active: c?.active !== false,
    order: typeof c?.order === 'number' ? c.order : 0,
  }));
  const products = rawProds.map((p: any) => ({
    id: String(p?.id || ''),
    categoryId: p?.categoryId ? String(p.categoryId) : '',
    availableForKiosk: p?.availableForKiosk !== false,
    availableForDelivery: p?.availableForDelivery !== false,
    availableInStore: p?.availableInStore !== false,
    active: p?.active !== false,
    isAvailable: p?.isAvailable !== false,
  }));
  return {
    id: String(b.id || `totem_${Date.now()}`),
    name: String(b.name || 'Backup do Totem'),
    createdAt: b.createdAt || new Date().toISOString(),
    activeCategoriesCount:
      typeof b.activeCategoriesCount === 'number'
        ? b.activeCategoriesCount
        : categories.filter((c: any) => c.availableForKiosk).length,
    activeProductsCount:
      typeof b.activeProductsCount === 'number'
        ? b.activeProductsCount
        : products.filter((p: any) => p.availableForKiosk).length,
    categories,
    products,
  };
}

export async function restoreBackupInSafeChunks(
  parsed: Record<string, any>,
  onProgress?: (progress: RestoreProgress) => void
): Promise<RestoreResult> {
  const MAX_CHUNK_BYTES = 120_000; // Lotes leves (~120 KB) para processar rápido sem estourar memória/timeout
  const MAX_SINGLE_MEDIA_BYTES = 850_000; // Evita HTTP 413 em mídia de TV gigante dentro de backups antigos

  // Pré-sanitização de backups legados (ex: 200MB+) para garantir restauração sem HTTP 413/502
  const sanitizedOrders = Array.isArray(parsed.orders) ? parsed.orders.map(sanitizeLegacyOrder) : [];
  const sanitizedTotemBackups = Array.isArray(parsed.totemBackups)
    ? parsed.totemBackups
        .map(compactLegacyTotemBackup)
        .filter(Boolean)
        .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
        .slice(0, 10)
    : [];

  let skippedOversizedMedia = 0;
  const safeTvMedia: any[] = [];
  if (Array.isArray(parsed.tvMedia)) {
    for (const m of parsed.tvMedia) {
      if (!m || typeof m !== 'object') continue;
      if (byteLengthOf(m) > MAX_SINGLE_MEDIA_BYTES) {
        skippedOversizedMedia += 1;
        continue;
      }
      safeTvMedia.push(m);
    }
  }

  const normalizedData: Record<string, any[]> = {
    categories: Array.isArray(parsed.categories) ? parsed.categories : [],
    users: Array.isArray(parsed.users) ? parsed.users : [],
    tables: Array.isArray(parsed.tables) ? parsed.tables : [],
    drivers: Array.isArray(parsed.drivers) ? parsed.drivers : [],
    deliveryZones: Array.isArray(parsed.deliveryZones) ? parsed.deliveryZones : [],
    coupons: Array.isArray(parsed.coupons) ? parsed.coupons : [],
    freshBatchSchedules: Array.isArray(parsed.freshBatchSchedules) ? parsed.freshBatchSchedules : [],
    freshBatchPresets: Array.isArray(parsed.freshBatchPresets) ? parsed.freshBatchPresets : [],
    totemBackups: sanitizedTotemBackups,
    products: Array.isArray(parsed.products) ? parsed.products : [],
    customers: Array.isArray(parsed.customers) ? parsed.customers : [],
    orders: sanitizedOrders,
  };

  const arrayKeys: Array<{ key: string; label: string }> = [
    { key: 'categories', label: 'categorias' },
    { key: 'users', label: 'usuários' },
    { key: 'tables', label: 'mesas' },
    { key: 'drivers', label: 'motoboys' },
    { key: 'deliveryZones', label: 'zonas de entrega' },
    { key: 'coupons', label: 'cupons' },
    { key: 'freshBatchSchedules', label: 'horários de fornada' },
    { key: 'freshBatchPresets', label: 'botões rápidos de anúncio' },
    { key: 'totemBackups', label: 'backups do totem' },
    { key: 'products', label: 'produtos' },
    { key: 'customers', label: 'clientes' },
    { key: 'orders', label: 'vendas e pedidos' },
  ];

  const queue: Array<{ payload: Record<string, any>; label: string; isMedia?: boolean }> = [];

  if (parsed.storeInfo && typeof parsed.storeInfo === 'object') {
    queue.push({
      payload: { mergeMode: true, storeInfo: parsed.storeInfo },
      label: 'configurações da loja',
    });
  }

  for (const { key, label } of arrayKeys) {
    const arr = normalizedData[key];
    if (Array.isArray(arr) && arr.length > 0) {
      const batches = buildArrayBatches(key, arr, MAX_CHUNK_BYTES);
      batches.forEach((b, idx) => {
        queue.push({
          payload: b,
          label: batches.length > 1 ? `${label} (lote ${idx + 1}/${batches.length})` : label,
        });
      });
    }
  }

  if (safeTvMedia.length > 0) {
    const tvBatches = buildArrayBatches('tvMedia', safeTvMedia, MAX_CHUNK_BYTES);
    tvBatches.forEach((b, idx) => {
      queue.push({
        payload: b,
        label: tvBatches.length > 1 ? `mídias TV (${idx + 1}/${tvBatches.length})` : 'mídias TV',
        isMedia: true,
      });
    });
  }

  // Fallback caso seja um backup vazio válido mas sem arrays populados
  if (queue.length === 0) {
    queue.push({ payload: { mergeMode: true }, label: 'dados do sistema' });
  }

  let lastData: any = null;

  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    const isFinalChunk = i === queue.length - 1;
    onProgress?.({
      step: i + 1,
      totalSteps: queue.length,
      label: `Restaurando ${item.label} (${i + 1}/${queue.length})...`,
    });

    const chunkPayload = { ...item.payload, isFinalChunk };

    try {
      const res = await postRestoreChunk(chunkPayload);
      lastData = res.data;
    } catch (err: any) {
      // Se storeInfo tiver uma logo base64 gigante que causou 413, tenta novamente sem logoUrl
      if (err?.status === 413 && item.payload.storeInfo && item.payload.storeInfo.logoUrl) {
        const { logoUrl: _ignoredLogo, ...storeWithoutLogo } = item.payload.storeInfo;
        const retryRes = await postRestoreChunk({ mergeMode: true, isFinalChunk, storeInfo: storeWithoutLogo });
        lastData = retryRes.data;
        continue;
      }
      // Se uma mídia de TV (vídeo/imagem base64) exceder o proxy, não aborta pedidos/clientes/produtos
      if (err?.status === 413 && item.isMedia) {
        skippedOversizedMedia += Array.isArray(item.payload.tvMedia) ? item.payload.tvMedia.length : 1;
        if (isFinalChunk) {
          const finalSyncRes = await postRestoreChunk({ mergeMode: true, isFinalChunk: true });
          lastData = finalSyncRes.data;
        }
        continue;
      }
      throw err;
    }
  }

  return {
    success: true,
    restoredCategories: lastData?.restoredCategories || 0,
    restoredProducts: lastData?.restoredProducts || 0,
    restoredOrders: lastData?.restoredOrders || 0,
    restoredCustomers: lastData?.restoredCustomers || 0,
    restoredTvMedia: lastData?.restoredTvMedia || 0,
    restoredTables: lastData?.restoredTables || 0,
    skippedOversizedMedia,
  };
}

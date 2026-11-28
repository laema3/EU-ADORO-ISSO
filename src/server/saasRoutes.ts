import express, { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { db, withDbRetry } from '../db/index.ts';
import {
  tenants,
  users,
  storeInfo,
  categories,
  products,
  orders,
  customers,
  customerAddresses,
  restaurantTables,
  tvMedia,
  drivers,
  deliveryZones,
  coupons,
  tableCalls,
  freshBatchSchedules,
  freshBatchPresets,
  appInstalls,
  totemBackups,
  loyaltyConfigs,
  loyaltyTransactions,
  crmCampaigns,
  whatsappBotConfigs,
} from '../db/schema.ts';
import { eq, and, desc, asc } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';

// ---------------------------------------------------------------------------
// Security: Password Hashing (scrypt) & Signed Bearer Sessions (HMAC-SHA256)
// ---------------------------------------------------------------------------
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const PLATFORM_MASTER_EMAIL = (process.env.SUPERADMIN_EMAIL || 'camillasites@gmail.com').trim().toLowerCase();
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  if (stored.startsWith('scrypt$')) {
    const parts = stored.split('$');
    if (parts.length !== 3) return false;
    const [, salt, hashHex] = parts;
    const derived = crypto.scryptSync(password, salt, 64);
    const storedBuf = Buffer.from(hashHex, 'hex');
    if (derived.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(derived, storedBuf);
  }
  // Legacy plain-text comparison using timingSafeEqual
  const a = Buffer.from(password);
  const b = Buffer.from(stored);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export interface SaasTokenPayload {
  uid: string;
  email: string;
  name: string;
  role: 'master' | 'admin' | 'padrao' | 'operator';
  tenantId: string;
  exp: number;
}

export function signSaasToken(payload: Omit<SaasTokenPayload, 'exp'>): string {
  const fullPayload: SaasTokenPayload = { ...payload, exp: Date.now() + TOKEN_TTL_MS };
  const encoded = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `saas.${encoded}.${sig}`;
}

export function verifySaasToken(token: string): SaasTokenPayload | null {
  if (!token || !token.startsWith('saas.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SaasTokenPayload;
    if (!decoded.exp || decoded.exp < Date.now()) return null;
    return decoded;
  } catch {
    return null;
  }
}

export interface ResolvedActor {
  uid: string;
  email: string;
  name: string;
  role: 'master' | 'admin' | 'padrao' | 'operator';
  tenantId: string;
  isSuperAdmin: boolean;
}

async function resolveActorFromRequest(req: Request): Promise<ResolvedActor | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  // 1. Check SaaS HMAC token first
  const saasPayload = verifySaasToken(token);
  if (saasPayload) {
    const isSuperAdmin =
      saasPayload.role === 'master' ||
      saasPayload.email.toLowerCase() === PLATFORM_MASTER_EMAIL;
    return {
      uid: saasPayload.uid,
      email: saasPayload.email,
      name: saasPayload.name,
      role: saasPayload.role,
      tenantId: saasPayload.tenantId,
      isSuperAdmin,
    };
  }

  // 2. Check Firebase ID token
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const email = (decoded.email || '').toLowerCase();
    const isSuperAdmin = email === PLATFORM_MASTER_EMAIL;
    const found = await db.select().from(users).where(eq(users.email, email)).limit(1);
    const dbUser = found[0];
    return {
      uid: decoded.uid,
      email,
      name: decoded.name || dbUser?.name || email.split('@')[0],
      role: isSuperAdmin ? 'master' : ((dbUser?.role as any) || 'admin'),
      tenantId: dbUser?.tenantId || 'default',
      isSuperAdmin,
    };
  } catch {
    return null;
  }
}

async function requireSuperAdmin(req: Request, res: Response, next: NextFunction) {
  const actor = await resolveActorFromRequest(req);
  if (!actor) {
    return res.status(401).json({ error: 'Autenticação necessária.' });
  }
  if (!actor.isSuperAdmin) {
    return res.status(403).json({ error: 'Acesso restrito ao Super Admin da plataforma.' });
  }
  (req as any).actor = actor;
  next();
}

// ---------------------------------------------------------------------------
// SaaS Plans & Segment Starter Templates
// ---------------------------------------------------------------------------
export interface SaasPlan {
  id: 'starter' | 'pro' | 'enterprise';
  name: string;
  audience: string;
  monthlyPrice: number;
  maxProducts: number;
  maxTables: number;
  modules: string[];
  limits: {
    products: string;
    channels: string;
    tvAndKiosk: string;
    aiAssistant: string;
    customDomain: string;
  };
}

export const SAAS_PLANS: SaasPlan[] = [
  {
    id: 'starter',
    name: 'Essencial',
    audience: 'Para operações locais iniciando no digital',
    monthlyPrice: 97,
    maxProducts: 120,
    maxTables: 15,
    modules: ['Cardápio Digital', 'Delivery Próprio', 'Mesas com QR Code', 'Cupons de Desconto'],
    limits: {
      products: 'Até 120 itens',
      channels: 'Cardápio, Delivery e Mesas QR',
      tvAndKiosk: 'Não incluso',
      aiAssistant: 'Não incluso',
      customDomain: 'Subdomínio /s/sua-loja',
    },
  },
  {
    id: 'pro',
    name: 'Profissional',
    audience: 'Para lojas com alto giro no salão e delivery',
    monthlyPrice: 197,
    maxProducts: 500,
    maxTables: 60,
    modules: [
      'Cardápio Digital & Delivery',
      'Totem de Autoatendimento',
      'Smart TV Indoor & Fornada',
      'Portal do Motoboy com GPS',
      'Assistente Virtual com IA',
    ],
    limits: {
      products: 'Até 500 itens',
      channels: 'Todos os canais + Totem + Motoboy',
      tvAndKiosk: 'Smart TV + Totem ilimitados',
      aiAssistant: 'Atendente IA configurado',
      customDomain: 'Subdomínio /s/sua-loja',
    },
  },
  {
    id: 'enterprise',
    name: 'Rede & Franquias',
    audience: 'Para operações multi-unidade e alto volume',
    monthlyPrice: 397,
    maxProducts: 5000,
    maxTables: 200,
    modules: [
      'Tudo do Profissional',
      'Produtos Ilimitados',
      'Domínio Próprio Dedicado',
      'Multi-Impressoras Térmicas',
      'Backup & Suporte Prioritário',
    ],
    limits: {
      products: 'Até 5.000 itens',
      channels: 'Todos os canais + Multi-impressão',
      tvAndKiosk: 'Smart TV + Totem ilimitados',
      aiAssistant: 'Atendente IA + Base personalizada',
      customDomain: 'Domínio próprio incluído',
    },
  },
];

const PLAN_MAP = Object.fromEntries(SAAS_PLANS.map((p) => [p.id, p])) as Record<SaasPlan['id'], SaasPlan>;

const RESERVED_SLUGS = new Set([
  'admin', 'superadmin', 'super-admin', 'login', 'cadastro', 'signup', 'register',
  'api', 'saas', 's', 'loja', 'lojas', 'store', 'stores', 'cardapio', 'menu',
  'totem', 'kiosk', 'delivery', 'entrega', 'tv', 'motoboy', 'privacidade',
  'politica-de-privacidade', 'cookies', 'proposta', 'orcamento', 'orcamento-ti',
  'orcamento-hardware', 'documento-entrega', 'termo-entrega', 'default', 'main',
  'app', 'www', 'planos', 'pricing', 'suporte', 'support', 'status', 'health',
]);

export function sanitizeSlug(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
}

export function validateSlug(slug: string): { ok: boolean; error?: string } {
  if (!slug || slug.length < 3) return { ok: false, error: 'O endereço da loja deve ter pelo menos 3 caracteres.' };
  if (slug.length > 40) return { ok: false, error: 'O endereço da loja deve ter no máximo 40 caracteres.' };
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    return { ok: false, error: 'Use apenas letras minúsculas, números e hífens.' };
  }
  if (RESERVED_SLUGS.has(slug)) {
    return { ok: false, error: 'Este endereço é reservado pelo sistema. Escolha outro.' };
  }
  return { ok: true };
}

interface SegmentCatalog {
  headerPhrase: string;
  tickerText: string;
  categories: { key: string; name: string }[];
  products: { catKey: string; name: string; description: string; price: number }[];
}

const SEGMENT_CATALOGS: Record<string, SegmentCatalog> = {
  padaria: {
    headerPhrase: 'Pães Artesanais, Cafés e Confeitaria',
    tickerText: 'Pães quentinhos saindo a toda hora! Peça pelo cardápio digital ou no balcão.',
    categories: [
      { key: 'paes', name: 'Pães Artesanais' },
      { key: 'salgados', name: 'Salgados Assados' },
      { key: 'doces', name: 'Doces & Confeitaria' },
      { key: 'cafes', name: 'Cafés & Bebidas' },
    ],
    products: [
      { catKey: 'paes', name: 'Pão Francês Crocante (kg)', description: 'Assado de hora em hora com casca dourada e miolo leve.', price: 17.9 },
      { catKey: 'paes', name: 'Pão de Queijo Mineiro', description: 'Receita tradicional com queijo meia cura.', price: 5.5 },
      { catKey: 'salgados', name: 'Croissant Misto Folhado', description: 'Massa amanteigada com presunto e queijo derretido.', price: 11.9 },
      { catKey: 'salgados', name: 'Empada de Frango Cremoso', description: 'Massa podre leve com recheio temperado.', price: 8.5 },
      { catKey: 'doces', name: 'Sonho de Doce de Leite', description: 'Massa macia polvilhada com açúcar e recheio cremoso.', price: 7.5 },
      { catKey: 'cafes', name: 'Café Expresso 100% Arábica', description: 'Extração cremosa na hora.', price: 6.0 },
    ],
  },
  cafeteria: {
    headerPhrase: 'Cafés Especiais, Brunch e Confeitaria',
    tickerText: 'Grãos especiais moídos na hora e acompanhamentos frescos o dia todo.',
    categories: [
      { key: 'espresso', name: 'Cafés Especiais' },
      { key: 'gelados', name: 'Bebidas Geladas' },
      { key: 'brunch', name: 'Sanduíches & Brunch' },
      { key: 'doces', name: 'Bolos & Cookies' },
    ],
    products: [
      { catKey: 'espresso', name: 'Cappuccino Cremoso', description: 'Espresso duplo com leite vaporizado e canela.', price: 12.9 },
      { catKey: 'espresso', name: 'Flat White Especial', description: 'Grão torra média com microespuma sedosa.', price: 13.5 },
      { catKey: 'gelados', name: 'Iced Caramel Latte', description: 'Espresso gelado, leite cremoso e calda de caramelo salgado.', price: 15.9 },
      { catKey: 'brunch', name: 'Toast de Abacate com Ovo', description: 'Pão de fermentação natural tostado na manteiga.', price: 24.9 },
      { catKey: 'doces', name: 'Cookie de Chocolate Belga', description: 'Crocante por fora e macio por dentro.', price: 11.0 },
      { catKey: 'doces', name: 'Fatia de Bolo de Cenoura', description: 'Com cobertura generosa de chocolate meio amargo.', price: 14.0 },
    ],
  },
  hamburgueria: {
    headerPhrase: 'Smash Burgers Artesanais na Brasa',
    tickerText: 'Blend fresco selecionado diariamente e batatas crocantes na hora.',
    categories: [
      { key: 'burgers', name: 'Burgers Artesanais' },
      { key: 'combos', name: 'Combos' },
      { key: 'porcoes', name: 'Acompanhamentos' },
      { key: 'bebidas', name: 'Bebidas & Shakes' },
    ],
    products: [
      { catKey: 'burgers', name: 'Classic Smash Duplo', description: 'Dois smash 90g, cheddar inglês, cebola caramelizada e molho da casa no brioche.', price: 32.9 },
      { catKey: 'burgers', name: 'Bacon BBQ Burger', description: 'Blend 160g, queijo prato, bacon crocante e barbecue artesanal.', price: 36.9 },
      { catKey: 'combos', name: 'Combo Classic + Batata + Refri', description: 'Classic Smash Duplo acompanhado de fritas médias e refrigerante lata.', price: 46.9 },
      { catKey: 'porcoes', name: 'Batata Rústica com Páprica', description: 'Porção crocante servida com maionese verde artesanal.', price: 19.9 },
      { catKey: 'bebidas', name: 'Milkshake de Ovomaltine 400ml', description: 'Sorvete cremoso batido na hora.', price: 21.9 },
      { catKey: 'bebidas', name: 'Refrigerante Lata 350ml', description: 'Bem gelado.', price: 7.0 },
    ],
  },
  pizzaria: {
    headerPhrase: 'Pizzas Artesanais de Longa Fermentação',
    tickerText: 'Massa de 48h de fermentação assada em forno de alta temperatura.',
    categories: [
      { key: 'tradicionais', name: 'Pizzas Tradicionais' },
      { key: 'especiais', name: 'Pizzas Especiais' },
      { key: 'doces', name: 'Pizzas Doces' },
      { key: 'bebidas', name: 'Bebidas' },
    ],
    products: [
      { catKey: 'tradicionais', name: 'Margherita Napoletana', description: 'Molho de tomate pelati, mozzarella de búfala, manjericão fresco e azeite.', price: 58.0 },
      { catKey: 'tradicionais', name: 'Calabresa Artesanal', description: 'Calabresa fatiada fina, cebola roxa, orégano e azeitonas pretas.', price: 56.0 },
      { catKey: 'especiais', name: 'Parma com Rúcula', description: 'Presunto cru, rúcula selvagem e lascas de parmesão.', price: 72.0 },
      { catKey: 'especiais', name: 'Quatro Queijos Trufada', description: 'Mozzarella, gorgonzola, provolone, parmesão e fio de azeite trufado.', price: 68.0 },
      { catKey: 'doces', name: 'Chocolate com Morango', description: 'Ganache de chocolate meio amargo com morangos frescos.', price: 54.0 },
      { catKey: 'bebidas', name: 'Soda Italiana Frutas Vermelhas', description: 'Refrescante e feita na hora.', price: 14.0 },
    ],
  },
  restaurante: {
    headerPhrase: 'Cozinha Contemporânea & Pratos Executivos',
    tickerText: 'Pratos preparados na hora com ingredientes frescos selecionados.',
    categories: [
      { key: 'executivos', name: 'Pratos Executivos' },
      { key: 'massas', name: 'Massas & Risotos' },
      { key: 'sobremesas', name: 'Sobremesas' },
      { key: 'bebidas', name: 'Bebidas' },
    ],
    products: [
      { catKey: 'executivos', name: 'Filé Mignon à Parmegiana', description: 'Acompanha arroz soltinho e purê de batatas cremoso.', price: 48.9 },
      { catKey: 'executivos', name: 'Salmão Grelhado com Legumes', description: 'Posta selada na manteiga de ervas com legumes salteados.', price: 56.9 },
      { catKey: 'massas', name: 'Risoto de Funghi Secchi', description: 'Arroz arbório cremoso finalizado com parmesão 24 meses.', price: 46.0 },
      { catKey: 'massas', name: 'Fettuccine ao Molho Alfredo', description: 'Massa fresca com molho branco e queijo parmesão.', price: 39.9 },
      { catKey: 'sobremesas', name: 'Pudim de Leite Condensado', description: 'Textura lisa com calda de caramelo âmbar.', price: 14.5 },
      { catKey: 'bebidas', name: 'Suco Natural de Laranja 400ml', description: 'Espremido na hora.', price: 11.0 },
    ],
  },
  confeitaria: {
    headerPhrase: 'Doces Finos, Tortas e Bolos Artesanais',
    tickerText: 'Vitrine renovada diariamente com bolos, tortas e brigadeiros gourmet.',
    categories: [
      { key: 'fatias', name: 'Fatias & Tortas' },
      { key: 'doces', name: 'Doces Finos' },
      { key: 'salgados', name: 'Quiches & Salgados' },
      { key: 'bebidas', name: 'Cafés & Chás' },
    ],
    products: [
      { catKey: 'fatias', name: 'Torta Banoffee (Fatia)', description: 'Base amanteigada, doce de leite cozido, banana e chantilly fresco.', price: 18.9 },
      { catKey: 'fatias', name: 'Red Velvet com Cream Cheese', description: 'Massa aveludada em camadas com cobertura suave.', price: 19.5 },
      { catKey: 'doces', name: 'Caixa com 6 Brigadeiros Gourmet', description: 'Sabores sortidos com chocolate belga.', price: 26.0 },
      { catKey: 'salgados', name: 'Quiche de Alho-Poró', description: 'Massa brisée crocante com recheio cremoso.', price: 16.5 },
      { catKey: 'bebidas', name: 'Chocolate Quente Europeu', description: 'Cremoso e encorpado.', price: 15.0 },
    ],
  },
};

const DEFAULT_WEEKLY_SCHEDULE = JSON.stringify([
  { dayOfWeek: 0, dayName: 'Domingo', shortName: 'Dom', isOpen: true, openTime: '08:00', closeTime: '14:00' },
  { dayOfWeek: 1, dayName: 'Segunda-feira', shortName: 'Seg', isOpen: true, openTime: '07:00', closeTime: '21:00' },
  { dayOfWeek: 2, dayName: 'Terça-feira', shortName: 'Ter', isOpen: true, openTime: '07:00', closeTime: '21:00' },
  { dayOfWeek: 3, dayName: 'Quarta-feira', shortName: 'Qua', isOpen: true, openTime: '07:00', closeTime: '21:00' },
  { dayOfWeek: 4, dayName: 'Quinta-feira', shortName: 'Qui', isOpen: true, openTime: '07:00', closeTime: '21:00' },
  { dayOfWeek: 5, dayName: 'Sexta-feira', shortName: 'Sex', isOpen: true, openTime: '07:00', closeTime: '22:00' },
  { dayOfWeek: 6, dayName: 'Sábado', shortName: 'Sáb', isOpen: true, openTime: '07:00', closeTime: '22:00' },
]);

export async function provisionTenantInCloudSql(params: {
  slug: string;
  name: string;
  segment: string;
  ownerName: string;
  ownerEmail: string;
  ownerPhone?: string;
  password: string;
  plan?: 'starter' | 'pro' | 'enterprise';
  status?: 'trial' | 'active' | 'suspended';
  themeColor?: string;
}) {
  const slug = sanitizeSlug(params.slug);
  const planId: SaasPlan['id'] = PLAN_MAP[params.plan || 'pro'] ? (params.plan || 'pro') : 'pro';
  const plan = PLAN_MAP[planId];
  const segment = SEGMENT_CATALOGS[params.segment] ? params.segment : 'padaria';
  const catalog = SEGMENT_CATALOGS[segment];
  const themeColor = params.themeColor && /^#[0-9a-fA-F]{6}$/.test(params.themeColor) ? params.themeColor : '#c2410c';
  const now = Date.now();
  const trialEndsAt = now + 14 * 24 * 60 * 60 * 1000;

  // 1. Insert tenant record
  const [createdTenant] = await withDbRetry(() =>
    db
      .insert(tenants)
      .values({
        id: slug,
        slug,
        name: params.name.trim(),
        segment,
        ownerName: params.ownerName.trim(),
        ownerEmail: params.ownerEmail.trim().toLowerCase(),
        ownerPhone: (params.ownerPhone || '').trim(),
        plan: plan.id,
        status: params.status || 'trial',
        monthlyPrice: plan.monthlyPrice,
        trialEndsAt,
        maxProducts: plan.maxProducts,
        logoUrl: '/logo.svg',
        themeColor,
        customDomain: '',
        createdAt: now,
      })
      .returning()
  );

  // 2. Insert store_info for this tenant
  await withDbRetry(() =>
    db.insert(storeInfo).values({
      id: `store_${slug}`,
      tenantId: slug,
      name: params.name.trim(),
      themeColor,
      addButtonColor: themeColor,
      iconColor: themeColor,
      categoryTitleColor: themeColor,
      headerPhrase: catalog.headerPhrase,
      logoUrl: '/logo.svg',
      address: 'Configure seu endereço no Painel Admin',
      hours: 'Segunda a Sábado das 07:00 às 21:00\nDomingo das 08:00 às 14:00',
      instagram: `@${slug.replace(/-/g, '')}`,
      whatsapp: (params.ownerPhone || '').replace(/\D/g, ''),
      deliveryEnabled: true,
      inStoreEnabled: true,
      kioskEnabled: plan.id !== 'starter',
      requireQrCodeForOrdering: false,
      isOpen: true,
      ntfyTopic: `euadoroisso_${slug.replace(/-/g, '_')}`,
      ntfyEnabled: false,
      tvTickerText: catalog.tickerText,
      tvMode: 'split_menu',
      weeklySchedule: DEFAULT_WEEKLY_SCHEDULE,
      aiAgentEnabled: plan.id !== 'starter',
      aiAgentName: 'Atendente Virtual',
      aiAgentWhatsAppPhone: (params.ownerPhone || '').replace(/\D/g, ''),
      aiAgentWhatsAppDefaultMessage: `Olá! Gostaria de fazer um pedido na ${params.name.trim()}.`,
      networkPrinterIp: '',
      autoPrintOrdersOnCaixa: false,
      mercadoPagoEnabled: false,
      mercadoPagoPixKey: '',
    })
  );

  // 3. Create tenant admin user with scrypt-hashed password
  const adminUid = `user_${slug}_${crypto.randomBytes(4).toString('hex')}`;
  await withDbRetry(() =>
    db.insert(users).values({
      uid: adminUid,
      tenantId: slug,
      email: params.ownerEmail.trim().toLowerCase(),
      password: hashPassword(params.password),
      name: params.ownerName.trim() || params.name.trim(),
      role: 'admin',
    })
  );

  // 4. Seed segment-specific categories & products
  const catIdByKey: Record<string, string> = {};
  const catRows = catalog.categories.map((c, idx) => {
    const id = `${slug}_cat_${c.key}`;
    catIdByKey[c.key] = id;
    return {
      id,
      tenantId: slug,
      name: c.name,
      order: idx + 1,
      isVisible: true,
      availableForDelivery: true,
      availableInStore: true,
      availableForKiosk: true,
    };
  });
  if (catRows.length > 0) {
    await withDbRetry(() => db.insert(categories).values(catRows).onConflictDoNothing());
  }

  const prodRows = catalog.products.map((p, idx) => ({
    id: `${slug}_prod_${idx + 1}`,
    tenantId: slug,
    categoryId: catIdByKey[p.catKey] || catRows[0]?.id,
    name: p.name,
    description: p.description,
    price: p.price,
    imageUrl: '',
    isActive: true,
    isAddon: false,
    isFlavor: false,
    addonIds: [] as string[],
    flavorIds: [] as string[],
    externalId: String(1001 + idx),
    availableForDelivery: true,
    availableInStore: true,
    availableForKiosk: true,
  }));
  if (prodRows.length > 0) {
    await withDbRetry(() => db.insert(products).values(prodRows).onConflictDoNothing());
  }

  // 5. Seed starter tables, delivery zones & drivers
  const tableRows = Array.from({ length: 6 }, (_, i) => ({
    id: `${slug}_table_${i + 1}`,
    tenantId: slug,
    number: i + 1,
    name: `Mesa ${String(i + 1).padStart(2, '0')}`,
    section: 'Salão Principal',
    capacity: 4,
    status: 'available',
    isActive: true,
    createdAt: now + i,
  }));
  await withDbRetry(() => db.insert(restaurantTables).values(tableRows).onConflictDoNothing());

  await withDbRetry(() =>
    db
      .insert(deliveryZones)
      .values([
        { id: `${slug}_zone_1`, tenantId: slug, neighborhood: 'Centro', cepStart: '01000000', cepEnd: '01099999', fee: 5, isActive: true, createdAt: now },
        { id: `${slug}_zone_2`, tenantId: slug, neighborhood: 'Região Próxima', cepStart: '01100000', cepEnd: '01999999', fee: 8, isActive: true, createdAt: now + 1 },
      ])
      .onConflictDoNothing()
  );

  await withDbRetry(() =>
    db
      .insert(drivers)
      .values([
        { id: `${slug}_driver_1`, tenantId: slug, name: 'Entregador Padrão', phone: '11999990000', vehicle: 'Moto', pixKey: '', status: 'available', pinCode: '1234', createdAt: now },
      ])
      .onConflictDoNothing()
  );

  await withDbRetry(() =>
    db
      .insert(freshBatchPresets)
      .values([
        { id: `${slug}_preset_1`, tenantId: slug, short: 'Fornada Quentinha', label: 'Novidade saindo quentinha agora!', icon: '🔥', sortOrder: 1, createdAt: now },
        { id: `${slug}_preset_2`, tenantId: slug, short: 'Promoção Relâmpago', label: 'Confira nossas ofertas especiais no balcão!', icon: '⭐', sortOrder: 2, createdAt: now + 1 },
      ])
      .onConflictDoNothing()
  );

  return { tenant: createdTenant, adminUid };
}

export async function ensureDefaultTenantsSeeded() {
  try {
    const existing = await db.select().from(tenants).where(eq(tenants.id, 'default')).limit(1);
    if (existing.length === 0) {
      const now = Date.now();
      await db
        .insert(tenants)
        .values({
          id: 'default',
          slug: 'default',
          name: 'Eu Adoro Isso (Loja Demo)',
          segment: 'padaria',
          ownerName: 'Administrador Master',
          ownerEmail: PLATFORM_MASTER_EMAIL,
          ownerPhone: '',
          plan: 'enterprise',
          status: 'active',
          monthlyPrice: 397,
          trialEndsAt: now + 365 * 24 * 60 * 60 * 1000,
          maxProducts: 5000,
          logoUrl: '/logo.svg',
          themeColor: '#e6a800',
          customDomain: '',
          createdAt: now,
        })
        .onConflictDoNothing();
      console.log('[SaaS] Tenant padrão "default" garantido na tabela tenants.');
    }

    // Se SUPERADMIN_PASSWORD estiver configurada (ex: Railway), garante a conta master no PostgreSQL
    const superAdminPassword = (process.env.SUPERADMIN_PASSWORD || '').trim();
    if (superAdminPassword.length >= 6) {
      const existingMaster = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, PLATFORM_MASTER_EMAIL))
        .limit(1);
      if (existingMaster.length === 0) {
        await db
          .insert(users)
          .values({
            tenantId: 'default',
            uid: `saas_master_${crypto.randomBytes(6).toString('hex')}`,
            email: PLATFORM_MASTER_EMAIL,
            password: hashPassword(superAdminPassword),
            name: 'Super Admin',
            role: 'master',
          })
          .onConflictDoNothing();
        console.log(`[SaaS] Conta Super Admin (${PLATFORM_MASTER_EMAIL}) criada automaticamente.`);
      }
    }
  } catch (err) {
    console.error('[SaaS] Erro ao verificar tenant padrão:', err);
  }
}

// ---------------------------------------------------------------------------
// Live tenant-scoped ephemeral state (TV events, Fresh Batch)
// ---------------------------------------------------------------------------
const tenantTvEvents = new Map<string, { lastCall: any; lastTableOrder: any }>();
const tenantFreshBatch = new Map<string, any>();

function getTenantTvState(tenantId: string) {
  if (!tenantTvEvents.has(tenantId)) {
    tenantTvEvents.set(tenantId, { lastCall: null, lastTableOrder: null });
  }
  return tenantTvEvents.get(tenantId)!;
}

// Helper for AI Assistant to read a specific tenant's live catalog from Cloud SQL
export async function getTenantLiveDbState(tenantId: string) {
  const [siRows, catRows, prodRows] = await Promise.all([
    db.select().from(storeInfo).where(eq(storeInfo.tenantId, tenantId)).limit(1),
    db.select().from(categories).where(eq(categories.tenantId, tenantId)).orderBy(asc(categories.order)),
    db.select().from(products).where(eq(products.tenantId, tenantId)),
  ]);
  return {
    storeInfo: siRows[0] || {},
    categories: catRows,
    products: prodRows,
  };
}

// ---------------------------------------------------------------------------
// Setup All SaaS Platform Routes + Multi-Tenant Cloud SQL Router
// ---------------------------------------------------------------------------
export function setupSaasRoutes(app: express.Express, broadcastSync: (target?: string) => void) {
  // 1. Public Plans
  app.get('/api/saas/plans', (_req: Request, res: Response) => {
    res.json({ plans: SAAS_PLANS });
  });

  // 2. Public Directory of Active/Trial Storefronts (No PII!)
  app.get('/api/saas/public-stores', async (_req: Request, res: Response) => {
    try {
      const [allTenants, allProds] = await Promise.all([
        withDbRetry(() => db.select().from(tenants).orderBy(desc(tenants.createdAt))),
        withDbRetry(() => db.select({ tenantId: products.tenantId }).from(products)),
      ]);

      const prodCounts: Record<string, number> = {};
      for (const p of allProds) {
        prodCounts[p.tenantId] = (prodCounts[p.tenantId] || 0) + 1;
      }

      const publicList = allTenants
        .filter((t) => t.status !== 'suspended')
        .map((t) => ({
          id: t.id,
          slug: t.slug,
          name: t.name,
          segment: t.segment,
          plan: t.plan,
          status: t.status,
          themeColor: t.themeColor || '#c2410c',
          logoUrl: t.logoUrl || '/logo.svg',
          productsCount: prodCounts[t.id] || 0,
          menuPath: t.id === 'default' ? '/cardapio' : `/s/${t.slug}`,
          adminPath: t.id === 'default' ? '/admin' : `/s/${t.slug}/admin`,
          totemPath: t.id === 'default' ? '/totem' : `/s/${t.slug}/totem`,
          tvPath: t.id === 'default' ? '/tv' : `/s/${t.slug}/tv`,
        }));

      res.json({ stores: publicList });
    } catch (err) {
      console.error('[SaaS] Erro ao listar lojas públicas:', err);
      res.status(500).json({ error: 'Falha ao carregar lojas.' });
    }
  });

  // 3. Slug Availability Check
  app.get('/api/saas/check-slug/:slug', async (req: Request, res: Response) => {
    const slug = sanitizeSlug(req.params.slug);
    const validation = validateSlug(slug);
    if (!validation.ok) {
      return res.json({ available: false, slug, error: validation.error });
    }
    try {
      const existing = await withDbRetry(() =>
        db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug)).limit(1)
      );
      res.json({
        available: existing.length === 0,
        slug,
        error: existing.length > 0 ? 'Este endereço já está em uso por outra loja.' : undefined,
      });
    } catch {
      res.status(500).json({ available: false, slug, error: 'Erro ao verificar disponibilidade.' });
    }
  });

  // 4. Public Tenant Gate / Metadata (used by TenantRouteGuard)
  app.get('/api/saas/tenants/:slug/public', async (req: Request, res: Response) => {
    const slug = sanitizeSlug(req.params.slug);
    if (!slug) return res.status(404).json({ error: 'Loja não encontrada.' });
    try {
      const found = await withDbRetry(() =>
        db.select().from(tenants).where(eq(tenants.slug, slug)).limit(1)
      );
      if (found.length === 0) {
        return res.status(404).json({ error: 'Loja não encontrada.' });
      }
      const t = found[0];
      const now = Date.now();
      const trialExpired = t.status === 'trial' && t.trialEndsAt < now;
      const daysRemaining = Math.max(0, Math.ceil((t.trialEndsAt - now) / (24 * 60 * 60 * 1000)));
      res.json({
        id: t.id,
        slug: t.slug,
        name: t.name,
        segment: t.segment,
        plan: t.plan,
        status: t.status,
        trialExpired,
        daysRemaining,
        themeColor: t.themeColor || '#c2410c',
        logoUrl: t.logoUrl || '/logo.svg',
      });
    } catch {
      res.status(500).json({ error: 'Erro ao consultar loja.' });
    }
  });

  // 5. Self-Service Tenant Registration
  app.post('/api/saas/register', async (req: Request, res: Response) => {
    try {
      const { companyName, slug: rawSlug, segment, ownerName, ownerEmail, ownerPhone, password, plan, themeColor } = req.body || {};

      if (!companyName || String(companyName).trim().length < 2) {
        return res.status(400).json({ error: 'Informe o nome do estabelecimento.' });
      }
      const slug = sanitizeSlug(rawSlug || companyName);
      const slugCheck = validateSlug(slug);
      if (!slugCheck.ok) {
        return res.status(400).json({ error: slugCheck.error });
      }
      const email = String(ownerEmail || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Informe um e-mail válido.' });
      }
      if (!password || String(password).length < 6) {
        return res.status(400).json({ error: 'A senha deve ter no mínimo 6 caracteres.' });
      }

      const existingSlug = await withDbRetry(() =>
        db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug)).limit(1)
      );
      if (existingSlug.length > 0) {
        return res.status(409).json({ error: 'Este endereço de loja já está em uso. Escolha outro.' });
      }

      const existingEmail = await withDbRetry(() =>
        db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
      );
      if (existingEmail.length > 0) {
        return res.status(409).json({ error: 'Este e-mail já está cadastrado. Faça login para acessar seu painel.' });
      }

      const { tenant, adminUid } = await provisionTenantInCloudSql({
        slug,
        name: String(companyName).trim(),
        segment: String(segment || 'padaria'),
        ownerName: String(ownerName || companyName).trim(),
        ownerEmail: email,
        ownerPhone: String(ownerPhone || ''),
        password: String(password),
        plan: plan || 'pro',
        status: 'trial',
        themeColor,
      });

      const token = signSaasToken({
        uid: adminUid,
        email,
        name: String(ownerName || companyName).trim(),
        role: 'admin',
        tenantId: tenant.id,
      });

      res.status(201).json({
        success: true,
        token,
        user: {
          uid: adminUid,
          email,
          name: String(ownerName || companyName).trim(),
          role: 'admin',
          tenantId: tenant.id,
          isSuperAdmin: false,
        },
        tenant,
      });
    } catch (err: any) {
      console.error('[SaaS] Erro ao criar loja:', err);
      res.status(500).json({ error: 'Não foi possível criar sua loja agora. Tente novamente.' });
    }
  });

  // 6. Unified SaaS Login (Email + Password)
  app.post('/api/saas/login', async (req: Request, res: Response) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');

      if (!email || !password) {
        return res.status(400).json({ error: 'Informe e-mail e senha.' });
      }

      const found = await withDbRetry(() =>
        db.select().from(users).where(eq(users.email, email)).limit(1)
      );
      if (found.length === 0) {
        return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
      }

      const user = found[0];
      if (!verifyPassword(password, user.password)) {
        return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
      }

      // Upgrade legacy plaintext password to scrypt hash seamlessly on login
      if (user.password && !user.password.startsWith('scrypt$')) {
        await db.update(users).set({ password: hashPassword(password) }).where(eq(users.id, user.id)).catch(() => {});
      }

      const isSuperAdmin = user.role === 'master' || user.email.toLowerCase() === PLATFORM_MASTER_EMAIL;
      const role = isSuperAdmin ? 'master' : ((user.role as any) || 'admin');

      const token = signSaasToken({
        uid: user.uid,
        email: user.email,
        name: user.name || user.email.split('@')[0],
        role,
        tenantId: user.tenantId || 'default',
      });

      const tenantRows = await withDbRetry(() =>
        db.select().from(tenants).where(eq(tenants.id, user.tenantId || 'default')).limit(1)
      );

      res.json({
        success: true,
        token,
        user: {
          uid: user.uid,
          email: user.email,
          name: user.name || user.email.split('@')[0],
          role,
          tenantId: user.tenantId || 'default',
          isSuperAdmin,
        },
        tenant: tenantRows[0] || null,
      });
    } catch (err) {
      console.error('[SaaS] Erro no login:', err);
      res.status(500).json({ error: 'Erro interno ao fazer login.' });
    }
  });

  // 7. Current Authenticated SaaS Session
  app.get('/api/saas/me', async (req: Request, res: Response) => {
    const actor = await resolveActorFromRequest(req);
    if (!actor) {
      return res.status(401).json({ error: 'Sessão inválida ou expirada.' });
    }
    const tenantRows = await withDbRetry(() =>
      db.select().from(tenants).where(eq(tenants.id, actor.tenantId)).limit(1)
    ).catch(() => []);

    res.json({
      user: actor,
      tenant: tenantRows[0] || null,
    });
  });

  // -------------------------------------------------------------------------
  // Super Admin Protected Routes (/api/saas/superadmin/*)
  // -------------------------------------------------------------------------
  app.get('/api/saas/superadmin/overview', requireSuperAdmin, async (_req: Request, res: Response) => {
    try {
      const [allTenants, allOrders, allProducts, allCustomers] = await Promise.all([
        withDbRetry(() => db.select().from(tenants).orderBy(desc(tenants.createdAt))),
        withDbRetry(() => db.select({ tenantId: orders.tenantId, total: orders.total, status: orders.status }).from(orders)),
        withDbRetry(() => db.select({ tenantId: products.tenantId }).from(products)),
        withDbRetry(() => db.select({ tenantId: customers.tenantId }).from(customers)),
      ]);

      const statsByTenant: Record<string, { orders: number; revenue: number; products: number; customers: number }> = {};
      for (const t of allTenants) {
        statsByTenant[t.id] = { orders: 0, revenue: 0, products: 0, customers: 0 };
      }

      let totalOrders = 0;
      let totalGmv = 0;
      for (const o of allOrders) {
        if (!statsByTenant[o.tenantId]) statsByTenant[o.tenantId] = { orders: 0, revenue: 0, products: 0, customers: 0 };
        statsByTenant[o.tenantId].orders += 1;
        totalOrders += 1;
        if (o.status !== 'cancelled') {
          const val = Number(o.total) || 0;
          statsByTenant[o.tenantId].revenue += val;
          totalGmv += val;
        }
      }
      for (const p of allProducts) {
        if (statsByTenant[p.tenantId]) statsByTenant[p.tenantId].products += 1;
      }
      for (const c of allCustomers) {
        if (statsByTenant[c.tenantId]) statsByTenant[c.tenantId].customers += 1;
      }

      const activeTenants = allTenants.filter((t) => t.status === 'active');
      const trialTenants = allTenants.filter((t) => t.status === 'trial');
      const suspendedTenants = allTenants.filter((t) => t.status === 'suspended');
      const mrr = activeTenants.reduce((acc, t) => acc + (Number(t.monthlyPrice) || 0), 0);

      const enrichedTenants = allTenants.map((t) => ({
        ...t,
        stats: statsByTenant[t.id] || { orders: 0, revenue: 0, products: 0, customers: 0 },
      }));

      res.json({
        kpis: {
          totalTenants: allTenants.length,
          activeTenants: activeTenants.length,
          trialTenants: trialTenants.length,
          suspendedTenants: suspendedTenants.length,
          mrr,
          totalOrders,
          totalGmv,
          totalProducts: allProducts.length,
          totalCustomers: allCustomers.length,
        },
        tenants: enrichedTenants,
        plans: SAAS_PLANS,
      });
    } catch (err) {
      console.error('[SuperAdmin] Erro no overview:', err);
      res.status(500).json({ error: 'Falha ao carregar métricas da plataforma.' });
    }
  });

  app.post('/api/saas/superadmin/tenants', requireSuperAdmin, async (req: Request, res: Response) => {
    try {
      const { name, slug: rawSlug, segment, ownerName, ownerEmail, ownerPhone, password, plan, status, themeColor } = req.body || {};
      if (!name || String(name).trim().length < 2) {
        return res.status(400).json({ error: 'Nome da loja é obrigatório.' });
      }
      const slug = sanitizeSlug(rawSlug || name);
      const slugCheck = validateSlug(slug);
      if (!slugCheck.ok) return res.status(400).json({ error: slugCheck.error });

      const email = String(ownerEmail || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'E-mail do responsável inválido.' });
      }
      const pwd = String(password || '123456');
      if (pwd.length < 6) {
        return res.status(400).json({ error: 'Senha inicial deve ter no mínimo 6 caracteres.' });
      }

      const existing = await withDbRetry(() =>
        db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug)).limit(1)
      );
      if (existing.length > 0) {
        return res.status(409).json({ error: 'Slug já cadastrado.' });
      }

      const { tenant } = await provisionTenantInCloudSql({
        slug,
        name: String(name).trim(),
        segment: String(segment || 'padaria'),
        ownerName: String(ownerName || name).trim(),
        ownerEmail: email,
        ownerPhone: String(ownerPhone || ''),
        password: pwd,
        plan: plan || 'pro',
        status: status || 'active',
        themeColor,
      });

      res.status(201).json({ success: true, tenant });
    } catch (err) {
      console.error('[SuperAdmin] Erro ao criar loja:', err);
      res.status(500).json({ error: 'Erro ao criar loja.' });
    }
  });

  app.patch('/api/saas/superadmin/tenants/:id', requireSuperAdmin, async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || '').trim();
      const existing = await withDbRetry(() =>
        db.select().from(tenants).where(eq(tenants.id, id)).limit(1)
      );
      if (existing.length === 0) {
        return res.status(404).json({ error: 'Loja não encontrada.' });
      }

      const patch: Record<string, any> = {};
      if (req.body.status && ['trial', 'active', 'suspended'].includes(req.body.status)) {
        patch.status = req.body.status;
      }
      if (req.body.plan && PLAN_MAP[req.body.plan as SaasPlan['id']]) {
        const plan = PLAN_MAP[req.body.plan as SaasPlan['id']];
        patch.plan = plan.id;
        patch.monthlyPrice = plan.monthlyPrice;
        patch.maxProducts = plan.maxProducts;
      }
      if (typeof req.body.extendTrialDays === 'number' && req.body.extendTrialDays > 0) {
        const base = Math.max(Date.now(), Number(existing[0].trialEndsAt) || Date.now());
        patch.trialEndsAt = base + req.body.extendTrialDays * 24 * 60 * 60 * 1000;
        if (existing[0].status === 'suspended') patch.status = 'trial';
      }
      if (typeof req.body.name === 'string' && req.body.name.trim().length >= 2) {
        patch.name = req.body.name.trim();
      }
      if (typeof req.body.customDomain === 'string') {
        patch.customDomain = req.body.customDomain.trim().toLowerCase();
      }

      const [updated] = await withDbRetry(() =>
        db.update(tenants).set(patch).where(eq(tenants.id, id)).returning()
      );
      res.json({ success: true, tenant: updated });
    } catch (err) {
      console.error('[SuperAdmin] Erro ao atualizar loja:', err);
      res.status(500).json({ error: 'Erro ao atualizar loja.' });
    }
  });

  app.delete('/api/saas/superadmin/tenants/:id', requireSuperAdmin, async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || '').trim();
      if (id === 'default') {
        return res.status(400).json({ error: 'A loja demo padrão não pode ser excluída.' });
      }

      // Delete all tenant-scoped rows cleanly in FK order
      await withDbRetry(() => db.delete(customerAddresses).where(eq(customerAddresses.tenantId, id)));
      await withDbRetry(() => db.delete(orders).where(eq(orders.tenantId, id)));
      await withDbRetry(() => db.delete(customers).where(eq(customers.tenantId, id)));
      await withDbRetry(() => db.delete(products).where(eq(products.tenantId, id)));
      await withDbRetry(() => db.delete(categories).where(eq(categories.tenantId, id)));
      await withDbRetry(() => db.delete(restaurantTables).where(eq(restaurantTables.tenantId, id)));
      await withDbRetry(() => db.delete(tableCalls).where(eq(tableCalls.tenantId, id)));
      await withDbRetry(() => db.delete(tvMedia).where(eq(tvMedia.tenantId, id)));
      await withDbRetry(() => db.delete(drivers).where(eq(drivers.tenantId, id)));
      await withDbRetry(() => db.delete(deliveryZones).where(eq(deliveryZones.tenantId, id)));
      await withDbRetry(() => db.delete(coupons).where(eq(coupons.tenantId, id)));
      await withDbRetry(() => db.delete(freshBatchSchedules).where(eq(freshBatchSchedules.tenantId, id)));
      await withDbRetry(() => db.delete(freshBatchPresets).where(eq(freshBatchPresets.tenantId, id)));
      await withDbRetry(() => db.delete(appInstalls).where(eq(appInstalls.tenantId, id)));
      await withDbRetry(() => db.delete(loyaltyTransactions).where(eq(loyaltyTransactions.tenantId, id)));
      await withDbRetry(() => db.delete(loyaltyConfigs).where(eq(loyaltyConfigs.tenantId, id)));
      await withDbRetry(() => db.delete(crmCampaigns).where(eq(crmCampaigns.tenantId, id)));
      await withDbRetry(() => db.delete(whatsappBotConfigs).where(eq(whatsappBotConfigs.tenantId, id)));
      await withDbRetry(() => db.delete(totemBackups).where(eq(totemBackups.tenantId, id)));
      await withDbRetry(() => db.delete(storeInfo).where(eq(storeInfo.tenantId, id)));
      await withDbRetry(() => db.delete(users).where(eq(users.tenantId, id)));
      await withDbRetry(() => db.delete(tenants).where(eq(tenants.id, id)));

      tenantTvEvents.delete(id);
      tenantFreshBatch.delete(id);

      res.json({ success: true });
    } catch (err) {
      console.error('[SuperAdmin] Erro ao excluir loja:', err);
      res.status(500).json({ error: 'Erro ao excluir loja.' });
    }
  });

  // -------------------------------------------------------------------------
  // Multi-Tenant Cloud SQL Router for /api/db/* (Strict Isolation per Tenant)
  // Any non-default tenant (X-Tenant-Id != 'default' && != 'main') is handled
  // directly against Cloud SQL scoped by tenant_id.
  // -------------------------------------------------------------------------
  const tenantDbRouter = express.Router();

  const resolveNonDefaultTenant = (req: Request): string | null => {
    let raw = String(req.headers['x-tenant-id'] || req.query.tenant || '').trim().toLowerCase();
    if (!raw && typeof req.headers.referer === 'string') {
      try {
        const refUrl = new URL(req.headers.referer);
        const match = refUrl.pathname.match(/^\/s\/([a-z0-9][a-z0-9-]{1,39})(?:\/|$)/i);
        if (match && match[1]) {
          raw = match[1].toLowerCase();
        }
      } catch {
        // ignore invalid referer
      }
    }
    if (!raw || raw === 'default' || raw === 'main') return null;
    if (!/^[a-z0-9_-]{2,64}$/.test(raw)) return null;
    return raw;
  };

  // Mount interceptor on /api/db
  app.use('/api/db', (req: Request, res: Response, next: NextFunction) => {
    const tenantId = resolveNonDefaultTenant(req);
    if (!tenantId) {
      return next(); // Default demo tenant falls through to existing dbRoutes.ts
    }
    (req as any).resolvedTenantId = tenantId;
    return tenantDbRouter(req, res, next);
  });

  const getTid = (req: Request) => String((req as any).resolvedTenantId);

  // Store Info
  tenantDbRouter.get('/store-info', async (req, res) => {
    try {
      const tid = getTid(req);
      const rows = await withDbRetry(() => db.select().from(storeInfo).where(eq(storeInfo.tenantId, tid)).limit(1));
      res.json(rows[0] || { id: `store_${tid}`, tenantId: tid, name: tid });
    } catch {
      res.status(500).json({ error: 'Erro ao carregar dados da loja.' });
    }
  });

  tenantDbRouter.put('/store-info', async (req, res) => {
    try {
      const tid = getTid(req);
      const body = { ...(req.body || {}) };
      delete body.id;
      delete body.tenantId;
      // Block any Pão Mania legacy leakage
      if (body.ntfyTopic && String(body.ntfyTopic).toLowerCase().includes('paomania')) {
        body.ntfyTopic = `euadoroisso_${tid.replace(/-/g, '_')}`;
      }
      if (body.networkPrinterIp === '192.168.0.90') {
        body.networkPrinterIp = '';
      }

      const existing = await withDbRetry(() => db.select().from(storeInfo).where(eq(storeInfo.tenantId, tid)).limit(1));
      let saved: any;
      if (existing.length > 0) {
        const [updated] = await withDbRetry(() =>
          db.update(storeInfo).set(body).where(eq(storeInfo.id, existing[0].id)).returning()
        );
        saved = updated;
      } else {
        const [inserted] = await withDbRetry(() =>
          db.insert(storeInfo).values({ ...body, id: `store_${tid}`, tenantId: tid }).returning()
        );
        saved = inserted;
      }

      // Sync branding back to tenants table
      const tenantPatch: Record<string, any> = {};
      if (saved?.name) tenantPatch.name = saved.name;
      if (saved?.themeColor) tenantPatch.themeColor = saved.themeColor;
      if (saved?.logoUrl) tenantPatch.logoUrl = saved.logoUrl;
      if (Object.keys(tenantPatch).length > 0) {
        await db.update(tenants).set(tenantPatch).where(eq(tenants.id, tid)).catch(() => {});
      }

      broadcastSync('store_info');
      res.json(saved);
    } catch (err) {
      console.error('[TenantDB] PUT store-info error:', err);
      res.status(500).json({ error: 'Erro ao salvar configurações da loja.' });
    }
  });

  // Categories
  tenantDbRouter.get('/categories', async (req, res) => {
    try {
      const tid = getTid(req);
      const rows = await withDbRetry(() =>
        db.select().from(categories).where(eq(categories.tenantId, tid)).orderBy(asc(categories.order))
      );
      res.json(rows);
    } catch {
      res.status(500).json({ error: 'Erro ao carregar categorias.' });
    }
  });

  tenantDbRouter.post('/categories', async (req, res) => {
    try {
      const tid = getTid(req);
      const b = req.body || {};
      const id = b.id && String(b.id).startsWith(`${tid}_`) ? String(b.id) : `${tid}_cat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const payload = {
        id,
        tenantId: tid,
        name: String(b.name || 'Nova Categoria'),
        order: Number(b.order) || 0,
        externalId: b.externalId || null,
        isVisible: b.isVisible !== false,
        availableForDelivery: b.availableForDelivery !== false,
        availableInStore: b.availableInStore !== false,
        availableForKiosk: b.availableForKiosk !== false,
      };
      const [saved] = await withDbRetry(() =>
        db.insert(categories).values(payload).onConflictDoUpdate({ target: categories.id, set: payload }).returning()
      );
      broadcastSync('categories');
      res.status(201).json(saved);
    } catch {
      res.status(500).json({ error: 'Erro ao criar categoria.' });
    }
  });

  tenantDbRouter.put('/categories/:id', async (req, res) => {
    try {
      const tid = getTid(req);
      const b = { ...(req.body || {}) };
      delete b.id;
      delete b.tenantId;
      const [saved] = await withDbRetry(() =>
        db.update(categories).set(b).where(and(eq(categories.id, req.params.id), eq(categories.tenantId, tid))).returning()
      );
      broadcastSync('categories');
      res.json(saved || { id: req.params.id, ...b });
    } catch {
      res.status(500).json({ error: 'Erro ao atualizar categoria.' });
    }
  });

  tenantDbRouter.delete('/categories/:id', async (req, res) => {
    try {
      const tid = getTid(req);
      await withDbRetry(() =>
        db.delete(categories).where(and(eq(categories.id, req.params.id), eq(categories.tenantId, tid)))
      );
      broadcastSync('categories');
      res.json({ success: true });
    } catch {
      res.status(500).json({ error: 'Erro ao excluir categoria.' });
    }
  });

  // Products
  tenantDbRouter.get('/products', async (req, res) => {
    try {
      const tid = getTid(req);
      const rows = await withDbRetry(() => db.select().from(products).where(eq(products.tenantId, tid)));
      res.json(rows);
    } catch {
      res.status(500).json({ error: 'Erro ao carregar produtos.' });
    }
  });

  tenantDbRouter.post('/products', async (req, res) => {
    try {
      const tid = getTid(req);
      const b = req.body || {};
      const id = b.id && String(b.id).startsWith(`${tid}_`) ? String(b.id) : `${tid}_prod_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const payload = {
        id,
        tenantId: tid,
        categoryId: b.categoryId || null,
        name: String(b.name || 'Novo Produto'),
        description: String(b.description || ''),
        price: Number(b.price) || 0,
        imageUrl: String(b.imageUrl || ''),
        isActive: b.isActive !== false,
        isAddon: Boolean(b.isAddon),
        isFlavor: Boolean(b.isFlavor),
        addonIds: Array.isArray(b.addonIds) ? b.addonIds : [],
        maxAddons: Number(b.maxAddons) || 0,
        flavorIds: Array.isArray(b.flavorIds) ? b.flavorIds : [],
        externalId: b.externalId || null,
        stock: b.stock !== undefined && b.stock !== null ? Number(b.stock) : null,
        availableForDelivery: b.availableForDelivery !== false,
        availableInStore: b.availableInStore !== false,
        availableForKiosk: b.availableForKiosk !== false,
      };
      const [saved] = await withDbRetry(() =>
        db.insert(products).values(payload).onConflictDoUpdate({ target: products.id, set: payload }).returning()
      );
      broadcastSync('products');
      res.status(201).json(saved);
    } catch {
      res.status(500).json({ error: 'Erro ao salvar produto.' });
    }
  });

  tenantDbRouter.post('/products/batch', async (req, res) => {
    try {
      const tid = getTid(req);
      const list = Array.isArray(req.body) ? req.body : req.body?.products || [];
      let savedCount = 0;
      for (const b of list) {
        const id = b.id && String(b.id).startsWith(`${tid}_`) ? String(b.id) : `${tid}_prod_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const payload = {
          id,
          tenantId: tid,
          categoryId: b.categoryId || null,
          name: String(b.name || 'Produto'),
          description: String(b.description || ''),
          price: Number(b.price) || 0,
          imageUrl: String(b.imageUrl || ''),
          isActive: b.isActive !== false,
          isAddon: Boolean(b.isAddon),
          isFlavor: Boolean(b.isFlavor),
          addonIds: Array.isArray(b.addonIds) ? b.addonIds : [],
          maxAddons: Number(b.maxAddons) || 0,
          flavorIds: Array.isArray(b.flavorIds) ? b.flavorIds : [],
          externalId: b.externalId || null,
          stock: b.stock !== undefined && b.stock !== null ? Number(b.stock) : null,
          availableForDelivery: b.availableForDelivery !== false,
          availableInStore: b.availableInStore !== false,
          availableForKiosk: b.availableForKiosk !== false,
        };
        await withDbRetry(() =>
          db.insert(products).values(payload).onConflictDoUpdate({ target: products.id, set: payload })
        );
        savedCount++;
      }
      broadcastSync('products');
      res.json({ success: true, count: savedCount });
    } catch {
      res.status(500).json({ error: 'Erro ao importar produtos.' });
    }
  });

  tenantDbRouter.put('/products/:id', async (req, res) => {
    try {
      const tid = getTid(req);
      const b = { ...(req.body || {}) };
      delete b.id;
      delete b.tenantId;
      const [saved] = await withDbRetry(() =>
        db.update(products).set(b).where(and(eq(products.id, req.params.id), eq(products.tenantId, tid))).returning()
      );
      broadcastSync('products');
      res.json(saved || { id: req.params.id, ...b });
    } catch {
      res.status(500).json({ error: 'Erro ao atualizar produto.' });
    }
  });

  tenantDbRouter.delete('/products/:id', async (req, res) => {
    try {
      const tid = getTid(req);
      await withDbRetry(() =>
        db.delete(products).where(and(eq(products.id, req.params.id), eq(products.tenantId, tid)))
      );
      broadcastSync('products');
      res.json({ success: true });
    } catch {
      res.status(500).json({ error: 'Erro ao excluir produto.' });
    }
  });

  tenantDbRouter.post('/products/clean-barcodes', (_req, res) => {
    res.json({ success: true, cleaned: 0 });
  });

  // Orders
  tenantDbRouter.get('/orders', async (req, res) => {
    try {
      const tid = getTid(req);
      const rows = await withDbRetry(() =>
        db.select().from(orders).where(eq(orders.tenantId, tid)).orderBy(desc(orders.createdAt))
      );
      res.json(rows);
    } catch {
      res.status(500).json({ error: 'Erro ao carregar pedidos.' });
    }
  });

  tenantDbRouter.post('/orders', async (req, res) => {
    try {
      const tid = getTid(req);
      const b = req.body || {};
      const id = b.id && String(b.id).startsWith(`${tid}_`) ? String(b.id) : `${tid}_ord_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      const payload = {
        id,
        tenantId: tid,
        items: b.items || [],
        total: Number(b.total) || 0,
        status: String(b.status || 'pending'),
        createdAt: Number(b.createdAt) || Date.now(),
        type: String(b.type || 'kiosk'),
        paymentMethod: String(b.paymentMethod || ''),
        customerName: String(b.customerName || ''),
        customerPhone: b.customerPhone || null,
        customerId: b.customerId || null,
        customerEmail: String(b.customerEmail || ''),
        customerCpf: String(b.customerCpf || ''),
        deliveryType: b.deliveryType || null,
        deliveryAddress: b.deliveryAddress || null,
        deliveryCep: String(b.deliveryCep || ''),
        deliveryNeighborhood: String(b.deliveryNeighborhood || ''),
        deliveryFee: Number(b.deliveryFee) || 0,
        tableNumber: b.tableNumber ? String(b.tableNumber) : null,
        tableId: b.tableId || null,
        driverId: b.driverId || null,
        driverName: b.driverName || null,
        deliveryStatus: String(b.deliveryStatus || 'pending'),
        scheduledTime: b.scheduledTime || null,
      };
      const [saved] = await withDbRetry(() =>
        db.insert(orders).values(payload).onConflictDoUpdate({ target: orders.id, set: payload }).returning()
      );
      broadcastSync('orders');
      res.status(201).json(saved);
    } catch (err) {
      console.error('[TenantDB] POST orders error:', err);
      res.status(500).json({ error: 'Erro ao registrar pedido.' });
    }
  });

  tenantDbRouter.post('/orders/batch', async (req, res) => {
    res.json({ success: true });
  });

  tenantDbRouter.put('/orders/:id', async (req, res) => {
    try {
      const tid = getTid(req);
      const b = { ...(req.body || {}) };
      delete b.id;
      delete b.tenantId;
      const [saved] = await withDbRetry(() =>
        db.update(orders).set(b).where(and(eq(orders.id, req.params.id), eq(orders.tenantId, tid))).returning()
      );
      broadcastSync('orders');
      res.json(saved || { id: req.params.id, ...b });
    } catch {
      res.status(500).json({ error: 'Erro ao atualizar pedido.' });
    }
  });

  tenantDbRouter.delete('/orders/:id', async (req, res) => {
    try {
      const tid = getTid(req);
      await withDbRetry(() =>
        db.delete(orders).where(and(eq(orders.id, req.params.id), eq(orders.tenantId, tid)))
      );
      broadcastSync('orders');
      res.json({ success: true });
    } catch {
      res.status(500).json({ error: 'Erro ao excluir pedido.' });
    }
  });

  tenantDbRouter.delete('/orders', async (req, res) => {
    try {
      const tid = getTid(req);
      await withDbRetry(() => db.delete(orders).where(eq(orders.tenantId, tid)));
      broadcastSync('orders');
      res.json({ success: true });
    } catch {
      res.status(500).json({ error: 'Erro ao limpar pedidos.' });
    }
  });

  // Delivery tracking actions for tenant
  tenantDbRouter.post('/orders/:id/assign-driver', async (req, res) => {
    try {
      const tid = getTid(req);
      const { driverId, driverName } = req.body || {};
      const [saved] = await withDbRetry(() =>
        db
          .update(orders)
          .set({ driverId, driverName, deliveryStatus: 'assigned' })
          .where(and(eq(orders.id, req.params.id), eq(orders.tenantId, tid)))
          .returning()
      );
      broadcastSync('orders');
      res.json({ success: true, order: saved });
    } catch {
      res.status(500).json({ error: 'Erro ao atribuir entregador.' });
    }
  });

  tenantDbRouter.post('/orders/:id/accept-delivery', async (req, res) => {
    try {
      const tid = getTid(req);
      const { driverId, driverName } = req.body || {};
      const [saved] = await withDbRetry(() =>
        db
          .update(orders)
          .set({
            driverId,
            driverName,
            status: 'out_for_delivery',
            deliveryStatus: 'in_transit',
            deliveryAcceptedAt: Date.now(),
          })
          .where(and(eq(orders.id, req.params.id), eq(orders.tenantId, tid)))
          .returning()
      );
      broadcastSync('orders');
      res.json({ success: true, order: saved });
    } catch {
      res.status(500).json({ error: 'Erro ao aceitar entrega.' });
    }
  });

  tenantDbRouter.post('/orders/:id/complete-delivery', async (req, res) => {
    try {
      const tid = getTid(req);
      const [saved] = await withDbRetry(() =>
        db
          .update(orders)
          .set({
            status: 'completed',
            deliveryStatus: 'delivered',
            deliveryCompletedAt: Date.now(),
          })
          .where(and(eq(orders.id, req.params.id), eq(orders.tenantId, tid)))
          .returning()
      );
      broadcastSync('orders');
      res.json({ success: true, order: saved });
    } catch {
      res.status(500).json({ error: 'Erro ao concluir entrega.' });
    }
  });

  tenantDbRouter.get('/orders/:id/tracking', async (req, res) => {
    try {
      const tid = getTid(req);
      const rows = await withDbRetry(() =>
        db.select().from(orders).where(and(eq(orders.id, req.params.id), eq(orders.tenantId, tid))).limit(1)
      );
      if (rows.length === 0) return res.status(404).json({ error: 'Pedido não encontrado.' });
      res.json({ order: rows[0] });
    } catch {
      res.status(500).json({ error: 'Erro ao consultar rastreamento.' });
    }
  });

  // Customers
  tenantDbRouter.get('/customers', async (req, res) => {
    try {
      const tid = getTid(req);
      const rows = await withDbRetry(() =>
        db.select().from(customers).where(eq(customers.tenantId, tid)).orderBy(desc(customers.createdAt))
      );
      res.json(rows);
    } catch {
      res.status(500).json({ error: 'Erro ao carregar clientes.' });
    }
  });

  tenantDbRouter.post('/customers', async (req, res) => {
    try {
      const tid = getTid(req);
      const b = req.body || {};
      const id = `${tid}_cust_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const payload = {
        id,
        tenantId: tid,
        name: String(b.name || 'Cliente'),
        phone: String(b.phone || ''),
        email: String(b.email || ''),
        cpf: String(b.cpf || ''),
        address: String(b.address || ''),
        street: String(b.street || ''),
        number: String(b.number || ''),
        complement: String(b.complement || ''),
        neighborhood: String(b.neighborhood || ''),
        cep: String(b.cep || ''),
        source: String(b.source || 'cadastro_cardapio'),
        totalOrders: Number(b.totalOrders) || 0,
        totalSpent: Number(b.totalSpent) || 0,
        createdAt: Number(b.createdAt) || Date.now(),
      };
      const [saved] = await withDbRetry(() => db.insert(customers).values(payload).returning());
      res.status(201).json(saved);
    } catch {
      res.status(500).json({ error: 'Erro ao salvar cliente.' });
    }
  });

  tenantDbRouter.put('/customers/:id', async (req, res) => {
    try {
      const tid = getTid(req);
      const b = { ...(req.body || {}) };
      delete b.id;
      delete b.tenantId;
      const [saved] = await withDbRetry(() =>
        db.update(customers).set(b).where(and(eq(customers.id, req.params.id), eq(customers.tenantId, tid))).returning()
      );
      res.json(saved || { id: req.params.id, ...b });
    } catch {
      res.status(500).json({ error: 'Erro ao atualizar cliente.' });
    }
  });

  tenantDbRouter.delete('/customers/:id', async (req, res) => {
    try {
      const tid = getTid(req);
      await withDbRetry(() => db.delete(customerAddresses).where(and(eq(customerAddresses.customerId, req.params.id), eq(customerAddresses.tenantId, tid))));
      await withDbRetry(() => db.delete(customers).where(and(eq(customers.id, req.params.id), eq(customers.tenantId, tid))));
      res.json({ success: true });
    } catch {
      res.status(500).json({ error: 'Erro ao excluir cliente.' });
    }
  });

  tenantDbRouter.post('/customer-register', async (req, res) => {
    try {
      const tid = getTid(req);
      const b = req.body || {};
      const phone = String(b.phone || '').replace(/\D/g, '');
      const id = `${tid}_cust_${Date.now()}`;
      const [saved] = await withDbRetry(() =>
        db
          .insert(customers)
          .values({
            id,
            tenantId: tid,
            name: String(b.name || 'Cliente'),
            phone,
            email: String(b.email || ''),
            cpf: String(b.cpf || ''),
            password: hashPassword(String(b.password || '123456')),
            address: String(b.address || ''),
            street: String(b.street || ''),
            number: String(b.number || ''),
            neighborhood: String(b.neighborhood || ''),
            cep: String(b.cep || ''),
            createdAt: Date.now(),
          })
          .returning()
      );
      const { password: _p, ...safe } = saved;
      res.status(201).json({ success: true, customer: safe });
    } catch {
      res.status(500).json({ error: 'Erro ao cadastrar cliente.' });
    }
  });

  tenantDbRouter.post('/customer-login', async (req, res) => {
    try {
      const tid = getTid(req);
      const phone = String(req.body?.phone || '').replace(/\D/g, '');
      const password = String(req.body?.password || '');
      const rows = await withDbRetry(() => db.select().from(customers).where(eq(customers.tenantId, tid)));
      const found = rows.find((c) => (c.phone || '').replace(/\D/g, '') === phone);
      if (!found || !verifyPassword(password, found.password)) {
        return res.status(401).json({ error: 'Telefone ou senha inválidos.' });
      }
      const { password: _p, ...safe } = found;
      res.json({ success: true, customer: safe });
    } catch {
      res.status(500).json({ error: 'Erro no login do cliente.' });
    }
  });

  tenantDbRouter.get('/customers/:id/addresses', async (req, res) => {
    const tid = getTid(req);
    const rows = await withDbRetry(() =>
      db.select().from(customerAddresses).where(and(eq(customerAddresses.customerId, req.params.id), eq(customerAddresses.tenantId, tid)))
    );
    res.json(rows);
  });

  tenantDbRouter.post('/customers/:id/addresses', async (req, res) => {
    const tid = getTid(req);
    const b = req.body || {};
    const [saved] = await withDbRetry(() =>
      db
        .insert(customerAddresses)
        .values({
          id: `${tid}_addr_${Date.now()}`,
          tenantId: tid,
          customerId: req.params.id,
          alias: String(b.alias || 'Casa'),
          street: String(b.street || ''),
          number: String(b.number || ''),
          complement: b.complement || '',
          neighborhood: String(b.neighborhood || ''),
          cep: String(b.cep || ''),
          reference: b.reference || '',
          isDefault: Boolean(b.isDefault),
          createdAt: Date.now(),
        })
        .returning()
    );
    res.status(201).json(saved);
  });

  tenantDbRouter.delete('/customers/addresses/:id', async (req, res) => {
    const tid = getTid(req);
    await withDbRetry(() => db.delete(customerAddresses).where(and(eq(customerAddresses.id, req.params.id), eq(customerAddresses.tenantId, tid))));
    res.json({ success: true });
  });

  tenantDbRouter.get('/customers/:id/orders', async (req, res) => {
    const tid = getTid(req);
    const rows = await withDbRetry(() =>
      db.select().from(orders).where(and(eq(orders.customerId, req.params.id), eq(orders.tenantId, tid))).orderBy(desc(orders.createdAt))
    );
    res.json(rows);
  });

  tenantDbRouter.post('/customers/sync-from-orders', (_req, res) => {
    res.json({ success: true, synced: 0 });
  });

  // Tables & Table Calls
  tenantDbRouter.get('/tables', async (req, res) => {
    const tid = getTid(req);
    const rows = await withDbRetry(() =>
      db.select().from(restaurantTables).where(eq(restaurantTables.tenantId, tid)).orderBy(asc(restaurantTables.number))
    );
    res.json(rows);
  });

  tenantDbRouter.post('/tables', async (req, res) => {
    const tid = getTid(req);
    const b = req.body || {};
    const [saved] = await withDbRetry(() =>
      db
        .insert(restaurantTables)
        .values({
          id: `${tid}_table_${Date.now()}`,
          tenantId: tid,
          number: Number(b.number) || 1,
          name: String(b.name || `Mesa ${b.number || 1}`),
          section: String(b.section || 'Salão Principal'),
          capacity: Number(b.capacity) || 4,
          status: String(b.status || 'available'),
          isActive: b.isActive !== false,
          createdAt: Date.now(),
        })
        .returning()
    );
    res.status(201).json(saved);
  });

  tenantDbRouter.post('/tables/batch', async (req, res) => {
    const tid = getTid(req);
    const count = Math.min(100, Math.max(1, Number(req.body?.count) || 5));
    const existing = await withDbRetry(() => db.select().from(restaurantTables).where(eq(restaurantTables.tenantId, tid)));
    const maxNum = existing.reduce((m, t) => Math.max(m, t.number || 0), 0);
    const created: any[] = [];
    for (let i = 1; i <= count; i++) {
      const n = maxNum + i;
      const [row] = await withDbRetry(() =>
        db
          .insert(restaurantTables)
          .values({
            id: `${tid}_table_${Date.now()}_${n}`,
            tenantId: tid,
            number: n,
            name: `Mesa ${String(n).padStart(2, '0')}`,
            section: String(req.body?.section || 'Salão Principal'),
            capacity: Number(req.body?.capacity) || 4,
            status: 'available',
            isActive: true,
            createdAt: Date.now() + i,
          })
          .returning()
      );
      created.push(row);
    }
    res.status(201).json(created);
  });

  tenantDbRouter.put('/tables/:id', async (req, res) => {
    const tid = getTid(req);
    const b = { ...(req.body || {}) };
    delete b.id;
    delete b.tenantId;
    const [saved] = await withDbRetry(() =>
      db.update(restaurantTables).set(b).where(and(eq(restaurantTables.id, req.params.id), eq(restaurantTables.tenantId, tid))).returning()
    );
    res.json(saved || { id: req.params.id, ...b });
  });

  tenantDbRouter.delete('/tables/:id', async (req, res) => {
    const tid = getTid(req);
    await withDbRetry(() => db.delete(restaurantTables).where(and(eq(restaurantTables.id, req.params.id), eq(restaurantTables.tenantId, tid))));
    res.json({ success: true });
  });

  tenantDbRouter.get('/tables/:tableNumber/open-bill', async (req, res) => {
    const tid = getTid(req);
    const tableNum = String(req.params.tableNumber);
    const rows = await withDbRetry(() =>
      db.select().from(orders).where(and(eq(orders.tenantId, tid), eq(orders.tableNumber, tableNum)))
    );
    const openOrders = rows.filter((o) => o.status !== 'completed' && o.status !== 'cancelled' && o.deliveryStatus !== 'bill_closed');
    const total = openOrders.reduce((s, o) => s + (Number(o.total) || 0), 0);
    res.json({ tableNumber: tableNum, orders: openOrders, total });
  });

  tenantDbRouter.post('/tables/:tableNumber/close-bill', async (req, res) => {
    const tid = getTid(req);
    const tableNum = String(req.params.tableNumber);
    await withDbRetry(() =>
      db
        .update(orders)
        .set({ status: 'completed', deliveryStatus: 'bill_closed' })
        .where(and(eq(orders.tenantId, tid), eq(orders.tableNumber, tableNum)))
    );
    res.json({ success: true });
  });

  tenantDbRouter.get('/table-calls', async (req, res) => {
    const tid = getTid(req);
    const rows = await withDbRetry(() =>
      db.select().from(tableCalls).where(eq(tableCalls.tenantId, tid)).orderBy(desc(tableCalls.createdAt))
    );
    res.json(rows);
  });

  tenantDbRouter.post('/table-calls', async (req, res) => {
    const tid = getTid(req);
    const b = req.body || {};
    const [saved] = await withDbRetry(() =>
      db
        .insert(tableCalls)
        .values({
          id: `${tid}_call_${Date.now()}`,
          tenantId: tid,
          tableNumber: String(b.tableNumber || '1'),
          callType: String(b.callType || 'attendant'),
          paymentPreference: String(b.paymentPreference || ''),
          note: String(b.note || ''),
          billTotal: Number(b.billTotal) || 0,
          splitCount: Number(b.splitCount) || 1,
          status: 'pending',
          createdAt: Date.now(),
        })
        .returning()
    );
    res.status(201).json(saved);
  });

  tenantDbRouter.patch('/table-calls/:id', async (req, res) => {
    const tid = getTid(req);
    const [saved] = await withDbRetry(() =>
      db
        .update(tableCalls)
        .set({ status: String(req.body?.status || 'resolved'), resolvedAt: Date.now() })
        .where(and(eq(tableCalls.id, req.params.id), eq(tableCalls.tenantId, tid)))
        .returning()
    );
    res.json(saved || { id: req.params.id, status: 'resolved' });
  });

  // TV Media & Events
  tenantDbRouter.get('/tv-media', async (req, res) => {
    const tid = getTid(req);
    const rows = await withDbRetry(() =>
      db.select().from(tvMedia).where(eq(tvMedia.tenantId, tid)).orderBy(asc(tvMedia.order))
    );
    res.json(rows);
  });

  tenantDbRouter.post('/tv-media', async (req, res) => {
    const tid = getTid(req);
    const b = req.body || {};
    const [saved] = await withDbRetry(() =>
      db
        .insert(tvMedia)
        .values({
          id: `${tid}_media_${Date.now()}`,
          tenantId: tid,
          title: String(b.title || 'Mídia'),
          type: String(b.type || 'image'),
          url: String(b.url || ''),
          durationSeconds: Number(b.durationSeconds) || 15,
          order: Number(b.order) || 0,
          showCaptions: Boolean(b.showCaptions),
          fitMode: String(b.fitMode || 'fit'),
          isActive: b.isActive !== false,
        })
        .returning()
    );
    res.status(201).json(saved);
  });

  tenantDbRouter.put('/tv-media/:id', async (req, res) => {
    const tid = getTid(req);
    const b = { ...(req.body || {}) };
    delete b.id;
    delete b.tenantId;
    const [saved] = await withDbRetry(() =>
      db.update(tvMedia).set(b).where(and(eq(tvMedia.id, req.params.id), eq(tvMedia.tenantId, tid))).returning()
    );
    res.json(saved || { id: req.params.id, ...b });
  });

  tenantDbRouter.delete('/tv-media/:id', async (req, res) => {
    const tid = getTid(req);
    await withDbRetry(() => db.delete(tvMedia).where(and(eq(tvMedia.id, req.params.id), eq(tvMedia.tenantId, tid))));
    res.json({ success: true });
  });

  tenantDbRouter.get('/tv-events', (req, res) => {
    const state = getTenantTvState(getTid(req));
    res.json(state);
  });

  tenantDbRouter.get('/tv-call-order', (req, res) => {
    res.json(getTenantTvState(getTid(req)).lastCall || null);
  });

  tenantDbRouter.post('/tv-call-order', (req, res) => {
    const state = getTenantTvState(getTid(req));
    state.lastCall = { ...(req.body || {}), timestamp: Date.now() };
    res.json({ success: true, call: state.lastCall });
  });

  tenantDbRouter.get('/tv-table-order', (req, res) => {
    res.json(getTenantTvState(getTid(req)).lastTableOrder || null);
  });

  tenantDbRouter.post('/tv-table-order', (req, res) => {
    const state = getTenantTvState(getTid(req));
    state.lastTableOrder = { ...(req.body || {}), timestamp: Date.now() };
    res.json({ success: true, tableOrder: state.lastTableOrder });
  });

  // Fresh Batch (Fornada Quentinha)
  tenantDbRouter.get('/fresh-batch', (req, res) => {
    const fb = tenantFreshBatch.get(getTid(req)) || null;
    if (fb && fb.expiresAt && fb.expiresAt < Date.now()) {
      tenantFreshBatch.delete(getTid(req));
      return res.json(null);
    }
    res.json(fb);
  });

  tenantDbRouter.post('/fresh-batch', (req, res) => {
    const tid = getTid(req);
    const durationMin = Number(req.body?.durationMinutes) || 10;
    const payload = {
      ...(req.body || {}),
      active: true,
      startedAt: Date.now(),
      expiresAt: Date.now() + durationMin * 60 * 1000,
    };
    tenantFreshBatch.set(tid, payload);
    res.json(payload);
  });

  tenantDbRouter.delete('/fresh-batch', (req, res) => {
    tenantFreshBatch.delete(getTid(req));
    res.json({ success: true });
  });

  tenantDbRouter.get('/fresh-batch-schedules', async (req, res) => {
    const tid = getTid(req);
    const rows = await withDbRetry(() => db.select().from(freshBatchSchedules).where(eq(freshBatchSchedules.tenantId, tid)));
    res.json(rows);
  });

  tenantDbRouter.post('/fresh-batch-schedules', async (req, res) => {
    const tid = getTid(req);
    const b = req.body || {};
    const [saved] = await withDbRetry(() =>
      db
        .insert(freshBatchSchedules)
        .values({
          id: `${tid}_fbs_${Date.now()}`,
          tenantId: tid,
          label: String(b.label || 'Fornada Quentinha'),
          voiceMessage: String(b.voiceMessage || ''),
          time: String(b.time || '08:00'),
          daysOfWeek: Array.isArray(b.daysOfWeek) ? b.daysOfWeek : [0, 1, 2, 3, 4, 5, 6],
          durationMinutes: Number(b.durationMinutes) || 10,
          voiceEnabled: b.voiceEnabled !== false,
          voiceRepeatCount: Number(b.voiceRepeatCount) || 1,
          active: b.active !== false,
          createdAt: Date.now(),
        })
        .returning()
    );
    res.status(201).json(saved);
  });

  tenantDbRouter.put('/fresh-batch-schedules/:id', async (req, res) => {
    const tid = getTid(req);
    const b = { ...(req.body || {}) };
    delete b.id;
    delete b.tenantId;
    const [saved] = await withDbRetry(() =>
      db.update(freshBatchSchedules).set(b).where(and(eq(freshBatchSchedules.id, req.params.id), eq(freshBatchSchedules.tenantId, tid))).returning()
    );
    res.json(saved || { id: req.params.id, ...b });
  });

  tenantDbRouter.delete('/fresh-batch-schedules/:id', async (req, res) => {
    const tid = getTid(req);
    await withDbRetry(() => db.delete(freshBatchSchedules).where(and(eq(freshBatchSchedules.id, req.params.id), eq(freshBatchSchedules.tenantId, tid))));
    res.json({ success: true });
  });

  tenantDbRouter.get('/fresh-batch-presets', async (req, res) => {
    const tid = getTid(req);
    const rows = await withDbRetry(() =>
      db.select().from(freshBatchPresets).where(eq(freshBatchPresets.tenantId, tid)).orderBy(asc(freshBatchPresets.sortOrder))
    );
    res.json(rows);
  });

  tenantDbRouter.post('/fresh-batch-presets', async (req, res) => {
    const tid = getTid(req);
    const b = req.body || {};
    const [saved] = await withDbRetry(() =>
      db
        .insert(freshBatchPresets)
        .values({
          id: `${tid}_preset_${Date.now()}`,
          tenantId: tid,
          short: String(b.short || 'Aviso'),
          label: String(b.label || 'Aviso especial'),
          icon: String(b.icon || '🔥'),
          sortOrder: Number(b.sortOrder) || 0,
          createdAt: Date.now(),
        })
        .returning()
    );
    res.status(201).json(saved);
  });

  tenantDbRouter.put('/fresh-batch-presets/:id', async (req, res) => {
    const tid = getTid(req);
    const b = { ...(req.body || {}) };
    delete b.id;
    delete b.tenantId;
    const [saved] = await withDbRetry(() =>
      db.update(freshBatchPresets).set(b).where(and(eq(freshBatchPresets.id, req.params.id), eq(freshBatchPresets.tenantId, tid))).returning()
    );
    res.json(saved || { id: req.params.id, ...b });
  });

  tenantDbRouter.delete('/fresh-batch-presets/:id', async (req, res) => {
    const tid = getTid(req);
    await withDbRetry(() => db.delete(freshBatchPresets).where(and(eq(freshBatchPresets.id, req.params.id), eq(freshBatchPresets.tenantId, tid))));
    res.json({ success: true });
  });

  // Coupons
  tenantDbRouter.get('/coupons', async (req, res) => {
    const tid = getTid(req);
    const rows = await withDbRetry(() => db.select().from(coupons).where(eq(coupons.tenantId, tid)));
    res.json(rows);
  });

  tenantDbRouter.post('/coupons', async (req, res) => {
    const tid = getTid(req);
    const b = req.body || {};
    const [saved] = await withDbRetry(() =>
      db
        .insert(coupons)
        .values({
          id: `${tid}_cpn_${Date.now()}`,
          tenantId: tid,
          code: String(b.code || '').toUpperCase().trim(),
          description: String(b.description || ''),
          discountType: String(b.discountType || 'percent'),
          discountValue: Number(b.discountValue) || 10,
          minOrderValue: Number(b.minOrderValue) || 0,
          isActive: b.isActive !== false,
          usageCount: 0,
          createdAt: Date.now(),
        })
        .returning()
    );
    res.status(201).json(saved);
  });

  tenantDbRouter.put('/coupons/:id', async (req, res) => {
    const tid = getTid(req);
    const b = { ...(req.body || {}) };
    delete b.id;
    delete b.tenantId;
    const [saved] = await withDbRetry(() =>
      db.update(coupons).set(b).where(and(eq(coupons.id, req.params.id), eq(coupons.tenantId, tid))).returning()
    );
    res.json(saved || { id: req.params.id, ...b });
  });

  tenantDbRouter.delete('/coupons/:id', async (req, res) => {
    const tid = getTid(req);
    await withDbRetry(() => db.delete(coupons).where(and(eq(coupons.id, req.params.id), eq(coupons.tenantId, tid))));
    res.json({ success: true });
  });

  tenantDbRouter.post('/coupons/validate', async (req, res) => {
    const tid = getTid(req);
    const code = String(req.body?.code || '').toUpperCase().trim();
    const subtotal = Number(req.body?.subtotal) || 0;
    const rows = await withDbRetry(() => db.select().from(coupons).where(and(eq(coupons.tenantId, tid), eq(coupons.code, code))));
    const cpn = rows[0];
    if (!cpn || !cpn.isActive) return res.status(404).json({ valid: false, error: 'Cupom inválido ou inativo.' });
    if (cpn.minOrderValue && subtotal < cpn.minOrderValue) {
      return res.status(400).json({ valid: false, error: `Pedido mínimo de R$ ${cpn.minOrderValue.toFixed(2).replace('.', ',')}.` });
    }
    const discountAmount = cpn.discountType === 'fixed' ? Math.min(subtotal, cpn.discountValue) : (subtotal * cpn.discountValue) / 100;
    res.json({ valid: true, coupon: cpn, discountAmount });
  });

  // Drivers & Delivery Zones
  tenantDbRouter.get('/drivers', async (req, res) => {
    const tid = getTid(req);
    const rows = await withDbRetry(() => db.select().from(drivers).where(eq(drivers.tenantId, tid)));
    res.json(rows);
  });

  tenantDbRouter.post('/drivers', async (req, res) => {
    const tid = getTid(req);
    const b = req.body || {};
    const [saved] = await withDbRetry(() =>
      db
        .insert(drivers)
        .values({
          id: `${tid}_drv_${Date.now()}`,
          tenantId: tid,
          name: String(b.name || 'Entregador'),
          phone: String(b.phone || ''),
          vehicle: String(b.vehicle || 'Moto'),
          pixKey: String(b.pixKey || ''),
          status: String(b.status || 'available'),
          pinCode: String(b.pinCode || '1234'),
          createdAt: Date.now(),
        })
        .returning()
    );
    res.status(201).json(saved);
  });

  tenantDbRouter.put('/drivers/:id', async (req, res) => {
    const tid = getTid(req);
    const b = { ...(req.body || {}) };
    delete b.id;
    delete b.tenantId;
    const [saved] = await withDbRetry(() =>
      db.update(drivers).set(b).where(and(eq(drivers.id, req.params.id), eq(drivers.tenantId, tid))).returning()
    );
    res.json(saved || { id: req.params.id, ...b });
  });

  tenantDbRouter.delete('/drivers/:id', async (req, res) => {
    const tid = getTid(req);
    await withDbRetry(() => db.delete(drivers).where(and(eq(drivers.id, req.params.id), eq(drivers.tenantId, tid))));
    res.json({ success: true });
  });

  tenantDbRouter.post('/drivers/:id/location', (_req, res) => {
    res.json({ success: true });
  });

  tenantDbRouter.get('/delivery-zones', async (req, res) => {
    const tid = getTid(req);
    const rows = await withDbRetry(() => db.select().from(deliveryZones).where(eq(deliveryZones.tenantId, tid)));
    res.json(rows);
  });

  tenantDbRouter.post('/delivery-zones', async (req, res) => {
    const tid = getTid(req);
    const b = req.body || {};
    const [saved] = await withDbRetry(() =>
      db
        .insert(deliveryZones)
        .values({
          id: `${tid}_zone_${Date.now()}`,
          tenantId: tid,
          neighborhood: String(b.neighborhood || 'Bairro'),
          cepStart: String(b.cepStart || '00000000').replace(/\D/g, ''),
          cepEnd: String(b.cepEnd || '99999999').replace(/\D/g, ''),
          fee: Number(b.fee) || 5,
          isActive: b.isActive !== false,
          createdAt: Date.now(),
        })
        .returning()
    );
    res.status(201).json(saved);
  });

  tenantDbRouter.delete('/delivery-zones/:id', async (req, res) => {
    const tid = getTid(req);
    await withDbRetry(() => db.delete(deliveryZones).where(and(eq(deliveryZones.id, req.params.id), eq(deliveryZones.tenantId, tid))));
    res.json({ success: true });
  });

  tenantDbRouter.post('/check-cep', async (req, res) => {
    const tid = getTid(req);
    const cep = String(req.body?.cep || '').replace(/\D/g, '');
    const zones = await withDbRetry(() => db.select().from(deliveryZones).where(eq(deliveryZones.tenantId, tid)));
    const matched = zones.find((z) => z.isActive && cep >= z.cepStart && cep <= z.cepEnd);
    const fallback = zones.find((z) => z.isActive);
    res.json({
      allowed: true,
      valid: true,
      neighborhood: matched?.neighborhood || fallback?.neighborhood || 'Área de Entrega',
      fee: matched?.fee ?? fallback?.fee ?? 6,
      zone: matched || fallback || null,
    });
  });

  // Tenant Users
  tenantDbRouter.get('/users', async (req, res) => {
    const tid = getTid(req);
    const rows = await withDbRetry(() => db.select().from(users).where(eq(users.tenantId, tid)));
    res.json(rows.map(({ password: _p, ...safe }) => safe));
  });

  tenantDbRouter.post('/users', async (req, res) => {
    const tid = getTid(req);
    const b = req.body || {};
    const email = String(b.email || '').trim().toLowerCase();
    const uid = `user_${tid}_${crypto.randomBytes(4).toString('hex')}`;
    const [saved] = await withDbRetry(() =>
      db
        .insert(users)
        .values({
          uid,
          tenantId: tid,
          email,
          name: String(b.name || email.split('@')[0]),
          password: hashPassword(String(b.password || '123456')),
          role: b.role === 'admin' ? 'admin' : 'padrao',
        })
        .returning()
    );
    const { password: _p, ...safe } = saved;
    res.status(201).json(safe);
  });

  tenantDbRouter.put('/users/:id', async (req, res) => {
    const tid = getTid(req);
    const idNum = Number(req.params.id);
    const b = { ...(req.body || {}) };
    delete b.id;
    delete b.tenantId;
    if (b.password) {
      b.password = hashPassword(String(b.password));
    } else {
      delete b.password;
    }
    if (b.role === 'master') b.role = 'admin';
    const [saved] = await withDbRetry(() =>
      db.update(users).set(b).where(and(eq(users.id, idNum), eq(users.tenantId, tid))).returning()
    );
    if (!saved) return res.status(404).json({ error: 'Usuário não encontrado.' });
    const { password: _p, ...safe } = saved;
    res.json(safe);
  });

  tenantDbRouter.delete('/users/:id', async (req, res) => {
    const tid = getTid(req);
    const idNum = Number(req.params.id);
    await withDbRetry(() => db.delete(users).where(and(eq(users.id, idNum), eq(users.tenantId, tid))));
    res.json({ success: true });
  });

  // App Installs, Totem Backups, Health & Backup
  tenantDbRouter.get('/app-installs', async (req, res) => {
    const tid = getTid(req);
    const rows = await withDbRetry(() => db.select().from(appInstalls).where(eq(appInstalls.tenantId, tid)));
    res.json(rows);
  });

  tenantDbRouter.post('/app-installs', async (req, res) => {
    const tid = getTid(req);
    const b = req.body || {};
    const [saved] = await withDbRetry(() =>
      db
        .insert(appInstalls)
        .values({
          id: `${tid}_inst_${Date.now()}`,
          tenantId: tid,
          platform: String(b.platform || 'unknown'),
          browser: String(b.browser || 'unknown'),
          deviceType: String(b.deviceType || 'mobile'),
          installedAt: Date.now(),
          userAgent: String(b.userAgent || ''),
        })
        .returning()
    );
    res.status(201).json(saved);
  });

  tenantDbRouter.get('/totem-backups', async (req, res) => {
    const tid = getTid(req);
    const rows = await withDbRetry(() => db.select().from(totemBackups).where(eq(totemBackups.tenantId, tid)));
    res.json(rows);
  });

  tenantDbRouter.post('/totem-backups', async (req, res) => {
    const tid = getTid(req);
    const b = req.body || {};
    const [saved] = await withDbRetry(() =>
      db
        .insert(totemBackups)
        .values({
          id: `${tid}_tbkp_${Date.now()}`,
          tenantId: tid,
          name: String(b.name || 'Backup Totem'),
          createdAt: new Date().toISOString(),
          activeCategoriesCount: Number(b.activeCategoriesCount) || 0,
          activeProductsCount: Number(b.activeProductsCount) || 0,
          categories: b.categories || [],
          products: b.products || [],
        })
        .returning()
    );
    res.status(201).json(saved);
  });

  tenantDbRouter.delete('/totem-backups/:id', async (req, res) => {
    const tid = getTid(req);
    await withDbRetry(() => db.delete(totemBackups).where(and(eq(totemBackups.id, req.params.id), eq(totemBackups.tenantId, tid))));
    res.json({ success: true });
  });

  tenantDbRouter.get('/backup', async (req, res) => {
    const tid = getTid(req);
    const [si, cats, prods, ords, custs, tbls] = await Promise.all([
      db.select().from(storeInfo).where(eq(storeInfo.tenantId, tid)),
      db.select().from(categories).where(eq(categories.tenantId, tid)),
      db.select().from(products).where(eq(products.tenantId, tid)),
      db.select().from(orders).where(eq(orders.tenantId, tid)),
      db.select().from(customers).where(eq(customers.tenantId, tid)),
      db.select().from(restaurantTables).where(eq(restaurantTables.tenantId, tid)),
    ]);
    res.json({
      tenantId: tid,
      exportedAt: new Date().toISOString(),
      storeInfo: si[0] || null,
      categories: cats,
      products: prods,
      orders: ords,
      customers: custs,
      tables: tbls,
    });
  });

  tenantDbRouter.get('/test-connection', (_req, res) => {
    res.json({ ok: true, engine: 'Cloud SQL PostgreSQL (Multi-Tenant)' });
  });

  tenantDbRouter.get('/storage-status', async (req, res) => {
    const tid = getTid(req);
    res.json({ tenantId: tid, mode: 'cloudsql-multitenant', healthy: true });
  });

  tenantDbRouter.get('/hourly-backups', (_req, res) => {
    res.json([]);
  });
}

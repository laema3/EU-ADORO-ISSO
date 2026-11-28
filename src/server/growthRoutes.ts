import express, { Request, Response } from 'express';
import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import { db, withDbRetry } from '../db/index.ts';
import {
  tenants,
  storeInfo,
  categories,
  products,
  orders,
  customers,
  coupons,
  loyaltyConfigs,
  loyaltyTransactions,
  crmCampaigns,
  whatsappBotConfigs,
} from '../db/schema.ts';
import { eq, and, desc } from 'drizzle-orm';
import { getStoreCurrentStatus, parseWeeklySchedule } from '../utils/scheduleHelper.ts';

export interface QuickReplyRule {
  id: string;
  trigger: string;
  title: string;
  response: string;
  action?: 'custom' | 'menu' | 'order_status' | 'loyalty' | 'hours' | 'human';
  active: boolean;
}

const DEFAULT_QUICK_REPLIES: QuickReplyRule[] = [
  {
    id: 'qr-menu',
    trigger: '1, cardapio, menu, pedir, produtos, preco',
    title: 'Ver Cardápio e Fazer Pedido',
    response:
      '📋 *Nosso Cardápio Digital*\nPeça agora sem filas pelo link abaixo:\n👉 {link}\n\n{destaques}\n\nQualquer dúvida é só mandar aqui!',
    action: 'menu',
    active: true,
  },
  {
    id: 'qr-status',
    trigger: '2, pedido, status, rastrear, entrega, motoboy',
    title: 'Acompanhar Meu Pedido',
    response: '{status_pedido}',
    action: 'order_status',
    active: true,
  },
  {
    id: 'qr-loyalty',
    trigger: '3, fidelidade, pontos, selos, clube, desconto, saldo',
    title: 'Consultar Pontos / Fidelidade',
    response: '{fidelidade}',
    action: 'loyalty',
    active: true,
  },
  {
    id: 'qr-hours',
    trigger: '4, horario, aberto, funciona, endereco, onde fica, local',
    title: 'Horários e Endereço',
    response:
      '🕒 *Horário de Atendimento*\n{horario}\n\n📍 *Endereço:* {endereco}\n\n🛒 Faça seu pedido online: {link}',
    action: 'hours',
    active: true,
  },
  {
    id: 'qr-human',
    trigger: '5, atendente, humano, suporte, falar com, pessoa',
    title: 'Falar com Atendente',
    response:
      '👩‍💼 Certo! Já encaminhei sua mensagem para nossa equipe da *{loja}*. Um atendente humano responderá em instantes.',
    action: 'human',
    active: true,
  },
];

function normalizePhone(phone?: string | null): string {
  return String(phone || '').replace(/\D/g, '');
}

function normalizeTextSimple(str?: string | null): string {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function formatBRL(val: number): string {
  return `R$ ${Number(val || 0).toFixed(2).replace('.', ',')}`;
}

function translateOrderStatus(status?: string | null): string {
  switch (String(status || '').toLowerCase()) {
    case 'pending':
      return '⏳ Aguardando confirmação da loja';
    case 'preparing':
      return '👨‍🍳 Em preparo na cozinha';
    case 'ready':
    case 'ready_for_pickup':
      return '✅ Pronto para retirada no balcão';
    case 'ready_for_delivery':
      return '📦 Pronto, aguardando motoboy';
    case 'out_for_delivery':
      return '🛵 Saiu para entrega';
    case 'completed':
      return '🎉 Pedido concluído / entregue';
    case 'cancelled':
      return '❌ Cancelado';
    default:
      return '📋 Em andamento';
  }
}

async function resolveTenantIdFromRequest(req: Request): Promise<string> {
  let raw = String(req.headers['x-tenant-id'] || req.query.tenant || '').trim().toLowerCase();
  if (!raw && typeof req.headers.referer === 'string') {
    try {
      const refUrl = new URL(req.headers.referer);
      const match = refUrl.pathname.match(/^\/s\/([a-z0-9][a-z0-9-]{1,39})(?:\/|$)/i);
      if (match && match[1]) raw = match[1].toLowerCase();
    } catch {}
  }
  if (!raw || raw === 'main' || raw === 'default') return 'default';
  if (!/^[a-z0-9_-]{2,64}$/.test(raw)) return 'default';

  try {
    const found = await withDbRetry(() =>
      db.select({ id: tenants.id, slug: tenants.slug }).from(tenants).where(eq(tenants.id, raw)).limit(1)
    );
    if (found.length > 0) return found[0].id;

    const bySlug = await withDbRetry(() =>
      db.select({ id: tenants.id, slug: tenants.slug }).from(tenants).where(eq(tenants.slug, raw)).limit(1)
    );
    if (bySlug.length > 0) return bySlug[0].id;
  } catch {}
  return raw;
}

async function resolveStoreSlug(tenantId: string): Promise<string> {
  if (!tenantId || tenantId === 'default') return '';
  try {
    const rows = await withDbRetry(() =>
      db.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId)).limit(1)
    );
    return rows[0]?.slug || tenantId;
  } catch {
    return tenantId;
  }
}

async function getOrCreateLoyaltyConfig(tenantId: string) {
  const existing = await withDbRetry(() =>
    db.select().from(loyaltyConfigs).where(eq(loyaltyConfigs.tenantId, tenantId)).limit(1)
  );
  if (existing.length > 0) return existing[0];

  const defaultCfg = {
    id: `loyalty_${tenantId}`,
    tenantId,
    enabled: true,
    programName: 'Clube Fidelidade',
    mode: 'points',
    pointsPerReal: 1,
    minOrderValue: 15,
    rewardThreshold: 100,
    rewardType: 'fixed',
    rewardValue: 15,
    rewardDescription: 'R$ 15,00 de desconto no próximo pedido',
    welcomeBonus: 10,
    updatedAt: Date.now(),
  };

  try {
    await withDbRetry(() => db.insert(loyaltyConfigs).values(defaultCfg).onConflictDoNothing());
  } catch {}
  return defaultCfg;
}

async function getOrCreateWhatsappConfig(tenantId: string) {
  const existing = await withDbRetry(() =>
    db.select().from(whatsappBotConfigs).where(eq(whatsappBotConfigs.tenantId, tenantId)).limit(1)
  );
  if (existing.length > 0) {
    const row = existing[0];
    const replies = Array.isArray(row.quickReplies) && row.quickReplies.length > 0
      ? row.quickReplies
      : DEFAULT_QUICK_REPLIES;
    return { ...row, quickReplies: replies };
  }

  const infoRows = await withDbRetry(() =>
    db.select().from(storeInfo).where(eq(storeInfo.tenantId, tenantId)).limit(1)
  );
  const info = infoRows[0];

  const token = crypto.randomBytes(12).toString('hex');
  const defaultBot = {
    id: `wabot_${tenantId}`,
    tenantId,
    enabled: true,
    botName: info?.aiAgentName || 'Atendente WhatsApp',
    whatsappNumber: info?.whatsapp || info?.aiAgentWhatsAppPhone || '',
    welcomeMessage:
      'Olá! 👋 Bem-vindo(a) à *{loja}*!\nSou o assistente automático do nosso Delivery. Escolha uma opção digitando o número:\n\n1️⃣ Ver cardápio e fazer pedido\n2️⃣ Acompanhar meu pedido\n3️⃣ Consultar meus pontos de fidelidade\n4️⃣ Horários e endereço\n5️⃣ Falar com atendente',
    offlineMessage:
      'Olá! No momento a *{loja}* está fechada. 🕒\nConfira nossos horários e já deixe seu pedido preparado no cardápio digital:\n👉 {link}',
    useAiFallback: true,
    autoSendMenuLink: true,
    quickReplies: DEFAULT_QUICK_REPLIES,
    webhookToken: token,
    apiProvider: 'evolution',
    apiEndpoint: '',
    apiKey: '',
    messagesHandled: 0,
    updatedAt: Date.now(),
  };

  try {
    await withDbRetry(() => db.insert(whatsappBotConfigs).values(defaultBot).onConflictDoNothing());
  } catch {}
  return defaultBot;
}

async function findCustomerForTenant(tenantId: string, customerId?: string, phone?: string) {
  const allCustomers = await withDbRetry(() =>
    db.select().from(customers).where(eq(customers.tenantId, tenantId))
  );
  if (customerId) {
    const byId = allCustomers.find((c) => c.id === customerId);
    if (byId) return byId;
  }
  const cleanPhone = normalizePhone(phone);
  if (cleanPhone.length >= 8) {
    const last8 = cleanPhone.slice(-8);
    const byPhone = allCustomers.find((c) => {
      const p = normalizePhone(c.phone);
      return p === cleanPhone || (p.length >= 8 && p.slice(-8) === last8);
    });
    if (byPhone) return byPhone;
  }
  return null;
}

function calculateRewardDiscount(config: any, subtotal: number): number {
  const safeSubtotal = Math.max(0, Number(subtotal || 0));
  if (config.rewardType === 'percent') {
    const pct = Math.max(0, Math.min(100, Number(config.rewardValue || 0)));
    return Math.min(safeSubtotal, Math.round(((safeSubtotal * pct) / 100) * 100) / 100);
  }
  const fixed = Math.max(0, Number(config.rewardValue || 0));
  return safeSubtotal > 0 ? Math.min(safeSubtotal, Math.round(fixed * 100) / 100) : fixed;
}

function calculatePointsToEarn(config: any, orderTotal: number): number {
  if (!config?.enabled) return 0;
  const total = Number(orderTotal || 0);
  const minVal = Number(config.minOrderValue || 0);
  if (total < minVal) return 0;
  if (config.mode === 'stamps') {
    return 1;
  }
  const rate = Number(config.pointsPerReal || 1);
  return Math.max(1, Math.floor(total * rate));
}

async function runWhatsAppBotEngine(params: {
  tenantId: string;
  message: string;
  customerPhone?: string;
  customerName?: string;
  origin?: string;
}) {
  const { tenantId, message, customerPhone, customerName, origin } = params;
  const botCfg = await getOrCreateWhatsappConfig(tenantId);
  const loyaltyCfg = await getOrCreateLoyaltyConfig(tenantId);

  const [storeRows, prodRows, catRows, orderRows, slug] = await Promise.all([
    withDbRetry(() => db.select().from(storeInfo).where(eq(storeInfo.tenantId, tenantId)).limit(1)),
    withDbRetry(() => db.select().from(products).where(eq(products.tenantId, tenantId))),
    withDbRetry(() => db.select().from(categories).where(eq(categories.tenantId, tenantId))),
    withDbRetry(() => db.select().from(orders).where(eq(orders.tenantId, tenantId)).orderBy(desc(orders.createdAt)).limit(120)),
    resolveStoreSlug(tenantId),
  ]);

  const info = storeRows[0] || ({} as any);
  const storeName = info.name || 'Nossa Loja';
  const baseOrigin = (origin || process.env.APP_URL || 'https://euadoroisso.up.railway.app').replace(/\/+$/, '');
  const menuLink = slug ? `${baseOrigin}/s/${slug}` : baseOrigin;

  const activeProducts = prodRows.filter((p) => p.isActive !== false && !p.isAddon && !p.isFlavor);
  const highlightsText =
    activeProducts.length > 0
      ? `🔥 *Destaques de hoje:*\n` +
        activeProducts
          .slice(0, 5)
          .map((p) => `• ${p.name} — *${formatBRL(Number(p.price || 0))}*`)
          .join('\n')
      : 'Confira todas as novidades fresquinhas no link acima!';

  const scheduleStatus = getStoreCurrentStatus(
    info.weeklySchedule || '[]',
    info.isOpen !== false,
    Boolean(info.autoOpenClose)
  );
  const weekly = parseWeeklySchedule(info.weeklySchedule || '[]');
  const scheduleText = info.hours?.trim()
    ? info.hours.trim()
    : weekly
        .map((d) => `• ${d.dayName}: ${d.isOpen ? `${d.openTime} às ${d.closeTime}` : 'Fechado'}`)
        .join('\n');

  const cleanPhone = normalizePhone(customerPhone);
  const customer = cleanPhone ? await findCustomerForTenant(tenantId, undefined, cleanPhone) : null;

  // Build live order status snippet
  let orderStatusSnippet =
    `📦 Não encontrei um pedido recente vinculado ao seu WhatsApp${cleanPhone ? ` (${customerPhone})` : ''}.\n` +
    `Se você acabou de pedir usando outro número, informe o número do pedido ou acesse o cardápio:\n👉 ${menuLink}`;

  if (cleanPhone.length >= 8) {
    const last8 = cleanPhone.slice(-8);
    const latestOrder = orderRows.find((o) => {
      const op = normalizePhone(o.customerPhone);
      return op && op.length >= 8 && op.slice(-8) === last8;
    });
    if (latestOrder) {
      const shortCode = String(latestOrder.id).slice(-5).toUpperCase();
      const itemsArr = Array.isArray(latestOrder.items) ? (latestOrder.items as any[]) : [];
      const itemsText = itemsArr.slice(0, 4).map((i: any) => `${i.quantity || 1}x ${i.name}`).join(', ');
      orderStatusSnippet =
        `📦 *Status do Pedido #${shortCode}*\n` +
        `Situação: *${translateOrderStatus(latestOrder.status)}*\n` +
        `Itens: ${itemsText || 'Conforme pedido'}\n` +
        `Total: *${formatBRL(Number(latestOrder.total || 0))}*\n` +
        `Modalidade: ${latestOrder.deliveryType === 'delivery' ? '🛵 Delivery' : '🏪 Retirada / Loja'}`;
    }
  }

  // Build live loyalty snippet
  const unitLabel = loyaltyCfg.mode === 'stamps' ? 'selo(s)' : 'ponto(s)';
  const currentPts = Number(customer?.loyaltyPoints || 0);
  const threshold = Math.max(1, Number(loyaltyCfg.rewardThreshold || 100));
  const remaining = Math.max(0, threshold - currentPts);
  let loyaltySnippet = '';
  if (!loyaltyCfg.enabled) {
    loyaltySnippet = `🎁 Nosso programa de fidelidade está em manutenção no momento, mas você pode aproveitar nossas promoções no cardápio:\n👉 ${menuLink}`;
  } else if (customer) {
    loyaltySnippet =
      `🏆 *${loyaltyCfg.programName || 'Clube Fidelidade'} — ${storeName}*\n` +
      `Olá, *${customer.name}*!\n` +
      `Seu saldo atual: *${currentPts} ${unitLabel}*\n` +
      `Meta para recompensa: *${threshold} ${unitLabel}*\n` +
      (remaining === 0
        ? `🎉 *VOCÊ JÁ PODE RESGATAR!* Recompensa: *${loyaltyCfg.rewardDescription}*.\nPeça agora e ative o resgate no carrinho: 👉 ${menuLink}`
        : `Faltam apenas *${remaining} ${unitLabel}* para ganhar: *${loyaltyCfg.rewardDescription}*!\nPeça agora e acumule: 👉 ${menuLink}`);
  } else {
    loyaltySnippet =
      `🏆 *${loyaltyCfg.programName || 'Clube Fidelidade'} — ${storeName}*\n` +
      `A cada pedido a partir de ${formatBRL(Number(loyaltyCfg.minOrderValue || 0))}, você acumula ${
        loyaltyCfg.mode === 'stamps' ? '1 selo na cartela' : `${loyaltyCfg.pointsPerReal || 1} ponto(s) por R$ 1`
      }!\n` +
      `Ao completar *${threshold} ${unitLabel}*, você ganha: *${loyaltyCfg.rewardDescription}*.\n` +
      `Faça seu primeiro pedido e ganhe ${loyaltyCfg.welcomeBonus || 0} ${unitLabel} de boas-vindas:\n👉 ${menuLink}`;
  }

  const applyVariables = (tpl: string) =>
    String(tpl || '')
      .replace(/\{loja\}/gi, storeName)
      .replace(/\{link\}/gi, menuLink)
      .replace(/\{horario\}/gi, scheduleText)
      .replace(/\{endereco\}/gi, info.address || 'Consulte no cardápio digital')
      .replace(/\{destaques\}/gi, highlightsText)
      .replace(/\{status_pedido\}/gi, orderStatusSnippet)
      .replace(/\{fidelidade\}/gi, loyaltySnippet)
      .replace(/\{cliente\}/gi, customer?.name || customerName || 'Cliente');

  const normMsg = normalizeTextSimple(message);
  let reply = '';
  let intent = 'welcome';

  if (!botCfg.enabled) {
    return {
      reply: `⚠️ O chatbot automático da ${storeName} está pausado no momento. Um atendente responderá em breve.`,
      intent: 'bot_disabled',
      botName: botCfg.botName || 'Atendente WhatsApp',
      isOpenNow: scheduleStatus.isOpenNow,
    };
  }

  // 1. Greeting check
  const isGreeting =
    !normMsg ||
    ['oi', 'ola', 'bom dia', 'boa tarde', 'boa noite', 'menu inicial', 'inicio', 'voltar', 'ajuda', 'opcoes', '0'].some(
      (g) => normMsg === g || normMsg.startsWith(`${g} `)
    );

  if (isGreeting) {
    intent = scheduleStatus.isOpenNow ? 'welcome' : 'offline_welcome';
    const baseTemplate = scheduleStatus.isOpenNow ? botCfg.welcomeMessage : botCfg.offlineMessage || botCfg.welcomeMessage;
    reply = applyVariables(baseTemplate || '');
  }

  // 2. Match Quick Replies (number or keyword)
  if (!reply) {
    const rules: QuickReplyRule[] = Array.isArray(botCfg.quickReplies)
      ? (botCfg.quickReplies as QuickReplyRule[])
      : DEFAULT_QUICK_REPLIES;

    const matchedRule = rules.find((rule) => {
      if (!rule || rule.active === false) return false;
      const triggers = String(rule.trigger || '')
        .split(',')
        .map((t) => normalizeTextSimple(t))
        .filter(Boolean);
      return triggers.some((t) => {
        if (/^\d+$/.test(t)) return normMsg === t;
        return normMsg === t || normMsg.includes(t);
      });
    });

    if (matchedRule) {
      intent = matchedRule.action || 'quick_reply';
      reply = applyVariables(matchedRule.response);
    }
  }

  // 3. Direct product search from store's real catalog
  if (!reply && activeProducts.length > 0) {
    const queryWords = normMsg.split(/\s+/).filter((w) => w.length >= 3 && !['tem', 'quero', 'qual', 'quanto', 'custa', 'valor', 'preco', 'voce', 'voces', 'com', 'para'].includes(w));
    if (queryWords.length > 0) {
      const matchedProducts = activeProducts.filter((p) => {
        const pn = normalizeTextSimple(p.name);
        return queryWords.some((w) => pn.includes(w));
      });
      if (matchedProducts.length > 0) {
        intent = 'catalog_search';
        const lines = matchedProducts
          .slice(0, 6)
          .map((p) => `• *${p.name}* — ${formatBRL(Number(p.price || 0))}${p.description ? `\n  _${p.description.slice(0, 80)}_` : ''}`)
          .join('\n');
        reply =
          `🍽️ Encontrei essas opções no cardápio da *${storeName}*:\n\n${lines}\n\n` +
          `🛒 Peça direto pelo nosso cardápio digital:\n👉 ${menuLink}`;
      }
    }
  }

  // 4. Optional Gemini AI Fallback (if enabled and API key available)
  if (!reply && botCfg.useAiFallback && process.env.GEMINI_API_KEY) {
    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const catMap = new Map(catRows.map((c) => [c.id, c.name]));
      const catalogText = activeProducts
        .slice(0, 35)
        .map((p) => `- ${p.name} (${catMap.get(p.categoryId || '') || 'Cardápio'}): ${formatBRL(Number(p.price || 0))}`)
        .join('\n');

      const systemInstruction = `Você é "${botCfg.botName || 'Atendente WhatsApp'}", chatbot oficial de WhatsApp da loja "${storeName}".
Responda de forma curta, simpática e formatada para WhatsApp (use *negrito* simples e quebras de linha, no máximo 5 linhas).
Link oficial do cardápio: ${menuLink}
Status atual da loja: ${scheduleStatus.isOpenNow ? 'ABERTA AGORA' : 'FECHADA'}
Endereço: ${info.address || 'Não informado'}
Horários: ${scheduleText}
Fidelidade: ${loyaltyCfg.enabled ? `${loyaltyCfg.programName} - ${loyaltyCfg.rewardDescription} ao atingir ${loyaltyCfg.rewardThreshold} ${unitLabel}` : 'Desativado'}
Produtos ativos:
${catalogText || 'Consulte no link do cardápio.'}
Nunca invente produtos ou preços fora dessa lista. Sempre convide o cliente a finalizar pelo link ${menuLink}.`;

      const aiRes = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: [{ role: 'user', parts: [{ text: message }] }],
        config: { systemInstruction, temperature: 0.5 },
      });
      if (aiRes.text && aiRes.text.trim()) {
        reply = aiRes.text.trim();
        intent = 'ai_fallback';
      }
    } catch (aiErr) {
      console.warn('[WhatsApp Bot] AI fallback error:', (aiErr as any)?.message);
    }
  }

  // 5. Final helpful deterministic fallback
  if (!reply) {
    intent = 'fallback_menu';
    reply =
      `Não consegui entender certinho sua mensagem, mas estou aqui para agilizar seu atendimento na *${storeName}*! 😊\n\n` +
      `Digite o número da opção desejada:\n` +
      `1️⃣ Cardápio e Pedidos\n` +
      `2️⃣ Acompanhar Pedido\n` +
      `3️⃣ Meus Pontos de Fidelidade\n` +
      `4️⃣ Horários e Endereço\n` +
      `5️⃣ Falar com Atendente\n\n` +
      `Ou acesse direto: 👉 ${menuLink}`;
  }

  // Increment messages handled asynchronously
  try {
    await withDbRetry(() =>
      db
        .update(whatsappBotConfigs)
        .set({
          messagesHandled: Number(botCfg.messagesHandled || 0) + 1,
          updatedAt: Date.now(),
        })
        .where(eq(whatsappBotConfigs.id, botCfg.id))
    );
  } catch {}

  return {
    reply,
    intent,
    botName: botCfg.botName || 'Atendente WhatsApp',
    isOpenNow: scheduleStatus.isOpenNow,
    menuLink,
  };
}

export function setupGrowthRoutes(app: express.Application) {
  // =========================================================================
  // 1. CRM PARA DELIVERY (Segmentação RFM, Base de Clientes e Campanhas)
  // =========================================================================
  app.get('/api/growth/crm/summary', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const [custRows, orderRows, couponRows, campRows, infoRows, loyaltyCfg, slug] = await Promise.all([
        withDbRetry(() => db.select().from(customers).where(eq(customers.tenantId, tenantId))),
        withDbRetry(() => db.select().from(orders).where(eq(orders.tenantId, tenantId))),
        withDbRetry(() => db.select().from(coupons).where(eq(coupons.tenantId, tenantId))),
        withDbRetry(() =>
          db
            .select()
            .from(crmCampaigns)
            .where(eq(crmCampaigns.tenantId, tenantId))
            .orderBy(desc(crmCampaigns.createdAt))
        ),
        withDbRetry(() => db.select().from(storeInfo).where(eq(storeInfo.tenantId, tenantId)).limit(1)),
        getOrCreateLoyaltyConfig(tenantId),
        resolveStoreSlug(tenantId),
      ]);

      const now = Date.now();
      const dayMs = 24 * 60 * 60 * 1000;

      // Index orders by customerId and normalized phone
      const ordersByCustomer = new Map<string, typeof orderRows>();
      const validOrders = orderRows.filter((o) => o.status !== 'cancelled');
      for (const o of validOrders) {
        const keyId = o.customerId ? `id:${o.customerId}` : '';
        const cleanP = normalizePhone(o.customerPhone);
        const keyPhone = cleanP.length >= 8 ? `ph:${cleanP.slice(-8)}` : '';
        if (keyId) {
          const arr = ordersByCustomer.get(keyId) || [];
          arr.push(o);
          ordersByCustomer.set(keyId, arr);
        }
        if (keyPhone) {
          const arr = ordersByCustomer.get(keyPhone) || [];
          arr.push(o);
          ordersByCustomer.set(keyPhone, arr);
        }
      }

      const threshold = Math.max(1, Number(loyaltyCfg.rewardThreshold || 100));

      const enrichedCustomers = custRows.map((c) => {
        const cleanP = normalizePhone(c.phone);
        const matchedOrders = new Map<string, (typeof orderRows)[number]>();
        for (const o of ordersByCustomer.get(`id:${c.id}`) || []) matchedOrders.set(o.id, o);
        if (cleanP.length >= 8) {
          for (const o of ordersByCustomer.get(`ph:${cleanP.slice(-8)}`) || []) matchedOrders.set(o.id, o);
        }
        const custOrders = Array.from(matchedOrders.values()).sort((a, b) => Number(b.createdAt) - Number(a.createdAt));

        const computedOrdersCount = Math.max(Number(c.totalOrders || 0), custOrders.length);
        const computedSpent = Math.max(
          Number(c.totalSpent || 0),
          custOrders.reduce((acc, o) => acc + Number(o.total || 0), 0)
        );
        const lastOrderAt = custOrders[0]?.createdAt || c.lastOrderAt || null;
        const daysSinceLastOrder = lastOrderAt ? Math.floor((now - Number(lastOrderAt)) / dayMs) : null;
        const daysSinceCreated = c.createdAt ? Math.floor((now - Number(c.createdAt)) / dayMs) : 0;

        // Favorite product
        const productCount = new Map<string, number>();
        for (const o of custOrders) {
          const itemsArr = Array.isArray(o.items) ? (o.items as any[]) : [];
          for (const it of itemsArr) {
            if (!it?.name) continue;
            productCount.set(it.name, (productCount.get(it.name) || 0) + Number(it.quantity || 1));
          }
        }
        let favoriteProduct = '';
        let favQty = 0;
        for (const [name, qty] of productCount.entries()) {
          if (qty > favQty) {
            favQty = qty;
            favoriteProduct = name;
          }
        }

        const loyaltyPoints = Number(c.loyaltyPoints || 0);
        const loyaltyLifetimePoints = Number(c.loyaltyLifetimePoints || 0);

        const segments: string[] = [];
        if (computedSpent >= 150 || computedOrdersCount >= 5) segments.push('vip');
        if (computedOrdersCount >= 2) segments.push('frequent');
        if (daysSinceCreated <= 14 || (computedOrdersCount === 1 && (daysSinceLastOrder ?? 0) <= 14)) segments.push('new');
        if (computedOrdersCount > 0 && daysSinceLastOrder !== null && daysSinceLastOrder >= 15) segments.push('inactive');
        if (loyaltyCfg.enabled && loyaltyPoints >= threshold) segments.push('loyalty_ready');
        if (computedOrdersCount === 0) segments.push('no_orders');

        return {
          id: c.id,
          name: c.name,
          phone: c.phone,
          email: c.email || '',
          neighborhood: c.neighborhood || '',
          source: c.source || 'cadastro_cardapio',
          totalOrders: computedOrdersCount,
          totalSpent: Math.round(computedSpent * 100) / 100,
          avgTicket: computedOrdersCount > 0 ? Math.round((computedSpent / computedOrdersCount) * 100) / 100 : 0,
          lastOrderAt,
          daysSinceLastOrder,
          createdAt: c.createdAt,
          favoriteProduct,
          loyaltyPoints,
          loyaltyLifetimePoints,
          segments,
        };
      });

      enrichedCustomers.sort((a, b) => b.totalSpent - a.totalSpent || b.totalOrders - a.totalOrders);

      const totalCustomers = enrichedCustomers.length;
      const totalRevenue = enrichedCustomers.reduce((sum, c) => sum + c.totalSpent, 0);
      const totalOrdersSum = enrichedCustomers.reduce((sum, c) => sum + c.totalOrders, 0);
      const repeatCustomers = enrichedCustomers.filter((c) => c.totalOrders >= 2).length;
      const vipCount = enrichedCustomers.filter((c) => c.segments.includes('vip')).length;
      const inactiveCount = enrichedCustomers.filter((c) => c.segments.includes('inactive')).length;
      const newCount = enrichedCustomers.filter((c) => c.segments.includes('new')).length;
      const loyaltyReadyCount = enrichedCustomers.filter((c) => c.segments.includes('loyalty_ready')).length;
      const noOrdersCount = enrichedCustomers.filter((c) => c.segments.includes('no_orders')).length;

      res.json({
        tenantId,
        storeName: infoRows[0]?.name || 'Minha Loja',
        storeSlug: slug,
        kpis: {
          totalCustomers,
          totalRevenue: Math.round(totalRevenue * 100) / 100,
          avgTicket: totalOrdersSum > 0 ? Math.round((totalRevenue / totalOrdersSum) * 100) / 100 : 0,
          repeatRate: totalCustomers > 0 ? Math.round((repeatCustomers / totalCustomers) * 100) : 0,
          vipCount,
          inactiveCount,
          newCount,
          loyaltyReadyCount,
          noOrdersCount,
          frequentCount: repeatCustomers,
        },
        customers: enrichedCustomers,
        coupons: couponRows.filter((c) => c.isActive !== false),
        campaigns: campRows,
        loyaltyConfig: loyaltyCfg,
      });
    } catch (err: any) {
      console.error('[CRM] Erro ao carregar resumo:', err);
      res.status(500).json({ error: 'Erro ao carregar dados do CRM.' });
    }
  });

  app.post('/api/growth/crm/campaigns', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const { name, segment, messageTemplate, couponCode, targetCount } = req.body || {};
      if (!name || !String(name).trim() || !messageTemplate || !String(messageTemplate).trim()) {
        return res.status(400).json({ error: 'Informe o nome e a mensagem da campanha.' });
      }
      const newCampaign = {
        id: `camp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        tenantId,
        name: String(name).trim().slice(0, 120),
        segment: String(segment || 'all').trim(),
        messageTemplate: String(messageTemplate).trim().slice(0, 2000),
        couponCode: String(couponCode || '').trim().toUpperCase(),
        targetCount: Math.max(0, Number(targetCount || 0)),
        sentCount: 0,
        status: 'active',
        createdAt: Date.now(),
      };
      await withDbRetry(() => db.insert(crmCampaigns).values(newCampaign));
      res.json({ success: true, campaign: newCampaign });
    } catch (err: any) {
      console.error('[CRM] Erro ao criar campanha:', err);
      res.status(500).json({ error: 'Erro ao criar campanha de remarketing.' });
    }
  });

  app.patch('/api/growth/crm/campaigns/:id/sent', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const id = String(req.params.id || '');
      const increment = Math.max(1, Number(req.body?.increment || 1));
      const found = await withDbRetry(() =>
        db.select().from(crmCampaigns).where(and(eq(crmCampaigns.id, id), eq(crmCampaigns.tenantId, tenantId))).limit(1)
      );
      if (found.length === 0) return res.status(404).json({ error: 'Campanha não encontrada.' });
      const nextSent = Number(found[0].sentCount || 0) + increment;
      await withDbRetry(() =>
        db
          .update(crmCampaigns)
          .set({ sentCount: nextSent })
          .where(and(eq(crmCampaigns.id, id), eq(crmCampaigns.tenantId, tenantId)))
      );
      res.json({ success: true, sentCount: nextSent });
    } catch (err: any) {
      res.status(500).json({ error: 'Erro ao registrar envio.' });
    }
  });

  app.delete('/api/growth/crm/campaigns/:id', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const id = String(req.params.id || '');
      await withDbRetry(() =>
        db.delete(crmCampaigns).where(and(eq(crmCampaigns.id, id), eq(crmCampaigns.tenantId, tenantId)))
      );
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: 'Erro ao excluir campanha.' });
    }
  });

  // =========================================================================
  // 2. PROGRAMA DE FIDELIDADE PARA DELIVERY
  // =========================================================================
  app.get('/api/growth/loyalty/config', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const config = await getOrCreateLoyaltyConfig(tenantId);
      res.json({ tenantId, config });
    } catch (err: any) {
      console.error('[Loyalty] Erro ao buscar configuração:', err);
      res.status(500).json({ error: 'Erro ao carregar programa de fidelidade.' });
    }
  });

  app.put('/api/growth/loyalty/config', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const current = await getOrCreateLoyaltyConfig(tenantId);
      const body = req.body || {};

      const mode = body.mode === 'stamps' ? 'stamps' : 'points';
      const rewardType = body.rewardType === 'percent' ? 'percent' : 'fixed';
      const rewardValue = Math.max(1, Number(body.rewardValue ?? current.rewardValue ?? 15));
      const defaultDesc =
        rewardType === 'percent'
          ? `${rewardValue}% de desconto no próximo pedido`
          : `${formatBRL(rewardValue)} de desconto no próximo pedido`;

      const updated = {
        enabled: body.enabled !== undefined ? Boolean(body.enabled) : Boolean(current.enabled),
        programName: String(body.programName || current.programName || 'Clube Fidelidade').trim().slice(0, 80),
        mode,
        pointsPerReal: Math.max(0.1, Number(body.pointsPerReal ?? current.pointsPerReal ?? 1)),
        minOrderValue: Math.max(0, Number(body.minOrderValue ?? current.minOrderValue ?? 15)),
        rewardThreshold: Math.max(1, Math.round(Number(body.rewardThreshold ?? current.rewardThreshold ?? 100))),
        rewardType,
        rewardValue,
        rewardDescription: String(body.rewardDescription || defaultDesc).trim().slice(0, 160),
        welcomeBonus: Math.max(0, Math.round(Number(body.welcomeBonus ?? current.welcomeBonus ?? 10))),
        updatedAt: Date.now(),
      };

      await withDbRetry(() =>
        db.update(loyaltyConfigs).set(updated).where(eq(loyaltyConfigs.id, current.id))
      );

      res.json({ success: true, config: { ...current, ...updated } });
    } catch (err: any) {
      console.error('[Loyalty] Erro ao salvar configuração:', err);
      res.status(500).json({ error: 'Erro ao salvar configuração de fidelidade.' });
    }
  });

  app.get('/api/growth/loyalty/ledger', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const [config, custRows, txRows] = await Promise.all([
        getOrCreateLoyaltyConfig(tenantId),
        withDbRetry(() => db.select().from(customers).where(eq(customers.tenantId, tenantId))),
        withDbRetry(() =>
          db
            .select()
            .from(loyaltyTransactions)
            .where(eq(loyaltyTransactions.tenantId, tenantId))
            .orderBy(desc(loyaltyTransactions.createdAt))
            .limit(100)
        ),
      ]);

      const threshold = Math.max(1, Number(config.rewardThreshold || 100));
      const members = custRows
        .map((c) => {
          const pts = Number(c.loyaltyPoints || 0);
          const life = Number(c.loyaltyLifetimePoints || 0);
          return {
            id: c.id,
            name: c.name,
            phone: c.phone,
            totalOrders: Number(c.totalOrders || 0),
            totalSpent: Number(c.totalSpent || 0),
            loyaltyPoints: pts,
            loyaltyLifetimePoints: life,
            progressPercent: Math.min(100, Math.round((pts / threshold) * 100)),
            canRedeem: pts >= threshold,
          };
        })
        .sort((a, b) => b.loyaltyPoints - a.loyaltyPoints || b.loyaltyLifetimePoints - a.loyaltyLifetimePoints);

      const totalIssued = txRows.filter((t) => t.points > 0).reduce((acc, t) => acc + t.points, 0);
      const totalRedeemed = txRows.filter((t) => t.points < 0).reduce((acc, t) => acc + Math.abs(t.points), 0);
      const redemptionsCount = txRows.filter((t) => t.type === 'redeem').length;

      res.json({
        config,
        kpis: {
          activeMembers: members.filter((m) => m.loyaltyPoints > 0 || m.loyaltyLifetimePoints > 0).length,
          totalCustomers: members.length,
          readyToRedeem: members.filter((m) => m.canRedeem).length,
          totalPointsInCirculation: members.reduce((acc, m) => acc + m.loyaltyPoints, 0),
          totalIssued,
          totalRedeemed,
          redemptionsCount,
        },
        members,
        transactions: txRows,
      });
    } catch (err: any) {
      console.error('[Loyalty] Erro ao carregar extrato:', err);
      res.status(500).json({ error: 'Erro ao carregar dados do programa de fidelidade.' });
    }
  });

  app.get('/api/growth/loyalty/balance', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const phone = String(req.query.phone || '').trim();
      const customerId = String(req.query.customerId || '').trim();
      const subtotal = Number(req.query.subtotal || 0);

      const config = await getOrCreateLoyaltyConfig(tenantId);
      const customer = await findCustomerForTenant(tenantId, customerId || undefined, phone || undefined);

      const points = Number(customer?.loyaltyPoints || 0);
      const lifetimePoints = Number(customer?.loyaltyLifetimePoints || 0);
      const threshold = Math.max(1, Number(config.rewardThreshold || 100));
      const canRedeem = Boolean(config.enabled && customer && points >= threshold);
      const rewardDiscountPreview = calculateRewardDiscount(config, subtotal);
      const pointsToEarnOnSubtotal = calculatePointsToEarn(config, subtotal);

      res.json({
        enabled: Boolean(config.enabled),
        config,
        customer: customer
          ? { id: customer.id, name: customer.name, phone: customer.phone }
          : null,
        points,
        lifetimePoints,
        progressPercent: Math.min(100, Math.round((points / threshold) * 100)),
        pointsRemaining: Math.max(0, threshold - points),
        canRedeem,
        rewardDiscountPreview,
        pointsToEarnOnSubtotal,
      });
    } catch (err: any) {
      console.error('[Loyalty] Erro ao consultar saldo:', err);
      res.status(500).json({ error: 'Erro ao consultar saldo de fidelidade.' });
    }
  });

  app.post('/api/growth/loyalty/earn', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const { customerId, customerPhone, customerName, orderId, orderTotal } = req.body || {};
      const config = await getOrCreateLoyaltyConfig(tenantId);
      if (!config.enabled) {
        return res.json({ success: true, earned: 0, reason: 'disabled' });
      }

      const cleanPhone = normalizePhone(customerPhone);
      let customer = await findCustomerForTenant(tenantId, customerId, cleanPhone);

      // Auto-register customer if phone was provided on checkout
      let isFirstTime = false;
      if (!customer && cleanPhone.length >= 8) {
        isFirstTime = true;
        const newCust = {
          id: `cust_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          tenantId,
          name: String(customerName || 'Cliente Delivery').trim(),
          phone: cleanPhone,
          source: 'pedido_delivery',
          totalOrders: 1,
          totalSpent: Number(orderTotal || 0),
          lastOrderAt: Date.now(),
          createdAt: Date.now(),
          loyaltyPoints: 0,
          loyaltyLifetimePoints: 0,
        };
        await withDbRetry(() => db.insert(customers).values(newCust));
        customer = newCust as any;
      }

      if (!customer) {
        return res.json({ success: true, earned: 0, reason: 'no_customer' });
      }

      const earnedBase = calculatePointsToEarn(config, Number(orderTotal || 0));
      const hasPreviousLifetime = Number(customer.loyaltyLifetimePoints || 0) > 0;
      const bonus = !hasPreviousLifetime && Number(config.welcomeBonus || 0) > 0 ? Number(config.welcomeBonus) : 0;
      const totalEarned = earnedBase + bonus;

      if (totalEarned <= 0) {
        return res.json({ success: true, earned: 0, points: Number(customer.loyaltyPoints || 0) });
      }

      const nextPoints = Number(customer.loyaltyPoints || 0) + totalEarned;
      const nextLifetime = Number(customer.loyaltyLifetimePoints || 0) + totalEarned;

      await withDbRetry(() =>
        db
          .update(customers)
          .set({ loyaltyPoints: nextPoints, loyaltyLifetimePoints: nextLifetime })
          .where(and(eq(customers.id, customer!.id), eq(customers.tenantId, tenantId)))
      );

      const unit = config.mode === 'stamps' ? 'selo(s)' : 'ponto(s)';
      if (earnedBase > 0) {
        await withDbRetry(() =>
          db.insert(loyaltyTransactions).values({
            id: `ltx_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
            tenantId,
            customerId: customer!.id,
            customerPhone: customer!.phone,
            customerName: customer!.name,
            orderId: String(orderId || ''),
            type: 'earn',
            points: earnedBase,
            description: `Pedido ${orderId ? `#${String(orderId).slice(-5)} ` : ''}(${formatBRL(Number(orderTotal || 0))}) • +${earnedBase} ${unit}`,
            createdAt: Date.now(),
          })
        );
      }

      if (bonus > 0) {
        await withDbRetry(() =>
          db.insert(loyaltyTransactions).values({
            id: `ltx_b_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
            tenantId,
            customerId: customer!.id,
            customerPhone: customer!.phone,
            customerName: customer!.name,
            orderId: String(orderId || ''),
            type: 'bonus',
            points: bonus,
            description: `Bônus de boas-vindas do ${config.programName || 'Clube Fidelidade'}`,
            createdAt: Date.now() + 1,
          })
        );
      }

      res.json({
        success: true,
        earned: totalEarned,
        earnedBase,
        welcomeBonus: bonus,
        isFirstTime,
        points: nextPoints,
        lifetimePoints: nextLifetime,
      });
    } catch (err: any) {
      console.error('[Loyalty] Erro ao creditar pontos:', err);
      res.status(500).json({ error: 'Erro ao creditar pontos de fidelidade.' });
    }
  });

  app.post('/api/growth/loyalty/redeem', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const { customerId, customerPhone, orderId, subtotal } = req.body || {};
      const config = await getOrCreateLoyaltyConfig(tenantId);
      if (!config.enabled) {
        return res.status(400).json({ error: 'Programa de fidelidade desativado.' });
      }

      const customer = await findCustomerForTenant(tenantId, customerId, customerPhone);
      if (!customer) {
        return res.status(404).json({ error: 'Cliente não encontrado para resgate.' });
      }

      const currentPoints = Number(customer.loyaltyPoints || 0);
      const threshold = Math.max(1, Number(config.rewardThreshold || 100));
      if (currentPoints < threshold) {
        return res.status(400).json({
          error: `Saldo insuficiente. Faltam ${threshold - currentPoints} pontos para o resgate.`,
        });
      }

      const discountAmount = calculateRewardDiscount(config, Number(subtotal || 0));
      const nextPoints = Math.max(0, currentPoints - threshold);

      await withDbRetry(() =>
        db
          .update(customers)
          .set({ loyaltyPoints: nextPoints })
          .where(and(eq(customers.id, customer.id), eq(customers.tenantId, tenantId)))
      );

      await withDbRetry(() =>
        db.insert(loyaltyTransactions).values({
          id: `ltx_r_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          tenantId,
          customerId: customer.id,
          customerPhone: customer.phone,
          customerName: customer.name,
          orderId: String(orderId || ''),
          type: 'redeem',
          points: -threshold,
          description: `Resgate: ${config.rewardDescription || 'Desconto Fidelidade'} (-${formatBRL(discountAmount)})`,
          createdAt: Date.now(),
        })
      );

      res.json({
        success: true,
        redeemedPoints: threshold,
        discountAmount,
        remainingPoints: nextPoints,
        rewardDescription: config.rewardDescription,
      });
    } catch (err: any) {
      console.error('[Loyalty] Erro ao resgatar recompensa:', err);
      res.status(500).json({ error: 'Erro ao resgatar recompensa.' });
    }
  });

  app.post('/api/growth/loyalty/adjust', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const { customerId, pointsDelta, description } = req.body || {};
      const delta = Math.round(Number(pointsDelta || 0));
      if (!customerId || delta === 0) {
        return res.status(400).json({ error: 'Selecione um cliente e informe uma quantidade diferente de zero.' });
      }

      const customer = await findCustomerForTenant(tenantId, String(customerId));
      if (!customer) {
        return res.status(404).json({ error: 'Cliente não encontrado.' });
      }

      const nextPoints = Math.max(0, Number(customer.loyaltyPoints || 0) + delta);
      const nextLifetime =
        delta > 0 ? Number(customer.loyaltyLifetimePoints || 0) + delta : Number(customer.loyaltyLifetimePoints || 0);

      await withDbRetry(() =>
        db
          .update(customers)
          .set({ loyaltyPoints: nextPoints, loyaltyLifetimePoints: nextLifetime })
          .where(and(eq(customers.id, customer.id), eq(customers.tenantId, tenantId)))
      );

      await withDbRetry(() =>
        db.insert(loyaltyTransactions).values({
          id: `ltx_adj_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          tenantId,
          customerId: customer.id,
          customerPhone: customer.phone,
          customerName: customer.name,
          orderId: '',
          type: 'adjust',
          points: delta,
          description: String(description || (delta > 0 ? 'Crédito manual pelo painel' : 'Débito manual pelo painel')).trim().slice(0, 180),
          createdAt: Date.now(),
        })
      );

      res.json({ success: true, points: nextPoints, lifetimePoints: nextLifetime });
    } catch (err: any) {
      console.error('[Loyalty] Erro ao ajustar pontos:', err);
      res.status(500).json({ error: 'Erro ao ajustar pontos do cliente.' });
    }
  });

  // =========================================================================
  // 3. CHATBOT WHATSAPP AUTOMATIZADO (Config, Simulador e Webhook Real)
  // =========================================================================
  app.get('/api/growth/whatsapp/config', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const [config, slug, infoRows] = await Promise.all([
        getOrCreateWhatsappConfig(tenantId),
        resolveStoreSlug(tenantId),
        withDbRetry(() => db.select().from(storeInfo).where(eq(storeInfo.tenantId, tenantId)).limit(1)),
      ]);
      const webhookSlug = slug || 'default';
      res.json({
        tenantId,
        storeName: infoRows[0]?.name || 'Minha Loja',
        storeWhatsapp: infoRows[0]?.whatsapp || '',
        webhookPath: `/api/whatsapp/webhook/${webhookSlug}`,
        config,
      });
    } catch (err: any) {
      console.error('[WhatsApp Bot] Erro ao carregar configuração:', err);
      res.status(500).json({ error: 'Erro ao carregar configuração do Chatbot WhatsApp.' });
    }
  });

  app.put('/api/growth/whatsapp/config', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const current = await getOrCreateWhatsappConfig(tenantId);
      const body = req.body || {};

      const cleanReplies = Array.isArray(body.quickReplies)
        ? body.quickReplies
            .filter((r: any) => r && typeof r.trigger === 'string' && typeof r.response === 'string')
            .map((r: any, idx: number) => ({
              id: String(r.id || `qr-${idx + 1}`),
              trigger: String(r.trigger).trim().slice(0, 160),
              title: String(r.title || `Opção ${idx + 1}`).trim().slice(0, 80),
              response: String(r.response).trim().slice(0, 1500),
              action: r.action || 'custom',
              active: r.active !== false,
            }))
        : current.quickReplies;

      const nextToken = body.rotateToken
        ? crypto.randomBytes(12).toString('hex')
        : String(current.webhookToken || crypto.randomBytes(12).toString('hex'));

      const updated = {
        enabled: body.enabled !== undefined ? Boolean(body.enabled) : Boolean(current.enabled),
        botName: String(body.botName || current.botName || 'Atendente WhatsApp').trim().slice(0, 80),
        whatsappNumber: String(body.whatsappNumber ?? current.whatsappNumber ?? '').trim().slice(0, 32),
        welcomeMessage: String(body.welcomeMessage ?? current.welcomeMessage ?? '').trim().slice(0, 2000),
        offlineMessage: String(body.offlineMessage ?? current.offlineMessage ?? '').trim().slice(0, 2000),
        useAiFallback: body.useAiFallback !== undefined ? Boolean(body.useAiFallback) : Boolean(current.useAiFallback),
        autoSendMenuLink:
          body.autoSendMenuLink !== undefined ? Boolean(body.autoSendMenuLink) : Boolean(current.autoSendMenuLink),
        quickReplies: cleanReplies,
        webhookToken: nextToken,
        apiProvider: ['evolution', 'zapi', 'meta_cloud'].includes(String(body.apiProvider))
          ? String(body.apiProvider)
          : String(current.apiProvider || 'evolution'),
        apiEndpoint: String(body.apiEndpoint ?? current.apiEndpoint ?? '').trim().slice(0, 300),
        apiKey: String(body.apiKey ?? current.apiKey ?? '').trim().slice(0, 300),
        updatedAt: Date.now(),
      };

      await withDbRetry(() =>
        db.update(whatsappBotConfigs).set(updated).where(eq(whatsappBotConfigs.id, current.id))
      );

      res.json({ success: true, config: { ...current, ...updated } });
    } catch (err: any) {
      console.error('[WhatsApp Bot] Erro ao salvar configuração:', err);
      res.status(500).json({ error: 'Erro ao salvar configuração do Chatbot WhatsApp.' });
    }
  });

  app.post('/api/growth/whatsapp/simulate', async (req: Request, res: Response) => {
    try {
      const tenantId = await resolveTenantIdFromRequest(req);
      const { message, customerPhone, customerName, origin } = req.body || {};
      const result = await runWhatsAppBotEngine({
        tenantId,
        message: String(message || ''),
        customerPhone: customerPhone ? String(customerPhone) : undefined,
        customerName: customerName ? String(customerName) : undefined,
        origin: origin ? String(origin) : `${req.protocol}://${req.get('host')}`,
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      console.error('[WhatsApp Bot] Erro no simulador:', err);
      res.status(500).json({ error: 'Erro ao simular resposta do Chatbot WhatsApp.' });
    }
  });

  // Production Webhook compatible with Evolution API, Z-API, Meta Cloud API & Generic JSON
  app.post('/api/whatsapp/webhook/:slug', async (req: Request, res: Response) => {
    try {
      const rawSlug = String(req.params.slug || 'default').trim().toLowerCase();
      let tenantId = 'default';
      if (rawSlug && rawSlug !== 'default' && rawSlug !== 'main') {
        const bySlug = await withDbRetry(() =>
          db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, rawSlug)).limit(1)
        );
        if (bySlug.length > 0) {
          tenantId = bySlug[0].id;
        } else {
          const byId = await withDbRetry(() =>
            db.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, rawSlug)).limit(1)
          );
          if (byId.length > 0) tenantId = byId[0].id;
        }
      }

      const botCfg = await getOrCreateWhatsappConfig(tenantId);
      const providedToken = String(req.headers['x-webhook-token'] || req.query.token || '').trim();
      if (botCfg.webhookToken && providedToken !== botCfg.webhookToken) {
        return res.status(401).json({ error: 'Token de webhook inválido.' });
      }

      const body = req.body || {};
      // Parse message + sender phone across Evolution API / Z-API / Meta Cloud API / Generic payloads
      let incomingPhone = '';
      let incomingMessage = '';
      let incomingName = '';

      if (body?.data?.key?.remoteJid) {
        // Evolution API format
        incomingPhone = String(body.data.key.remoteJid).split('@')[0];
        incomingMessage =
          body.data?.message?.conversation ||
          body.data?.message?.extendedTextMessage?.text ||
          '';
        incomingName = body.data?.pushName || '';
      } else if (body?.phone && (body?.text?.message || typeof body?.message === 'string')) {
        // Z-API or Generic format
        incomingPhone = String(body.phone);
        incomingMessage = typeof body.text?.message === 'string' ? body.text.message : String(body.message || '');
        incomingName = body.senderName || body.name || '';
      } else if (Array.isArray(body?.entry)) {
        // Meta WhatsApp Cloud API format
        const msgObj = body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
        const contactObj = body.entry?.[0]?.changes?.[0]?.value?.contacts?.[0];
        incomingPhone = String(msgObj?.from || '');
        incomingMessage = String(msgObj?.text?.body || '');
        incomingName = String(contactObj?.profile?.name || '');
      } else {
        incomingPhone = String(body.from || body.customerPhone || '');
        incomingMessage = String(body.body || body.text || body.message || '');
        incomingName = String(body.customerName || '');
      }

      const result = await runWhatsAppBotEngine({
        tenantId,
        message: incomingMessage,
        customerPhone: incomingPhone,
        customerName: incomingName,
        origin: `${req.protocol}://${req.get('host')}`,
      });

      res.json({
        success: true,
        tenantId,
        to: incomingPhone,
        reply: result.reply,
        intent: result.intent,
      });
    } catch (err: any) {
      console.error('[WhatsApp Webhook] Erro:', err);
      res.status(500).json({ error: 'Erro ao processar webhook do WhatsApp.' });
    }
  });
}

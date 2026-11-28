import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const getDatabaseUrl = (): string | undefined => {
  const raw =
    process.env.DATABASE_URL ||
    process.env.DATABASE_PUBLIC_URL ||
    process.env.POSTGRES_URL ||
    '';
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

export const isCloudSqlConfigured = (): boolean => {
  return Boolean(
    process.env.SQL_HOST &&
    process.env.SQL_USER &&
    process.env.SQL_DB_NAME
  );
};

export const isPgVarsConfigured = (): boolean => {
  return Boolean(
    process.env.PGHOST &&
    process.env.PGUSER &&
    process.env.PGDATABASE
  );
};

export const isDatabaseConfigured = (): boolean => {
  return Boolean(getDatabaseUrl() || isCloudSqlConfigured() || isPgVarsConfigured());
};

function shouldUseSslForUrl(connectionString: string): boolean | { rejectUnauthorized: boolean } {
  const lower = connectionString.toLowerCase();
  if (lower.includes('sslmode=disable')) return false;
  if (lower.includes('sslmode=require') || lower.includes('sslmode=verify-ca') || lower.includes('sslmode=verify-full')) {
    return { rejectUnauthorized: false };
  }
  try {
    const parsed = new URL(connectionString);
    const host = (parsed.hostname || '').toLowerCase();
    // Railway private internal network & local dev do not require TLS
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.railway.internal') ||
      host.endsWith('.internal')
    ) {
      return false;
    }
    return { rejectUnauthorized: false };
  } catch {
    return false;
  }
}

function buildPoolConfig(): PoolConfig {
  const databaseUrl = getDatabaseUrl();

  // 1. Standard PostgreSQL connection string (Railway DATABASE_URL, Supabase, Neon, Render, etc.)
  if (databaseUrl) {
    return {
      connectionString: databaseUrl,
      ssl: shouldUseSslForUrl(databaseUrl),
      max: 15,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
    };
  }

  // 2. Cloud SQL environment variables (AI Studio / GCP)
  if (isCloudSqlConfigured()) {
    return {
      host: process.env.SQL_HOST,
      port: process.env.SQL_PORT ? parseInt(process.env.SQL_PORT, 10) : 5432,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      connectionTimeoutMillis: 15000,
    };
  }

  // 3. Individual Railway / libpq PG* environment variables
  if (isPgVarsConfigured()) {
    const host = (process.env.PGHOST || '').toLowerCase();
    const isInternal =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.endsWith('.railway.internal') ||
      host.endsWith('.internal');
    const forceSsl = (process.env.PGSSLMODE || '').toLowerCase() === 'require';
    return {
      host: process.env.PGHOST,
      port: process.env.PGPORT ? parseInt(process.env.PGPORT, 10) : 5432,
      user: process.env.PGUSER,
      password: process.env.PGPASSWORD,
      database: process.env.PGDATABASE,
      ssl: forceSsl || !isInternal ? { rejectUnauthorized: false } : false,
      max: 15,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
    };
  }

  // Unconfigured fallback (avoids crashing before Railway DATABASE_URL is attached)
  return {
    max: 5,
    connectionTimeoutMillis: 5000,
  };
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool(buildPoolConfig());

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

export const pool = createPool();

export const db = drizzle(pool, { schema });

export async function withDbRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    console.error('Database query failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export function getDatabaseProviderLabel(): string {
  const url = getDatabaseUrl();
  if (url) {
    if (url.includes('railway.internal') || url.includes('rlwy.net')) {
      return 'Railway PostgreSQL';
    }
    return 'PostgreSQL (DATABASE_URL)';
  }
  if (isCloudSqlConfigured()) return 'Cloud SQL (PostgreSQL)';
  if (isPgVarsConfigured()) return 'PostgreSQL (PGHOST)';
  return 'Não configurado';
}

export async function testDatabaseConnection(): Promise<{ ok: boolean; host?: string; error?: string }> {
  if (!isDatabaseConfigured()) {
    return { ok: false, error: 'Variável DATABASE_URL (ou SQL_HOST/PGHOST) não está configurada.' };
  }
  try {
    const res = await pool.query('SELECT 1 as ping');
    return {
      ok: Boolean(res && res.rows && res.rows.length > 0),
      host: getDatabaseProviderLabel(),
    };
  } catch (err: any) {
    console.error('Database connection test failed:', err);
    return { ok: false, error: 'Unable to reach PostgreSQL database.' };
  }
}

/**
 * Automatically bootstraps all PostgreSQL tables on first boot (ideal for Railway PostgreSQL).
 * On environments with restricted runtime DDL permissions (like Cloud SQL where Drizzle Kit pushes schema),
 * existing tables are detected and DDL errors are safely ignored.
 */
export async function ensureTablesExist(): Promise<void> {
  if (!isDatabaseConfigured()) return;

  // Quick check: if core and growth tables already exist, skip DDL completely
  try {
    const check = await pool.query(`
      SELECT
        to_regclass('public.tenants') AS tenants_tbl,
        to_regclass('public.users') AS users_tbl,
        to_regclass('public.products') AS products_tbl,
        to_regclass('public.fresh_batch_presets') AS presets_tbl,
        to_regclass('public.loyalty_configs') AS loyalty_tbl,
        to_regclass('public.crm_campaigns') AS crm_tbl,
        to_regclass('public.whatsapp_bot_configs') AS wa_tbl
    `);
    const row = check.rows?.[0];
    if (
      row?.tenants_tbl &&
      row?.users_tbl &&
      row?.products_tbl &&
      row?.presets_tbl &&
      row?.loyalty_tbl &&
      row?.crm_tbl &&
      row?.wa_tbl
    ) {
      return;
    }
  } catch {
    // Proceed to bootstrap attempt below
  }

  console.log(`[DB] Inicializando tabelas PostgreSQL automaticamente (${getDatabaseProviderLabel()})...`);

  const ddlStatements: string[] = [
    `CREATE TABLE IF NOT EXISTS tenants (
      id text PRIMARY KEY,
      slug text NOT NULL UNIQUE,
      name text NOT NULL,
      segment text NOT NULL DEFAULT 'padaria',
      owner_name text DEFAULT '',
      owner_email text NOT NULL,
      owner_phone text DEFAULT '',
      plan text NOT NULL DEFAULT 'pro',
      status text NOT NULL DEFAULT 'trial',
      monthly_price double precision NOT NULL DEFAULT 197,
      trial_ends_at bigint NOT NULL,
      max_products integer NOT NULL DEFAULT 500,
      logo_url text DEFAULT '/logo.svg',
      theme_color text DEFAULT '#c2410c',
      custom_domain text DEFAULT '',
      created_at bigint NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS users (
      id serial PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      uid text NOT NULL UNIQUE,
      email text NOT NULL,
      password text,
      name text,
      role text DEFAULT 'operator',
      created_at timestamp DEFAULT now()
    )`,
    `CREATE TABLE IF NOT EXISTS categories (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      name text NOT NULL,
      "order" integer DEFAULT 0,
      external_id text,
      is_visible boolean DEFAULT true,
      available_for_delivery boolean DEFAULT true,
      available_in_store boolean DEFAULT true,
      available_for_kiosk boolean DEFAULT true
    )`,
    `CREATE TABLE IF NOT EXISTS products (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      category_id text,
      name text NOT NULL,
      description text DEFAULT '',
      price double precision NOT NULL DEFAULT 0,
      image_url text DEFAULT '',
      is_active boolean DEFAULT true,
      is_addon boolean DEFAULT false,
      is_flavor boolean DEFAULT false,
      addon_ids jsonb DEFAULT '[]'::jsonb,
      max_addons integer DEFAULT 0,
      flavor_ids jsonb DEFAULT '[]'::jsonb,
      external_id text,
      stock double precision,
      available_for_delivery boolean DEFAULT true,
      available_in_store boolean DEFAULT true,
      available_for_kiosk boolean DEFAULT true
    )`,
    `CREATE TABLE IF NOT EXISTS orders (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      items jsonb NOT NULL,
      total double precision NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'pending',
      created_at bigint NOT NULL,
      type text DEFAULT 'kiosk',
      payment_method text DEFAULT '',
      customer_name text DEFAULT '',
      customer_phone text,
      customer_id text,
      customer_email text DEFAULT '',
      customer_cpf text DEFAULT '',
      delivery_type text,
      delivery_address text,
      delivery_cep text DEFAULT '',
      delivery_neighborhood text DEFAULT '',
      delivery_fee double precision DEFAULT 0,
      table_number text,
      table_id text,
      driver_id text,
      driver_name text,
      delivery_status text DEFAULT 'pending',
      delivery_accepted_at bigint,
      delivery_completed_at bigint,
      scheduled_time text
    )`,
    `CREATE TABLE IF NOT EXISTS delivery_zones (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      neighborhood text NOT NULL,
      cep_start text NOT NULL,
      cep_end text NOT NULL,
      fee double precision NOT NULL DEFAULT 5.00,
      is_active boolean DEFAULT true,
      created_at bigint NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS drivers (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      name text NOT NULL,
      phone text NOT NULL,
      vehicle text DEFAULT 'Moto (Honda Fan - Placa XXX-0000)',
      pix_key text DEFAULT '',
      status text DEFAULT 'available',
      pin_code text DEFAULT '1234',
      created_at bigint NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS restaurant_tables (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      number integer NOT NULL,
      name text NOT NULL,
      section text DEFAULT 'Salão Principal',
      capacity integer DEFAULT 4,
      status text DEFAULT 'available',
      is_active boolean DEFAULT true,
      created_at bigint NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS store_info (
      id text PRIMARY KEY DEFAULT 'default',
      tenant_id text NOT NULL DEFAULT 'default',
      name text DEFAULT 'Eu Adoro Isso',
      theme_color text DEFAULT '#e6a800',
      add_button_color text DEFAULT '#e6a800',
      icon_color text DEFAULT '#e6a800',
      header_phrase text DEFAULT 'O Sabor da Tradição',
      logo_url text DEFAULT '',
      address text DEFAULT '',
      hours text DEFAULT '',
      instagram text DEFAULT '',
      whatsapp text DEFAULT '',
      category_title_color text DEFAULT '#e6a800',
      delivery_enabled boolean DEFAULT true,
      delivery_markup_percent double precision DEFAULT 0,
      delivery_schedule_enabled boolean DEFAULT false,
      delivery_schedule_slots text DEFAULT '["08:00","08:30","09:00","09:30","10:00","10:30","11:00","11:30","12:00","12:30","13:00","13:30","14:00","14:30","15:00","15:30","16:00","16:30","17:00","17:30","18:00","18:30","19:00","19:30"]',
      min_order_value double precision DEFAULT 0,
      in_store_enabled boolean DEFAULT true,
      kiosk_enabled boolean DEFAULT true,
      require_qr_code_for_ordering boolean DEFAULT true,
      is_open boolean DEFAULT true,
      ntfy_topic text DEFAULT 'euadoroisso_pedidos',
      ntfy_enabled boolean DEFAULT false,
      tv_ticker_text text DEFAULT '🥖 Pães quentinhos saindo a toda hora! Experimente nossos cafés e salgados especiais. Peça pelo app ou no balcão!',
      tv_mode text DEFAULT 'fullscreen_media',
      tv_selected_categories text DEFAULT '[]',
      tv_sound_enabled boolean DEFAULT false,
      tv_show_clock boolean DEFAULT true,
      tv_show_captions boolean DEFAULT false,
      is_maintenance boolean DEFAULT false,
      maintenance_message text DEFAULT 'Estamos atualizando nosso cardápio e sistemas para melhor atendê-lo. Voltaremos em breve!',
      weekly_schedule text DEFAULT '[]',
      auto_open_close boolean DEFAULT false,
      force_open boolean DEFAULT false,
      closed_message text DEFAULT 'Estamos fechados no momento. Confira nossos horários de atendimento!',
      ai_agent_enabled boolean DEFAULT true,
      ai_agent_name text DEFAULT 'Atendente Virtual',
      ai_agent_tone text DEFAULT 'amigavel',
      ai_agent_custom_prompt text DEFAULT '',
      ai_agent_whatsapp_phone text DEFAULT '',
      ai_agent_whatsapp_default_message text DEFAULT 'Olá! Gostaria de fazer um pedido ou tirar uma dúvida.',
      ai_agent_training_examples text DEFAULT '[]',
      ai_agent_knowledge_base text DEFAULT '',
      ai_agent_forbidden_phrases text DEFAULT '',
      ai_agent_creativity double precision DEFAULT 0.65,
      ai_agent_anti_repeat boolean DEFAULT true,
      in_store_gps_validation boolean DEFAULT false,
      in_store_latitude double precision DEFAULT -23.5505,
      in_store_longitude double precision DEFAULT -46.6333,
      in_store_max_radius_meters integer DEFAULT 150,
      in_store_pin_validation boolean DEFAULT false,
      in_store_pin_code text DEFAULT '1234',
      preferred_printer_name text DEFAULT 'Impressora Térmica 80mm',
      printer_cut_mode text DEFAULT 'partial',
      printer_copies integer DEFAULT 2,
      totem_printer_cut_mode text DEFAULT 'partial',
      totem_printer_copies integer DEFAULT 2,
      totem_printer_bottom_space_cm double precision DEFAULT 2.5,
      windows_printer_cut_mode text DEFAULT 'partial',
      windows_printer_copies integer DEFAULT 2,
      windows_printer_bottom_space_cm double precision DEFAULT 8.0,
      configured_printers text DEFAULT '[]',
      caixa_printer_name text DEFAULT 'Impressora Térmica 80mm',
      auto_print_orders_on_caixa boolean DEFAULT false,
      printer_connection_type text DEFAULT 'network',
      network_printer_ip text DEFAULT '',
      network_printer_port integer DEFAULT 9100,
      mercado_pago_enabled boolean DEFAULT false,
      mercado_pago_access_token text DEFAULT '',
      mercado_pago_public_key text DEFAULT '',
      mercado_pago_pix_key text DEFAULT '',
      delivery_estimated_time_min integer DEFAULT 35,
      delivery_estimated_time_max integer DEFAULT 50,
      online_payment_enabled boolean DEFAULT false,
      online_payment_operator text DEFAULT 'sicoob',
      online_payment_public_key text DEFAULT '',
      online_payment_secret_key text DEFAULT '',
      show_product_descriptions boolean DEFAULT true,
      padrao_tables_enabled boolean DEFAULT false
    )`,
    `CREATE TABLE IF NOT EXISTS tv_media (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      title text NOT NULL,
      type text NOT NULL DEFAULT 'video',
      url text NOT NULL,
      duration_seconds integer DEFAULT 15,
      "order" integer DEFAULT 0,
      show_captions boolean DEFAULT false,
      fit_mode text DEFAULT 'fit',
      is_active boolean DEFAULT true,
      created_at timestamp DEFAULT now()
    )`,
    `CREATE TABLE IF NOT EXISTS app_installs (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      platform text DEFAULT 'unknown',
      browser text DEFAULT 'unknown',
      device_type text DEFAULT 'mobile',
      installed_at bigint NOT NULL,
      user_agent text DEFAULT ''
    )`,
    `CREATE TABLE IF NOT EXISTS customers (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      name text NOT NULL,
      phone text NOT NULL,
      email text DEFAULT '',
      cpf text DEFAULT '',
      password text DEFAULT '123456',
      address text DEFAULT '',
      street text DEFAULT '',
      number text DEFAULT '',
      complement text DEFAULT '',
      neighborhood text DEFAULT '',
      cep text DEFAULT '',
      source text DEFAULT 'cadastro_cardapio',
      total_orders integer DEFAULT 0,
      total_spent double precision DEFAULT 0,
      last_order_at bigint,
      created_at bigint NOT NULL,
      tags text DEFAULT '[]',
      notes text DEFAULT '',
      default_address_id text,
      status text DEFAULT 'approved',
      min_order_value double precision DEFAULT 0,
      loyalty_points integer DEFAULT 0,
      loyalty_lifetime_points integer DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS customer_addresses (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      customer_id text REFERENCES customers(id),
      alias text DEFAULT 'Principal',
      street text NOT NULL,
      number text NOT NULL,
      complement text,
      neighborhood text NOT NULL,
      cep text NOT NULL,
      reference text,
      is_default boolean DEFAULT false,
      created_at bigint NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS totem_backups (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      name text NOT NULL,
      created_at text NOT NULL,
      active_categories_count integer DEFAULT 0,
      active_products_count integer DEFAULT 0,
      categories jsonb DEFAULT '[]'::jsonb,
      products jsonb DEFAULT '[]'::jsonb
    )`,
    `CREATE TABLE IF NOT EXISTS coupons (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      code text NOT NULL,
      description text DEFAULT '',
      discount_type text NOT NULL DEFAULT 'percent',
      discount_value double precision NOT NULL DEFAULT 10,
      min_order_value double precision DEFAULT 0,
      is_active boolean DEFAULT true,
      usage_count integer DEFAULT 0,
      created_at bigint NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS table_calls (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      table_number text NOT NULL,
      call_type text NOT NULL DEFAULT 'attendant',
      payment_preference text DEFAULT '',
      note text DEFAULT '',
      bill_total double precision DEFAULT 0,
      split_count integer DEFAULT 1,
      status text NOT NULL DEFAULT 'pending',
      created_at bigint NOT NULL,
      resolved_at bigint
    )`,
    `CREATE TABLE IF NOT EXISTS fresh_batch_schedules (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      label text NOT NULL,
      voice_message text DEFAULT '',
      time text NOT NULL,
      days_of_week jsonb DEFAULT '[0,1,2,3,4,5,6]'::jsonb,
      duration_minutes integer DEFAULT 10,
      voice_enabled boolean DEFAULT true,
      voice_repeat_count integer DEFAULT 1,
      active boolean DEFAULT true,
      last_triggered_date text DEFAULT '',
      created_at bigint NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS fresh_batch_presets (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      short text NOT NULL,
      label text NOT NULL,
      icon text DEFAULT '🥖',
      sort_order integer DEFAULT 0,
      created_at bigint NOT NULL
    )`,
    `ALTER TABLE customers ADD COLUMN IF NOT EXISTS loyalty_points integer DEFAULT 0`,
    `ALTER TABLE customers ADD COLUMN IF NOT EXISTS loyalty_lifetime_points integer DEFAULT 0`,
    `CREATE TABLE IF NOT EXISTS loyalty_configs (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      enabled boolean DEFAULT true,
      program_name text DEFAULT 'Clube Fidelidade',
      mode text DEFAULT 'points',
      points_per_real double precision DEFAULT 1,
      min_order_value double precision DEFAULT 15,
      reward_threshold integer DEFAULT 100,
      reward_type text DEFAULT 'fixed',
      reward_value double precision DEFAULT 15,
      reward_description text DEFAULT 'R$ 15,00 de desconto no próximo pedido',
      welcome_bonus integer DEFAULT 10,
      updated_at bigint NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS loyalty_transactions (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      customer_id text NOT NULL,
      customer_phone text DEFAULT '',
      customer_name text DEFAULT '',
      order_id text DEFAULT '',
      type text NOT NULL,
      points integer NOT NULL,
      description text DEFAULT '',
      created_at bigint NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS crm_campaigns (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      name text NOT NULL,
      segment text NOT NULL DEFAULT 'all',
      message_template text NOT NULL,
      coupon_code text DEFAULT '',
      target_count integer DEFAULT 0,
      sent_count integer DEFAULT 0,
      status text DEFAULT 'active',
      created_at bigint NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS whatsapp_bot_configs (
      id text PRIMARY KEY,
      tenant_id text NOT NULL DEFAULT 'default',
      enabled boolean DEFAULT true,
      bot_name text DEFAULT 'Atendente WhatsApp',
      whatsapp_number text DEFAULT '',
      welcome_message text DEFAULT 'Olá! Bem-vindo à {loja}! Como posso ajudar você hoje?',
      offline_message text DEFAULT 'No momento estamos fechados. Confira nossos horários e cardápio em: {link}',
      use_ai_fallback boolean DEFAULT true,
      auto_send_menu_link boolean DEFAULT true,
      quick_replies jsonb DEFAULT '[]'::jsonb,
      webhook_token text DEFAULT '',
      api_provider text DEFAULT 'evolution',
      api_endpoint text DEFAULT '',
      api_key text DEFAULT '',
      messages_handled integer DEFAULT 0,
      updated_at bigint NOT NULL
    )`,
  ];

  try {
    for (const sql of ddlStatements) {
      await pool.query(sql);
    }
    console.log('[DB] ✅ Todas as tabelas PostgreSQL verificadas/criadas com sucesso.');
  } catch (err: any) {
    console.warn('[DB] Aviso ao criar tabelas automaticamente (use npm run db:push se necessário):', err?.message || err);
  }
}

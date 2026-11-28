import express from 'express';
import { db } from '../db/index.ts';
import { users, storeInfo } from '../db/schema.ts';
import { eq } from 'drizzle-orm';

export function setupAuthRoutes(app: express.Express) {
  app.post('/api/auth/register-tenant', async (req, res) => {
    try {
      const { companyName, email, password } = req.body;
      const tenantId = `tenant_${Math.random().toString(36).substring(2, 9)}`;

      // 1. Criar entrada na store_info para o novo tenant
      await (db as any).insert(storeInfo).values({
        id: `store_${tenantId}`,
        name: companyName,
        tenantId: tenantId,
      });

      // 2. Criar usuário admin para essa empresa
      await (db as any).insert(users).values({
        uid: `user_${tenantId}_admin`,
        email: email,
        password: password,
        role: 'admin',
        tenantId: tenantId,
      });

      console.log(`[Auth] Provisionado novo tenant: ${tenantId} para ${companyName}`);

      res.json({ success: true, tenantId });
    } catch (error) {
      console.error('[Auth] Erro ao registrar empresa:', error);
      res.status(500).json({ error: 'Erro ao registrar empresa.' });
    }
  });
}

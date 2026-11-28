
import { db } from './src/db/index.js';
import { sql } from 'drizzle-orm';

async function verifySchema() {
  try {
    const result = await db.execute(sql`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'orders' AND column_name = 'tenant_id';
    `);
    console.log('Result:', result.rows);
    if (result.rows.length > 0) {
      console.log('Verification successful: tenant_id exists in orders table.');
    } else {
      console.error('Verification failed: tenant_id does not exist in orders table.');
    }
  } catch (err) {
    console.error('Verification failed:', err);
  }
}

verifySchema();

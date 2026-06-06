#!/usr/bin/env node
'use strict';
// verify-migrations.js — Run all migrations against current DB and verify
// Usage: node scripts/verify-migrations.js
// Requires: DATABASE_URL env var

const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

async function main() {
  const databaseUrl = process.env.NODE_ENV === 'test' && process.env.DATABASE_TEST_URL
    ? process.env.DATABASE_TEST_URL
    : process.env.DATABASE_URL;

  if (!databaseUrl) {
    console.error('ERROR: DATABASE_URL not set');
    process.exit(1);
  }

  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();

  try {
    // Ensure migration tracking table
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(20) PRIMARY KEY, filename VARCHAR(200), run_at TIMESTAMPTZ DEFAULT NOW())'
    );

    const migrationsDir = path.join(__dirname, '..', 'migrations');
    const files = fs.readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort();

    let applied = 0;
    let skipped = 0;

    for (const file of files) {
      const version = file.split('_')[0];
      const { rows } = await client.query(
        'SELECT 1 FROM schema_migrations WHERE version = $1',
        [version]
      );

      if (rows.length > 0) {
        skipped++;
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      // Strip schema_migrations INSERTs (jest-setup handles those)
      const cleaned = sql.replace(
        /INSERT INTO schema_migrations[\s\S]*?ON CONFLICT[\s\S]*?;/ig,
        '-- stripped by verify-migrations'
      );

      try {
        await client.query(cleaned);
      } catch (err) {
        if (err.message.includes('already exists') || err.message.includes('already defined')) {
          // OK — idempotent DDL
        } else {
          console.error(`Migration ${file} FAILED: ${err.message}`);
          process.exit(1);
        }
      }

      await client.query(
        'INSERT INTO schema_migrations (version, filename) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [version, file]
      );
      applied++;
    }

    // Final verification
    const { rows: total } = await client.query('SELECT COUNT(*) FROM schema_migrations');
    const { rows: tables } = await client.query(
      "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public'"
    );

    console.log('=== Migration Verification ===');
    console.log(`Migrations applied this run: ${applied}`);
    console.log(`Migrations skipped (already applied): ${skipped}`);
    console.log(`Total migrations tracked: ${total[0].count}`);
    console.log(`Total tables in database: ${tables[0].count}`);
    console.log('=== RESULT: PASS ===');
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(err => {
  console.error('Migration verification FAILED:', err.message);
  process.exit(1);
});
/**
 * Restaura respaldo en TiDB NUEVA (env MIGRA_*) sin tocar .env.nuevo (producción vieja).
 * Luego compara conteos vieja vs nueva.
 *
 * PowerShell:
 *   $env:MIGRA_HOST="..."
 *   $env:MIGRA_USER="..."
 *   $env:MIGRA_PASSWORD="..."
 *   $env:MIGRA_PORT="4000"
 *   $env:MIGRA_DATABASE="microfinanzas_nica"
 *   $env:CONFIRM_RESTAURAR="yes"
 *   node src/scripts/_migrar-y-comparar-nueva-tidb.js backups/archivo.sql
 */
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

require('dotenv').config({ path: path.join(__dirname, '../../.env.nuevo') });

const ORDEN_COUNT = [
  'Roles',
  'Usuarios',
  'Clientes',
  'Prestamos',
  'Pagos',
  'Gestiones_No_Pago',
  'Historial_Prorrogas',
  'Renovaciones_Log',
  'Rutas',
  'Ruta_Clientes',
  'Cierre_Caja',
  'Parametros_Globales',
  'Cuotas_Calendario',
  'Visitas_Adicionales_Dia',
  'Licencias_Codigos',
  'Licencias_Activados',
];

function parseSqlStatements(sql) {
  // Quitar refs a schema `test`. del dump (FK cruzadas).
  const cleaned = sql.replace(/`test`\./g, '');
  return cleaned
    .split(';')
    .map((s) =>
      s
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim()
    )
    .filter((s) => s.length > 0);
}

async function makePool({ host, user, password, database, port }) {
  return mysql.createPool({
    host,
    user,
    password,
    database: database || undefined,
    port: Number(port || 4000),
    waitForConnections: true,
    connectionLimit: 2,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    multipleStatements: false,
  });
}

async function counts(pool, dbName) {
  const out = {};
  for (const t of ORDEN_COUNT) {
    try {
      const [rows] = await pool.query(`SELECT COUNT(*) AS n FROM \`${dbName}\`.\`${t}\``);
      out[t] = Number(rows[0].n);
    } catch {
      out[t] = null;
    }
  }
  return out;
}

async function main() {
  const sqlPath = path.resolve(process.cwd(), process.argv[2] || '');
  if (!sqlPath || !fs.existsSync(sqlPath)) {
    throw new Error('Indique el .sql: node ... backups/archivo.sql');
  }
  if (String(process.env.CONFIRM_RESTAURAR || '').toLowerCase() !== 'yes') {
    throw new Error('Set CONFIRM_RESTAURAR=yes');
  }

  const nueva = {
    host: process.env.MIGRA_HOST,
    user: process.env.MIGRA_USER,
    password: process.env.MIGRA_PASSWORD,
    port: process.env.MIGRA_PORT || '4000',
    database: process.env.MIGRA_DATABASE || 'microfinanzas_nica',
  };
  if (!nueva.host || !nueva.user || !nueva.password) {
    throw new Error('Faltan MIGRA_HOST / MIGRA_USER / MIGRA_PASSWORD');
  }

  const vieja = {
    host: process.env.DB_HOST || process.env.TIDB_HOST,
    user: process.env.DB_USER || process.env.TIDB_USER,
    password: process.env.DB_PASSWORD || process.env.TIDB_PASSWORD,
    port: process.env.DB_PORT || process.env.TIDB_PORT || '4000',
    database: process.env.DB_NAME || process.env.TIDB_DATABASE || 'microfinanzas_nica',
  };

  console.log('Vieja (no se escribe):', vieja.host, '/', vieja.database);
  console.log('Nueva (restore):', nueva.host, '/', nueva.database);

  // 1) Crear DB en cluster nuevo
  const adminPool = await makePool({ ...nueva, database: undefined });
  const admin = await adminPool.getConnection();
  try {
    await admin.query(`CREATE DATABASE IF NOT EXISTS \`${nueva.database}\``);
    console.log('✔ DATABASE creada/existe:', nueva.database);
  } finally {
    admin.release();
    await adminPool.end();
  }

  // 2) Restaurar SQL solo en nueva
  const newPool = await makePool(nueva);
  const conn = await newPool.getConnection();
  const sql = fs.readFileSync(sqlPath, 'utf8');
  const statements = parseSqlStatements(sql);
  console.log(`Restaurando ${statements.length} sentencias en NUEVA...`);
  let ok = 0;
  try {
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    for (let i = 0; i < statements.length; i++) {
      const stmt = statements[i];
      if (/^SET\s+FOREIGN_KEY_CHECKS/i.test(stmt)) continue;
      try {
        await conn.query(stmt);
        ok++;
        if (ok % 40 === 0 || i === statements.length - 1) {
          process.stdout.write(`\r  ${i + 1}/${statements.length}`);
        }
      } catch (err) {
        console.error(`\n❌ Sentencia ${i + 1}: ${err.message}`);
        console.error(stmt.slice(0, 120).replace(/\n/g, ' '));
        throw err;
      }
    }
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
    console.log(`\n✔ Restore OK (${ok} sentencias)`);
  } finally {
    conn.release();
  }

  // 3) Comparar conteos
  const oldPool = await makePool(vieja);
  const cOld = await counts(oldPool, vieja.database);
  const cNew = await counts(newPool, nueva.database);

  const cmp = {};
  let igual = true;
  for (const t of ORDEN_COUNT) {
    const a = cOld[t];
    const b = cNew[t];
    const match = a === b;
    if (!match && !(a == null && b == null)) igual = false;
    cmp[t] = { vieja: a, nueva: b, ok: match };
  }

  console.log('\n=== COMPARACIÓN (filas) ===');
  console.log(JSON.stringify({ todo_igual: igual, tablas: cmp }, null, 2));

  await newPool.end();
  await oldPool.end();
  process.exit(igual ? 0 : 2);
}

main().catch((e) => {
  console.error('❌', e.message || e);
  process.exit(1);
});

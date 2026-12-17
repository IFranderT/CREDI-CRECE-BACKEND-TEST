require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const mysql = require('mysql2/promise');
const XLSX = require('xlsx');
const path = require('path');

(async () => {
  const rows = XLSX.utils.sheet_to_json(
    XLSX.readFile(path.join(__dirname, '../../../CrediCrece_carga_masiva_corte_27072026.xlsx')).Sheets
      .Cartera,
    { defval: '' }
  );
  const sinX = rows.filter((r) => !String(r.direccion || '').trim());
  console.log('Excel sin direccion:', sinX.length);
  for (const r of sinX) {
    console.log(' ', r.codigo_cliente, String(r.nombre_completo).slice(0, 45), '| cob:', r.cobrador_email);
  }

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });
  const [db] = await conn.query(
    `SELECT c.id, c.nombre_completo, c.direccion, u.email AS cobrador
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.deleted_at IS NULL
       AND (c.direccion IS NULL OR TRIM(c.direccion) = '')
     ORDER BY c.id`
  );
  console.log('\nNube sin direccion:', db.length);
  for (const r of db) {
    console.log(' ', r.id, String(r.nombre_completo).slice(0, 45), '| cob:', r.cobrador);
  }
  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

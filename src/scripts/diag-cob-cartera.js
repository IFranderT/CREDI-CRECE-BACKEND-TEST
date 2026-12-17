require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');

(async () => {
  const wb = XLSX.readFile(
    path.join(__dirname, '../../../Cartera_cedicrece_16072026_DIAS_Y_REVISION_TASA.xlsx')
  );
  const rows = XLSX.utils.sheet_to_json(wb.Sheets.Cartera, { defval: '' });
  const sinCob = rows.filter((r) => !String(r.cobrador_email || r.cobrador || '').trim());
  console.log('Sin cobrador origen:', sinCob.map((r) => ({ n: r.nombre_completo, ced: r.cedula, marca: r.marca })));

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });
  const [u] = await conn.query(
    `SELECT u.email, u.nombre_completo FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id WHERE r.nombre = 'COBRADOR' AND u.activo = 1`
  );
  console.log('Cobradores DB:', u);
  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

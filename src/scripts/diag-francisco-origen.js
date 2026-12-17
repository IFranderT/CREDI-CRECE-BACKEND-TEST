require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const mysql = require('mysql2/promise');

const PID = '1226a281-56cc-40d5-8f12-72530d489bc3';
const CID = 'CC-2023';

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });

  const [cli] = await conn.query(
    `SELECT id, nombre_completo, cedula, telefono, created_at, updated_at, cobrador_id
     FROM Clientes WHERE id = ?`,
    [CID]
  );
  console.log('Cliente:', JSON.stringify(cli[0], null, 2));

  // Tablas que puedan tener auditoría / carga
  for (const tbl of [
    'Cargas_Masivas',
    'Carga_Masiva_Log',
    'Importaciones',
    'Auditoria',
    'Audit_Log',
    'Logs_Sistema',
  ]) {
    try {
      const [cols] = await conn.query(`SHOW TABLES LIKE '${tbl}'`);
      if (!cols.length) {
        console.log(tbl + ': no existe');
        continue;
      }
      const [r] = await conn.query(`SELECT * FROM ${tbl} ORDER BY 1 DESC LIMIT 3`);
      console.log(tbl + ' sample:', JSON.stringify(r.slice(0, 1), null, 2));
    } catch (e) {
      console.log(tbl + ':', e.message);
    }
  }

  // Buscar en comentarios de prórrogas / cualquier mención
  const [pr] = await conn.query(
    `SELECT id, comentario, fecha_prorroga, saldo_anterior, semanas_extra
     FROM Historial_Prorrogas WHERE prestamo_id = ? ORDER BY fecha_prorroga`,
    [PID]
  );
  console.log('Prorrogas:', JSON.stringify(pr, null, 2));

  // ¿Hay columna created_at en Prestamos?
  const [pcols] = await conn.query(`SHOW COLUMNS FROM Prestamos`);
  console.log(
    'Prestamos cols:',
    pcols.map((c) => c.Field).join(', ')
  );

  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

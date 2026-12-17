require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });
  const id = '75fb58cf-8158-42cb-93b5-c1e6ec693a9b';

  const [all] = await p.query(
    `SELECT * FROM Historial_Prorrogas WHERE prestamo_id = ? ORDER BY id DESC`,
    [id]
  );
  console.log('=== Historial_Prorrogas ===');
  console.log(JSON.stringify(all, null, 2));

  const [vig] = await p.query(
    `SELECT COALESCE(SUM(semanas_extra),0) AS semanas_prorroga
     FROM Historial_Prorrogas
     WHERE prestamo_id = ? AND (deleted_at IS NULL OR deleted_at = '')`,
    [id]
  );
  console.log('=== suma vigente ===', vig[0]);

  const [[pr]] = await p.query(
    `SELECT id, plazo_semanas, tasa_interes_aplicada, monto_desembolsado, monto_total_pagar, cuota_semanal_base
     FROM Prestamos WHERE id = ?`,
    [id]
  );
  console.log('=== prestamo ===', pr);

  const [[log]] = await p.query(
    `SELECT plazo_semanas, nuevo_desembolso, tasa_aplicada, monto_total_a_pagar, cuota_semanal, fecha_renovacion
     FROM Renovaciones_Log
     WHERE prestamo_nuevo_id = ? AND (deleted_at IS NULL OR deleted_at = '')
     ORDER BY fecha_renovacion DESC LIMIT 1`,
    [id]
  );
  console.log('=== log ===', log);

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

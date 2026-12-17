require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');

const IDS = [
  '5ff1ec91-0dda-47f5-9877-7c7c2d67ccc1',
  '5a7f71ef-b820-4657-80b0-6064d9f1cf9d',
];

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });

  for (const id of IDS) {
    const [pr] = await p.query(
      `SELECT id, plazo_semanas, tasa_interes_aplicada, monto_desembolsado,
              monto_total_pagar, cuota_semanal_base, saldo_pendiente, estado, deleted_at
       FROM Prestamos WHERE id = ?`,
      [id]
    );
    const [h] = await p.query(
      `SELECT id, semanas_extra, comentario, deleted_at, fecha_prorroga
       FROM Historial_Prorrogas WHERE prestamo_id = ? ORDER BY fecha_prorroga`,
      [id]
    );
    const [log] = await p.query(
      `SELECT id, prestamo_nuevo_id, saldo_pendiente_anterior, nuevo_desembolso, efectivo_entregar,
              monto_total_a_pagar, cuota_semanal, tasa_aplicada, base_nominal, plazo_semanas, deleted_at
       FROM Renovaciones_Log WHERE prestamo_nuevo_id = ?`,
      [id]
    );
    console.log(JSON.stringify({ prestamo: pr[0], historial: h, log: log[0] }, null, 2));
  }
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

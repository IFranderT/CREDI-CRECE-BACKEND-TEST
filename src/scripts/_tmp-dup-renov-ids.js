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
  const prefs = [
    ['4be262fc', '23f9cd26'],
    ['b556a6f8', '8a825abb'],
    ['89844e1e', '01dd09f6'],
  ];
  for (const [a, b] of prefs) {
    const [rows] = await p.query(
      `SELECT id, prestamo_id, monto_pagado, fecha_pago, operador_id, cobrador_id,
              registrado_por_admin, deleted_at, tipo_cobro
       FROM Pagos WHERE id LIKE ? OR id LIKE ? ORDER BY fecha_pago`,
      [`${a}%`, `${b}%`]
    );
    const pid = rows[0]?.prestamo_id;
    const [logs] = await p.query(
      `SELECT id, prestamo_anterior_id, prestamo_nuevo_id, saldo_pendiente_anterior,
              efectivo_entregar, fecha_renovacion, cobrador_opero_id
       FROM Renovaciones_Log
       WHERE prestamo_anterior_id = ?
       ORDER BY fecha_renovacion`,
      [pid]
    );
    console.log(JSON.stringify({ pagos: rows, logs }, null, 2));
  }
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

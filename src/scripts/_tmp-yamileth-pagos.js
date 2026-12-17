require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

(async () => {
  const pagos = await query(
    `SELECT id, prestamo_id, monto_pagado, deleted_at, fecha_pago, tipo_cobro
     FROM Pagos
     WHERE prestamo_id IN (?, ?, ?)
     ORDER BY fecha_pago`,
    [
      '04366735-f89b-4648-8750-07f9e602413a',
      '708ad768-6e52-4d99-9ef1-1e9033ec87e4',
      '71d2edaf-4e5c-440c-b182-3d940c2a3a27',
    ]
  );
  const c283 = await query(`SELECT id, nombre_completo, cedula FROM Clientes WHERE id = 'CC-283'`);
  const c206 = await query(`SELECT id, nombre_completo, cedula FROM Clientes WHERE id = 'CC-206'`);
  console.log(JSON.stringify({ pagos, c283: c283[0], c206: c206[0] }, null, 2));
  await pool.end();
})();

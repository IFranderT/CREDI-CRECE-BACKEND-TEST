require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

(async () => {
  const id = 'ff55e384-4ffd-4446-a72b-03df913c5eb7';
  const p = await query(
    `SELECT id, estado, saldo_pendiente, monto_total_pagar, updated_at, is_synced
     FROM Prestamos WHERE id = ?`,
    [id]
  );
  console.log('prestamo meta', p[0]);

  // ¿Hay registro de liquidación en algún lado?
  try {
    const g = await query(
      `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE '%Liquid%'`
    );
    console.log('tablas liquid', g);
  } catch {}

  // Pagos soft-deleted?
  const del = await query(
    `SELECT id, monto_pagado, fecha_pago, tipo_cobro, deleted_at
     FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NOT NULL`,
    [id]
  );
  console.log('pagos borrados', del);

  // Saldo coherente: 6000 - 5030 = 970; 1 cuota = 750
  console.log('lectura', {
    total: 6000,
    pagado: 5030,
    deberia_saldo: 970,
    cuota: 750,
    falta_aprox_cuotas: (970 / 750).toFixed(2),
    estado_actual: 'Pagado / saldo 0 → sync bloquea cobro de hoy',
  });

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});

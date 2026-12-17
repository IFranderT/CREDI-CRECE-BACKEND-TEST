require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

(async () => {
  const nuevoId = '5f84d706-36e7-4622-879c-bd0aaa10710c';
  const previaId = '7d37a14a-528c-44ad-9972-43ea15e68325';

  const log = await query(`SELECT * FROM Renovaciones_Log WHERE prestamo_nuevo_id = ? OR prestamo_anterior_id = ?`, [
    nuevoId,
    previaId,
  ]);
  console.log('Renovaciones_Log', JSON.stringify(log, null, 2));

  const cols = await query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Pagos' ORDER BY ORDINAL_POSITION`
  );
  console.log(
    'Pagos cols',
    cols.map((c) => c.COLUMN_NAME)
  );

  const pagosPrev = await query(
    `SELECT id, monto_pagado, tipo_cobro, fecha_pago, cobrador_id
     FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL
     ORDER BY fecha_pago DESC LIMIT 20`,
    [previaId]
  );
  console.log('pagos previa', pagosPrev);

  // qué devolvería listPrestamosActivos para CC-16
  const row = await query(
    `SELECT p.id, p.monto_desembolsado, p.renovacion_previa_id,
            r.id AS renovacion_log_id,
            r.saldo_pendiente_anterior, r.nuevo_desembolso, r.base_nominal, r.efectivo_entregar
     FROM Prestamos p
     LEFT JOIN Renovaciones_Log r ON r.prestamo_nuevo_id = p.id
     WHERE p.id = ?`,
    [nuevoId]
  );
  console.log('join admin list', row);

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});

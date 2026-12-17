/**
 * Migdalia CC-9: form 27/7 pago 100 → saldo 5600 (después del pago).
 * Nube ya tiene saldo 5600; solo falta registrar el pago sin restar de nuevo.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { aplicarMontoACuotas } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const CODIGO = 'CC-9';
const FECHA = '2026-07-27';
const PAGO = 100;
const SALDO_FINAL = 5600;

(async () => {
  const rows = await query(
    `SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id, p.id AS prestamo_id, p.saldo_pendiente, p.estado
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
     WHERE c.id = ? AND c.deleted_at IS NULL
     LIMIT 1`,
    [CODIGO]
  );
  if (!rows.length) throw new Error('No se encontró préstamo activo CC-9');
  const p = rows[0];
  const saldoAntes = Number(p.saldo_pendiente);

  const dup = await query(
    `SELECT id, monto_pagado FROM Pagos
     WHERE prestamo_id = ? AND deleted_at IS NULL AND DATE(fecha_pago) = ?`,
    [p.prestamo_id, FECHA]
  );
  if (dup.length) {
    console.log(JSON.stringify({ ok: true, ya_existia: true, saldo: saldoAntes, pago: dup[0] }, null, 2));
    await pool.end();
    return;
  }

  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(
      `INSERT INTO Pagos
         (id, prestamo_id, cobrador_id, monto_pagado, fecha_pago, latitud, longitud,
          is_synced, registrado_por_admin, operador_id)
       VALUES (?, ?, ?, ?, ?, 0, 0, 1, 1, ?)`,
      [uuidv4(), p.prestamo_id, p.cobrador_id || null, PAGO, FECHA, p.cobrador_id || null]
    );
    await aplicarMontoACuotas(conn, p.prestamo_id, PAGO, FECHA);
    // Saldo del form ya refleja el pago; no restar otra vez
    await conn.execute(
      `UPDATE Prestamos SET saldo_pendiente = ?, updated_at = NOW(), is_synced = 1 WHERE id = ?`,
      [SALDO_FINAL, p.prestamo_id]
    );
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  const version = await bumpCarteraVersion();
  const after = await query(`SELECT saldo_pendiente, estado FROM Prestamos WHERE id = ?`, [p.prestamo_id]);
  console.log(
    JSON.stringify(
      {
        codigo: CODIGO,
        nombre: p.nombre_completo,
        saldo_antes: saldoAntes,
        pago_registrado: PAGO,
        fecha: FECHA,
        saldo_despues: Number(after[0].saldo_pendiente),
        estado: after[0].estado,
        version,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});

/**
 * CC-100 Cruz Elena Rivera — form 25-ago: pago C$630, saldo C$5620.
 * El teléfono de Vielka tenía el préstamo viejo (7672ad72…) con saldo 0;
 * el activo en nube es cc6043b4… (renovación 11-ago, recibo 001978).
 *
 *   CONFIRM_CC100_25AGO=yes node src/scripts/aplicar-pago-cc100-25ago.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const CODIGO = 'CC-100';
const PRESTAMO_ACTIVO = 'cc6043b4-323d-4127-a697-7628dc663290';
const COB = 'COB-mq879bqw';
const PAGO = 630;
const SALDO_FINAL = 5620;
const FECHA_PAGO = '2026-08-26 00:48:41'; // 25-ago 18:48 hora Nicaragua

(async () => {
  if (process.env.CONFIRM_CC100_25AGO !== 'yes') {
    console.log('Dry-run. Ejecute con CONFIRM_CC100_25AGO=yes para aplicar.');
    const rows = await query(
      `SELECT c.id, c.nombre_completo, p.id AS prestamo_id, p.estado, p.saldo_pendiente
       FROM Clientes c
       JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL
       WHERE c.id = ? AND p.estado = 'Activo'
       LIMIT 1`,
      [CODIGO]
    );
    console.log(JSON.stringify(rows[0] || null, null, 2));
    await pool.end();
    return;
  }

  const rows = await query(
    `SELECT c.id, c.nombre_completo, p.id AS prestamo_id, p.saldo_pendiente, p.estado, p.monto_total_pagar
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
     WHERE c.id = ? AND p.id = ?
     LIMIT 1`,
    [CODIGO, PRESTAMO_ACTIVO]
  );
  if (!rows.length) throw new Error('Préstamo activo CC-100 no encontrado');
  const row = rows[0];
  const saldoAntes = Number(row.saldo_pendiente);

  const { inicio, fin } = rangoDiaLocal('2026-08-25');
  const dup = await query(
    `SELECT id, monto_pagado, prestamo_id FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?
       AND prestamo_id IN (
         SELECT id FROM Prestamos WHERE cliente_id = ?
       )`,
    [inicio, fin, CODIGO]
  );
  if (dup.length) {
    console.log(JSON.stringify({ ok: true, ya_existia: true, pagos: dup, saldo: saldoAntes }, null, 2));
    await pool.end();
    return;
  }

  const conn = await getConnection();
  const pagoId = uuidv4();
  try {
    await conn.beginTransaction();
    await conn.execute(
      `INSERT INTO Pagos
         (id, prestamo_id, cobrador_id, monto_pagado, fecha_pago, latitud, longitud,
          is_synced, registrado_por_admin, operador_id)
       VALUES (?, ?, ?, ?, ?, 0, 0, 1, 1, ?)`,
      [pagoId, PRESTAMO_ACTIVO, COB, PAGO, FECHA_PAGO, COB]
    );
    await actualizarPrestamoTrasCobro(conn, PRESTAMO_ACTIVO, {
      esLiquidacion: false,
      prestamo: row,
      montoEfectivo: PAGO,
    });
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  const version = await bumpCarteraVersion(null, [COB]);
  const after = await query(`SELECT saldo_pendiente, estado FROM Prestamos WHERE id = ?`, [PRESTAMO_ACTIVO]);
  console.log(
    JSON.stringify(
      {
        ok: true,
        codigo: CODIGO,
        nombre: row.nombre_completo,
        prestamo_id: PRESTAMO_ACTIVO,
        pago_id: pagoId,
        saldo_antes: saldoAntes,
        pago_registrado: PAGO,
        saldo_despues: Number(after[0].saldo_pendiente),
        estado: after[0].estado,
        saldo_esperado_form: SALDO_FINAL,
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

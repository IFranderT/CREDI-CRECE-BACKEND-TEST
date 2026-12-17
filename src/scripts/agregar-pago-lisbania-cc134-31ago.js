/**
 * CC-134 Lisbania — agregar cobro C$ 4,000 del 31-ago-2026 y recalcular cierre Vielka.
 *
 *   node src/scripts/agregar-pago-lisbania-cc134-31ago.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const CODIGO = 'CC-134';
const PRESTAMO = 'd6f5c367-27f5-4290-a78e-2e3b6dc11d9e';
const MONTO = 4000;
const DIA = '2026-08-31';
const FECHA_PAGO = '2026-08-31 17:00:00';
const COB1 = 'COB-mq879bqw';
const SALDO_ESPERADO = 11000;

const money = (n) => Number(Number(n || 0).toFixed(2));

(async () => {
  const { inicio, fin } = rangoDiaLocal(DIA);

  const dup = await query(
    `SELECT id, monto_pagado FROM Pagos
     WHERE prestamo_id = ? AND deleted_at IS NULL
       AND fecha_pago >= ? AND fecha_pago < ? LIMIT 1`,
    [PRESTAMO, inicio, fin]
  );
  if (dup.length) {
    console.log('Ya existe pago el 31-8 para este préstamo', dup[0]);
    await pool.end();
    return;
  }

  const prRows = await query(
    `SELECT p.*, c.cobrador_id FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.id = ? AND p.estado = 'Activo' AND p.deleted_at IS NULL`,
    [PRESTAMO]
  );
  if (!prRows.length) throw new Error('Préstamo activo no encontrado');
  const prestamo = prRows[0];
  const saldoAntes = money(prestamo.saldo_pendiente);
  if (MONTO > saldoAntes + 0.01) {
    throw new Error(`Pago ${MONTO} > saldo ${saldoAntes}`);
  }

  const pagoId = uuidv4();
  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(
      `INSERT INTO Pagos (
         id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
         latitud, longitud, registrado_por_admin, operador_id, tipo_cobro, is_synced
       ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, 'abono', 1)`,
      [pagoId, PRESTAMO, COB1, MONTO, FECHA_PAGO, COB1]
    );
    await actualizarPrestamoTrasCobro(conn, PRESTAMO, {
      esLiquidacion: false,
      prestamo,
      montoEfectivo: MONTO,
    });
    await conn.commit();
  } catch (e) {
    try {
      await conn.rollback();
    } catch (_) {}
    throw e;
  } finally {
    conn.release();
  }

  const ver = await query(`SELECT saldo_pendiente FROM Prestamos WHERE id = ?`, [PRESTAMO]);
  if (Math.abs(money(ver[0].saldo_pendiente) - SALDO_ESPERADO) > 1) {
    throw new Error(`Saldo final ${ver[0].saldo_pendiente} != ${SALDO_ESPERADO}`);
  }

  const tot = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado), 0) AS monto
     FROM Pagos WHERE deleted_at IS NULL AND cobrador_id = ?
       AND fecha_pago >= ? AND fecha_pago < ?`,
    [COB1, inicio, fin]
  );
  const n = Number(tot[0].n);
  const monto = money(tot[0].monto);

  const cierre = await query(
    `SELECT id FROM Cierre_Caja
     WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ? LIMIT 1`,
    [COB1, DIA]
  );
  if (!cierre.length) throw new Error('Cierre 31-8 Vielka no encontrado');

  await query(
    `UPDATE Cierre_Caja
     SET monto_efectivo = ?, transacciones = ?,
         observaciones = ?, is_synced = 1, updated_at = NOW()
     WHERE id = ?`,
    [monto, n, `Cierre ${DIA} form 31-8-26 + CC-134 Lisbania: ${n} tx`, cierre[0].id]
  );

  await bumpCarteraVersion(null, [COB1]);

  console.log(
    JSON.stringify(
      {
        ok: true,
        codigo: CODIGO,
        pago_id: pagoId,
        monto: MONTO,
        saldo_antes: saldoAntes,
        saldo_despues: money(ver[0].saldo_pendiente),
        cierre: { cobrador: 'Vielka', transacciones: n, monto },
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

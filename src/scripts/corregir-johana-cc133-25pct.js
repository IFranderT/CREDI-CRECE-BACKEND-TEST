/**
 * CC-133 Johana Romero · recibo 001963 se cargó con regla vieja
 * (11 sem → 8+3 → 20%). Debe ser 25% · 10 base + 1 prórroga. Total 10,000.
 *
 *   node src/scripts/corregir-johana-cc133-25pct.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { query, getConnection, pool } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const CLIENTE = 'CC-133';
const RECIBO = '001963';
const MONTO = 8000;
const PCT = 0.25;
const TOTAL = 10000;
const PLAZO_BASE = 10;
const PRORROGA = 1;
const PLAZO_FINAL = 11;
const CUOTA = Number((TOTAL / PLAZO_BASE).toFixed(2)); // 1000

(async () => {
  const rows = await query(
    `SELECT p.id, p.monto_desembolsado, p.monto_total_pagar, p.saldo_pendiente,
            p.tasa_interes_aplicada, p.plazo_semanas, p.cuota_semanal_base,
            p.numero_recibo_fisico, p.estado, c.cobrador_id, c.nombre_completo
     FROM Prestamos p JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.cliente_id = ? AND p.deleted_at IS NULL AND p.estado = 'Activo' LIMIT 1`,
    [CLIENTE]
  );
  if (!rows.length) throw new Error('activo no encontrado');
  const p = rows[0];
  if (String(p.numero_recibo_fisico) !== RECIBO) {
    throw new Error(`recibo activo ${p.numero_recibo_fisico} != ${RECIBO}`);
  }
  if (Math.abs(Number(p.monto_desembolsado) - MONTO) > 0.01) {
    throw new Error(`monto ${p.monto_desembolsado} != ${MONTO}`);
  }

  const pagos = await query(
    `SELECT COALESCE(SUM(monto_pagado),0) AS s FROM Pagos
     WHERE prestamo_id = ? AND deleted_at IS NULL`,
    [p.id]
  );
  const sumPagos = Number(pagos[0].s);
  const saldoEsp = Number((TOTAL - sumPagos).toFixed(2));

  console.log('ANTES', {
    nombre: p.nombre_completo,
    tot: Number(p.monto_total_pagar),
    saldo: Number(p.saldo_pendiente),
    tasa: p.tasa_interes_aplicada,
    plazo: p.plazo_semanas,
    cuota: Number(p.cuota_semanal_base),
    sumPagos,
  });

  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(
      `UPDATE Historial_Prorrogas SET deleted_at = NOW(), is_synced = 1
       WHERE prestamo_id = ? AND deleted_at IS NULL`,
      [p.id]
    );
    await conn.execute(
      `UPDATE Prestamos SET
         tasa_interes_aplicada = ?,
         monto_total_pagar = ?,
         saldo_pendiente = ?,
         plazo_semanas = ?,
         cuota_semanal_base = ?,
         updated_at = NOW(),
         is_synced = 1
       WHERE id = ?`,
      [PCT, TOTAL, saldoEsp, PLAZO_BASE, CUOTA, p.id]
    );
    await conn.execute(
      `INSERT INTO Historial_Prorrogas (
         id, prestamo_id, semanas_extra, saldo_anterior, nueva_cuota_semanal,
         fecha_prorroga, comentario, is_synced
       ) VALUES (?, ?, ?, ?, ?, NOW(), ?, 1)`,
      [
        uuidv4(),
        p.id,
        PRORROGA,
        saldoEsp,
        CUOTA,
        'Corrección CC-133 Johana: 25% → 10 sem interés + 1 prórroga (antes 20%/8+3)',
      ]
    );
    await conn.execute(
      `UPDATE Prestamos SET plazo_semanas = ?, updated_at = NOW(), is_synced = 1 WHERE id = ?`,
      [PLAZO_FINAL, p.id]
    );
    await conn.execute(
      `UPDATE Renovaciones_Log SET
         tasa_aplicada = ?,
         monto_total_a_pagar = ?,
         plazo_semanas = ?,
         cuota_semanal = ?,
         updated_at = NOW(),
         is_synced = 1
       WHERE prestamo_nuevo_id = ? AND deleted_at IS NULL`,
      [PCT, TOTAL, PLAZO_BASE, CUOTA, p.id]
    );
    await conn.commit();

    const [after] = await conn.execute(
      `SELECT monto_desembolsado, monto_total_pagar, saldo_pendiente, tasa_interes_aplicada,
              plazo_semanas, cuota_semanal_base,
              (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
               WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL) AS prorroga
       FROM Prestamos p WHERE id = ?`,
      [p.id]
    );
    console.log('DESPUES', after[0]);
    console.log('Form 18-ago 910 → saldo', Number(after[0].saldo_pendiente) - 910);
    await bumpCarteraVersion(null, p.cobrador_id);
  } catch (e) {
    try {
      await conn.rollback();
    } catch {
      /* */
    }
    throw e;
  } finally {
    conn.release();
  }
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

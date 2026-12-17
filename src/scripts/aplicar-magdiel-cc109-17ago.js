/**
 * Magdiel CC-109 · cobro Accner 17-ago-2026 C$ 1,100
 * El form escribió saldo 40,000 (error). Saldo nube 13,400 → 12,300.
 *
 *   node src/scripts/aplicar-magdiel-cc109-17ago.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const CLIENTE = 'CC-109';
const DIA = '2026-08-17';
const FECHA_PAGO = '2026-08-17 12:00:00';
const MONTO = 1100;
const SALDO_ESPERADO_ANTES = 13400;
const SALDO_ESPERADO_DESPUES = 12300;
const COB1 = 'COB-mq879bqw';

const money = (n) => Number(Number(n || 0).toFixed(2));

(async () => {
  const rows = await query(
    `SELECT p.*, c.nombre_completo, c.cobrador_id
     FROM Prestamos p JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.cliente_id = ? AND p.deleted_at IS NULL AND p.estado = 'Activo'
     ORDER BY p.fecha_desembolso DESC LIMIT 1`,
    [CLIENTE]
  );
  if (!rows.length) throw new Error('CC-109 sin crédito activo');
  const p = rows[0];
  const saldoAntes = money(p.saldo_pendiente);
  console.log('ANTES', {
    nombre: p.nombre_completo,
    prestamo_id: p.id,
    saldo: saldoAntes,
    cobrador_id: p.cobrador_id,
  });

  const { inicio, fin } = rangoDiaLocal(DIA);
  const dup = await query(
    `SELECT id, monto_pagado, fecha_pago FROM Pagos
     WHERE prestamo_id = ? AND deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?`,
    [p.id, inicio, fin]
  );
  if (dup.length) {
    console.log('Ya hay cobro del 17', dup);
    await pool.end();
    return;
  }

  if (Math.abs(saldoAntes - SALDO_ESPERADO_ANTES) > 1) {
    throw new Error(`saldo nube ${saldoAntes} != ${SALDO_ESPERADO_ANTES}; no aplico a ciegas`);
  }

  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    const pagoId = uuidv4();
    await conn.execute(
      `INSERT INTO Pagos (
         id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
         latitud, longitud, registrado_por_admin, operador_id, is_synced
       ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, NULL, 1)`,
      [pagoId, p.id, p.cobrador_id || COB1, MONTO, FECHA_PAGO]
    );
    const saldoRestante = await actualizarPrestamoTrasCobro(conn, p.id, {
      esLiquidacion: false,
      prestamo: p,
      montoEfectivo: MONTO,
    });
    const despues = money(saldoRestante);
    if (Math.abs(despues - SALDO_ESPERADO_DESPUES) > 1) {
      throw new Error(`saldo resultante ${despues} != ${SALDO_ESPERADO_DESPUES}`);
    }
    await conn.commit();
    console.log('OK', { pagoId, pago: MONTO, saldo_despues: despues });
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

  await bumpCarteraVersion(null, p.cobrador_id || COB1);
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

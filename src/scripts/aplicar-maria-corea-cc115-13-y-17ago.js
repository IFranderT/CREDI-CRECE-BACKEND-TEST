/**
 * CC-115 María Corea — faltaban cobros:
 *   13-ago C$ 700
 *   17-ago C$ 500 (el form puso 200; el correcto es 500)
 * Saldo: 22,700 → 21,500
 *
 *   node src/scripts/aplicar-maria-corea-cc115-13-y-17ago.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const CLIENTE = 'CC-115';
const COB1 = 'COB-mq879bqw';
const SALDO_ANTES = 22700;
const SALDO_DESPUES = 21500;
const PAGOS = [
  { dia: '2026-08-13', fecha: '2026-08-13 12:00:00', monto: 700 },
  { dia: '2026-08-17', fecha: '2026-08-17 12:00:00', monto: 500 },
];

const money = (n) => Number(Number(n || 0).toFixed(2));

(async () => {
  const rows = await query(
    `SELECT p.*, c.nombre_completo, c.cobrador_id
     FROM Prestamos p JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.cliente_id = ? AND p.deleted_at IS NULL AND p.estado = 'Activo'
     ORDER BY p.fecha_desembolso DESC LIMIT 1`,
    [CLIENTE]
  );
  if (!rows.length) throw new Error('CC-115 sin crédito activo');
  const p = rows[0];
  const saldoAntes = money(p.saldo_pendiente);
  console.log('ANTES', { nombre: p.nombre_completo, recibo: p.numero_recibo_fisico, saldo: saldoAntes });
  if (Math.abs(saldoAntes - SALDO_ANTES) > 1) {
    throw new Error(`saldo nube ${saldoAntes} != ${SALDO_ANTES}`);
  }

  const conn = await getConnection();
  const hechos = [];
  try {
    await conn.beginTransaction();
    const [pr] = await conn.execute(
      `SELECT * FROM Prestamos WHERE id = ? AND deleted_at IS NULL AND estado = 'Activo' LIMIT 1`,
      [p.id]
    );
    if (!pr.length) throw new Error('no activo');

    for (const row of PAGOS) {
      const { inicio, fin } = rangoDiaLocal(row.dia);
      const [dup] = await conn.execute(
        `SELECT id, monto_pagado FROM Pagos
         WHERE prestamo_id = ? AND deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?`,
        [p.id, inicio, fin]
      );
      if (dup.length) {
        throw new Error(`${row.dia} ya tiene cobro ${dup[0].monto_pagado} (${dup[0].id})`);
      }
      const pagoId = uuidv4();
      await conn.execute(
        `INSERT INTO Pagos (
           id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
           latitud, longitud, registrado_por_admin, operador_id, is_synced
         ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, NULL, 1)`,
        [pagoId, p.id, p.cobrador_id || COB1, row.monto, row.fecha]
      );
      const saldoRestante = await actualizarPrestamoTrasCobro(conn, p.id, {
        esLiquidacion: false,
        prestamo: pr[0],
        montoEfectivo: row.monto,
      });
      pr[0].saldo_pendiente = saldoRestante;
      hechos.push({ dia: row.dia, monto: row.monto, saldo_despues: money(saldoRestante), pagoId });
    }

    const final = money(pr[0].saldo_pendiente);
    if (Math.abs(final - SALDO_DESPUES) > 1) {
      throw new Error(`saldo final ${final} != ${SALDO_DESPUES}`);
    }
    await conn.commit();
    console.log('OK', hechos, { saldo_final: final });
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

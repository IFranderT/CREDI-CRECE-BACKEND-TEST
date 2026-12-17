/**
 * Elda CC-110 · pago faltante 12-ago-2026 C$ 100 (Albaro / Cobrador 2)
 * Form: saldo 6680 → 6580. Ajusta Cierre_Caja del 12-ago.
 *
 *   node src/scripts/aplicar-elda-cc110-12ago.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const CLIENTE = 'CC-110';
const DIA = '2026-08-12';
/** Hora del formulario (Nicaragua) */
const FECHA_PAGO = '2026-08-12 17:23:40';
const MONTO = 100;
const SALDO_ESPERADO_ANTES = 6680;
const SALDO_ESPERADO_DESPUES = 6580;
const COB2 = 'COB-mq879qxc';

const money = (n) => Number(Number(n || 0).toFixed(2));

(async () => {
  const rows = await query(
    `SELECT p.*, c.nombre_completo, c.cobrador_id
     FROM Prestamos p JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.cliente_id = ? AND p.deleted_at IS NULL AND p.estado = 'Activo'
     ORDER BY p.fecha_desembolso DESC LIMIT 1`,
    [CLIENTE]
  );
  if (!rows.length) throw new Error('CC-110 sin crédito activo');
  const p = rows[0];
  const saldoAntes = money(p.saldo_pendiente);
  const cobradorId = p.cobrador_id || COB2;

  console.log('ANTES', {
    nombre: p.nombre_completo,
    prestamo_id: p.id,
    saldo: saldoAntes,
    cobrador_id: cobradorId,
  });

  const { inicio, fin } = rangoDiaLocal(DIA);
  const dup = await query(
    `SELECT id, monto_pagado, fecha_pago FROM Pagos
     WHERE prestamo_id = ? AND deleted_at IS NULL
       AND fecha_pago >= ? AND fecha_pago < ?
       AND ABS(monto_pagado - ?) < 0.02`,
    [p.id, inicio, fin, MONTO]
  );
  if (dup.length) {
    console.log('Ya existe pago de C$100 el 12-ago', dup);
  } else {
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
        [pagoId, p.id, cobradorId, MONTO, FECHA_PAGO]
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
      console.log('PAGO_OK', { pagoId, pago: MONTO, saldo_despues: despues });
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
  }

  // Alinear cierre del 12-ago para este cobrador
  const sumDia = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(pg.monto_pagado), 0) AS monto
     FROM Pagos pg
     WHERE pg.deleted_at IS NULL AND pg.cobrador_id = ?
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
    [cobradorId, inicio, fin]
  );
  const montoCierre = money(sumDia[0].monto);
  const nCierre = Number(sumDia[0].n);

  const cierre = await query(
    `SELECT id, monto_efectivo, transacciones, observaciones
     FROM Cierre_Caja
     WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ?
     LIMIT 1`,
    [cobradorId, DIA]
  );

  let cierreResult;
  if (!cierre.length) {
    const id = uuidv4();
    const obs = `Cierre alineado tras pago Elda CC-110 (${DIA}). +C$${MONTO}`;
    await query(
      `INSERT INTO Cierre_Caja (
         id, cobrador_id, fecha_cierre, monto_efectivo, transacciones,
         observaciones, latitud, longitud, is_synced
       ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 1)`,
      [id, cobradorId, `${DIA} 18:00:00`, montoCierre, nCierre, obs]
    );
    cierreResult = { accion: 'CREADO', id, monto: montoCierre, n: nCierre };
  } else {
    const c = cierre[0];
    const monAntes = money(c.monto_efectivo);
    const nAntes = Number(c.transacciones);
    const obs = `${c.observaciones || ''} | Ajuste Elda CC-110 12-ago +C$${MONTO}: ${monAntes}/${nAntes} → ${montoCierre}/${nCierre}`.trim();
    await query(
      `UPDATE Cierre_Caja
       SET monto_efectivo = ?, transacciones = ?, observaciones = ?, is_synced = 1, updated_at = NOW()
       WHERE id = ?`,
      [montoCierre, nCierre, obs.slice(0, 500), c.id]
    );
    cierreResult = {
      accion: 'AJUSTADO',
      id: c.id,
      antes: { monto: monAntes, n: nAntes },
      ahora: { monto: montoCierre, n: nCierre },
    };
  }

  const ver = await query(
    `SELECT ROUND(saldo_pendiente,2) AS saldo FROM Prestamos WHERE id = ?`,
    [p.id]
  );

  await bumpCarteraVersion(null, cobradorId);

  console.log(
    JSON.stringify(
      {
        cliente: CLIENTE,
        saldo_final: money(ver[0].saldo),
        cierre: cierreResult,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

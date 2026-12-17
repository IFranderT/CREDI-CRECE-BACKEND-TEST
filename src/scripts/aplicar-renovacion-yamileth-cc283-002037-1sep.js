/**
 * Renovación CC-283 Yamileth Hernandez Davila · recibo 002037
 * 1-sep-2026 · C$ 20,000 · 25% · 12 sem · Sábado · Álvaro
 * Saldo anterior C$ 5,500 · efectivo C$ 14,500
 *
 *   node src/scripts/aplicar-renovacion-yamileth-cc283-002037-1sep.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { recalcularCierreCajaSiExiste } = require('../utils/recalcularCierreCaja');

const CODIGO = 'CC-283';
const RECIBO = '002037';
const DIA = '2026-09-01';
const FECHA_PAGO = '2026-09-01 17:00:00';
const FECHA_RENOV = '2026-09-01 17:30:00';
const MONTO = 20000;
const PLAZO = 12;
const TASA_MENSUAL = 0.25 / 3; // 25% global en 12 sem
const DIAS = ['SABADO'];
const COB2 = 'COB-mq879qxc';
const ADMIN = 'USER-ADMIN-1';
const TOL = 1.01;

const money = (n) => Number(Number(n || 0).toFixed(2));

async function insertPago(conn, { pagoId, prestamoId, cobradorId, monto, tipo }) {
  try {
    await conn.execute(
      `INSERT INTO Pagos (
         id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
         latitud, longitud, registrado_por_admin, operador_id, tipo_cobro, is_synced
       ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, ?, 1)`,
      [pagoId, prestamoId, cobradorId, monto, FECHA_PAGO, cobradorId, tipo]
    );
  } catch (e) {
    if (!/tipo_cobro/i.test(String(e.message || ''))) throw e;
    await conn.execute(
      `INSERT INTO Pagos (
         id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
         latitud, longitud, registrado_por_admin, operador_id, is_synced
       ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, 1)`,
      [pagoId, prestamoId, cobradorId, monto, FECHA_PAGO, cobradorId]
    );
  }
}

(async () => {
  const yaRecibo = await query(
    `SELECT id, cliente_id FROM Prestamos WHERE numero_recibo_fisico = ? AND deleted_at IS NULL LIMIT 1`,
    [RECIBO]
  );
  if (yaRecibo.length) {
    console.log(JSON.stringify({ ok: true, motivo: 'recibo_ya_existe', data: yaRecibo[0] }, null, 2));
    await pool.end();
    return;
  }

  const yaLog = await query(
    `SELECT r.id FROM Renovaciones_Log r
     JOIN Prestamos p ON p.id = r.prestamo_nuevo_id
     WHERE p.cliente_id = ? AND DATE(r.fecha_renovacion) = ?`,
    [CODIGO, DIA]
  );
  if (yaLog.length) {
    console.log(JSON.stringify({ ok: true, motivo: 'ya_renovacion_hoy', id: yaLog[0].id }, null, 2));
    await pool.end();
    return;
  }

  const [viejoRow] = await query(
    `SELECT p.*, c.nombre_completo, c.cobrador_id
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.cliente_id = ? AND p.deleted_at IS NULL AND p.estado = 'Activo'
     ORDER BY p.fecha_desembolso DESC LIMIT 1`,
    [CODIGO]
  );
  if (!viejoRow) throw new Error(`${CODIGO} sin préstamo activo`);
  const viejo = viejoRow;
  const saldoAnt = money(viejo.saldo_pendiente);
  if (saldoAnt <= 0) throw new Error(`${CODIGO} saldo ${saldoAnt} inválido`);

  const calc = calcularCuotaYDistribucion(MONTO, PLAZO, DIAS, TASA_MENSUAL);
  if (Math.abs(calc.tasaInteresAplicada - 0.25) > 0.001) {
    throw new Error(`tasa ${calc.tasaInteresAplicada} != 25%`);
  }
  if (Math.abs(calc.montoTotalPagar - 25000) > 0.5) {
    throw new Error(`total ${calc.montoTotalPagar} != 25000`);
  }

  const { inicio, fin } = rangoDiaLocal(DIA);
  const dup = await query(
    `SELECT id FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL
     AND fecha_pago >= ? AND fecha_pago < ? LIMIT 1`,
    [viejo.id, inicio, fin]
  );
  if (dup.length) throw new Error(`${CODIGO} ya tiene pago hoy`);

  const nuevoId = uuidv4();
  const pagoId = uuidv4();
  const logId = uuidv4();
  const efectivo = money(MONTO - saldoAnt);
  const conn = await getConnection();

  try {
    await conn.beginTransaction();

    await insertPago(conn, {
      pagoId,
      prestamoId: viejo.id,
      cobradorId: COB2,
      monto: saldoAnt,
      tipo: 'renovacion',
    });
    await actualizarPrestamoTrasCobro(conn, viejo.id, {
      esLiquidacion: true,
      prestamo: viejo,
      montoEfectivo: saldoAnt,
    });

    await conn.execute(
      `INSERT INTO Prestamos (
        id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
        cuota_semanal_base, monto_total_pagar, saldo_pendiente, frecuencia_semana,
        dias_de_cobro, periodicidad, renovacion_previa_id, estado, fecha_desembolso,
        numero_recibo_fisico, cobrador_registro_id, cobrador_entrega_id, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', ?, 'Activo', ?, ?, ?, ?, 1)`,
      [
        nuevoId,
        CODIGO,
        MONTO,
        PLAZO,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        1,
        JSON.stringify(DIAS),
        viejo.id,
        DIA,
        RECIBO,
        COB2,
        COB2,
      ]
    );

    await conn.execute(
      `INSERT INTO Renovaciones_Log (
        id, prestamo_anterior_id, prestamo_nuevo_id, saldo_pendiente_anterior, nuevo_desembolso,
        base_nominal, tasa_aplicada, monto_total_a_pagar, cuota_semanal, fecha_renovacion,
        cobrador_opero_id, cobrador_entrega_id, plazo_semanas, efectivo_entregar, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        logId,
        viejo.id,
        nuevoId,
        saldoAnt,
        MONTO,
        MONTO,
        calc.tasaInteresAplicada,
        calc.montoTotalPagar,
        calc.cuotaSemanalBase,
        FECHA_RENOV,
        COB2,
        COB2,
        PLAZO,
        efectivo,
      ]
    );

    const cierre = await recalcularCierreCajaSiExiste(conn, COB2, DIA);
    if (!cierre) {
      const [tot] = await conn.execute(
        `SELECT COUNT(*) n, COALESCE(SUM(monto_pagado),0) m
         FROM Pagos WHERE deleted_at IS NULL AND cobrador_id = ?
           AND fecha_pago >= ? AND fecha_pago < ?`,
        [COB2, inicio, fin]
      );
      const n = Number(tot[0].n);
      const monto = money(tot[0].m);
      if (n > 0) {
        const cierreId = uuidv4();
        await conn.execute(
          `INSERT INTO Cierre_Caja (
             id, cobrador_id, fecha_cierre, monto_efectivo, transacciones, observaciones, latitud, longitud, is_synced
           ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 1)`,
          [
            cierreId,
            COB2,
            `${DIA} 18:00:00`,
            monto,
            n,
            `Cierre ${DIA} + renovación Yamileth CC-283 recibo ${RECIBO}`,
          ]
        );
      }
    }

    await conn.commit();
  } catch (e) {
    try {
      await conn.rollback();
    } catch (_) {}
    throw e;
  } finally {
    conn.release();
  }

  await bumpCarteraVersion(null, [COB2, viejo.cobrador_id].filter(Boolean));

  const ver = await query(
    `SELECT c.id, c.nombre_completo, u.nombre_completo cobrador,
            p.id prestamo_id, p.numero_recibo_fisico recibo, p.monto_desembolsado,
            p.plazo_semanas, ROUND(p.tasa_interes_aplicada*100,2) tasa_pct,
            p.monto_total_pagar, p.saldo_pendiente, p.dias_de_cobro, p.estado
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.estado = 'Activo' AND p.deleted_at IS NULL
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = ?`,
    [CODIGO]
  );

  const [totCob] = await query(
    `SELECT COUNT(*) n, ROUND(COALESCE(SUM(monto_pagado),0),2) m
     FROM Pagos WHERE deleted_at IS NULL AND cobrador_id = ?
       AND fecha_pago >= ? AND fecha_pago < ?`,
    [COB2, inicio, fin]
  );
  const [cierreRow] = await query(
    `SELECT monto_efectivo, transacciones FROM Cierre_Caja
     WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ?`,
    [COB2, DIA]
  );

  const renovHoy = await query(
    `SELECT COUNT(*) n FROM Renovaciones_Log
     WHERE deleted_at IS NULL AND fecha_renovacion >= ? AND fecha_renovacion < ?`,
    [inicio, fin]
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        renovacion: {
          codigo: CODIGO,
          cliente: viejo.nombre_completo,
          saldo_anterior: saldoAnt,
          nuevo_monto: MONTO,
          efectivo_entregar: efectivo,
          recibo: RECIBO,
          total_pagar: calc.montoTotalPagar,
          cuota: calc.cuotaSemanalBase,
          pago_liquidacion_id: pagoId,
          prestamo_nuevo_id: nuevoId,
          log_id: logId,
        },
        prestamo_activo: ver[0],
        cierre_alvaro: {
          recaudo_pagos: { tx: Number(totCob.n), monto: Number(totCob.m) },
          cierre: cierreRow[0] || null,
          cuadra:
            cierreRow.length &&
            Math.abs(Number(cierreRow[0].monto_efectivo) - Number(totCob.m)) <= TOL &&
            Number(cierreRow[0].transacciones) === Number(totCob.n),
        },
        renovaciones_hoy: Number(renovHoy[0].n),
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

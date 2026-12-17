/**
 * Completa renovación fallida CC-129 Javier Huembes:
 * el cobro del saldo (C$ 22,650) ya está; falta el crédito nuevo.
 *
 * Nuevo: C$ 30,000 · 25% global · 10 base + 2 prórroga · Viernes
 *
 *   node src/scripts/completar-renovacion-javier-cc129.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { aplicarProrrogaEnNube } = require('../utils/prorrogasNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const CLIENTE = 'CC-129';
const VIEJO = 'c8a102ee-9923-4f60-869f-bc9678a7468f';
const PAGO_SALDO = '8a912a4d-635d-4c60-8385-49d58974c173';
const MONTO = 30000;
const PLAZO_BASE = 10;
const PRORROGA = 2;
const TASA_MENSUAL = 0.1; // 25% global en 10 sem = 10% mensuales
const DIAS = ['VIERNES'];
const COB = 'COB-mq879bqw';
const SALDO_ANT = 22650;
const FECHA = '2026-08-20';
const FECHA_RENOV = '2026-08-20 21:53:00';

(async () => {
  const cliente = await query(
    `SELECT id, nombre_completo, cobrador_id FROM Clientes WHERE id = ? AND deleted_at IS NULL`,
    [CLIENTE]
  );
  if (!cliente.length) throw new Error('Cliente no encontrado');

  const viejo = await query(`SELECT * FROM Prestamos WHERE id = ?`, [VIEJO]);
  if (!viejo.length) throw new Error('Préstamo anterior no encontrado');
  if (String(viejo[0].estado) !== 'Pagado' || Number(viejo[0].saldo_pendiente) > 0.01) {
    throw new Error(
      `Préstamo anterior no está liquidado: estado=${viejo[0].estado} saldo=${viejo[0].saldo_pendiente}`
    );
  }

  const pago = await query(`SELECT * FROM Pagos WHERE id = ? AND deleted_at IS NULL`, [PAGO_SALDO]);
  if (!pago.length || Math.abs(Number(pago[0].monto_pagado) - SALDO_ANT) > 0.5) {
    throw new Error('No está el cobro de liquidación C$ 22,650');
  }

  const activos = await query(
    `SELECT id, estado, saldo_pendiente, monto_desembolsado
     FROM Prestamos
     WHERE cliente_id = ? AND deleted_at IS NULL AND estado = 'Activo'`,
    [CLIENTE]
  );
  if (activos.length) {
    console.log(JSON.stringify({ ok: false, ya_tiene_activo: activos }, null, 2));
    await pool.end();
    return;
  }

  const yaLog = await query(
    `SELECT id, prestamo_nuevo_id FROM Renovaciones_Log WHERE prestamo_anterior_id = ? LIMIT 1`,
    [VIEJO]
  );
  if (yaLog.length) {
    console.log(JSON.stringify({ ok: false, ya_renovacion_log: yaLog }, null, 2));
    await pool.end();
    return;
  }

  const calc = calcularCuotaYDistribucion(MONTO, PLAZO_BASE, DIAS, TASA_MENSUAL);
  // Esperado: tasa 0.25, total 37500, cuota 3750
  if (Math.abs(calc.tasaInteresAplicada - 0.25) > 0.0001) {
    throw new Error(`tasa inesperada ${calc.tasaInteresAplicada}`);
  }
  if (Math.abs(calc.montoTotalPagar - 37500) > 0.5) {
    throw new Error(`total inesperado ${calc.montoTotalPagar}`);
  }

  const nuevoId = uuidv4();
  const logId = uuidv4();
  const efectivo = Number((MONTO - SALDO_ANT).toFixed(2));
  const conn = await getConnection();

  try {
    await conn.beginTransaction();

    await conn.execute(
      `INSERT INTO Prestamos (
        id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
        cuota_semanal_base, monto_total_pagar, saldo_pendiente, frecuencia_semana, dias_de_cobro,
        periodicidad, renovacion_previa_id, estado, fecha_desembolso,
        cobrador_registro_id, cobrador_entrega_id, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', ?, 'Activo', ?, ?, ?, 1)`,
      [
        nuevoId,
        CLIENTE,
        MONTO,
        PLAZO_BASE,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        1,
        JSON.stringify(DIAS),
        VIEJO,
        FECHA,
        COB,
        COB,
      ]
    );

    await aplicarProrrogaEnNube(conn, {
      prestamo_id: nuevoId,
      semanas_extra: PRORROGA,
      comentario: `Renovación: ${PLAZO_BASE}+${PRORROGA} sem (prórroga sin interés extra)`,
      operador_id: COB,
    });

    await conn.execute(
      `INSERT INTO Renovaciones_Log (
        id, prestamo_anterior_id, prestamo_nuevo_id, saldo_pendiente_anterior, nuevo_desembolso,
        base_nominal, tasa_aplicada, monto_total_a_pagar, cuota_semanal, fecha_renovacion,
        cobrador_opero_id, cobrador_entrega_id, plazo_semanas, efectivo_entregar, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        logId,
        VIEJO,
        nuevoId,
        SALDO_ANT,
        MONTO,
        MONTO,
        calc.tasaInteresAplicada,
        calc.montoTotalPagar,
        calc.cuotaSemanalBase,
        FECHA_RENOV,
        COB,
        COB,
        PLAZO_BASE + PRORROGA,
        efectivo,
      ]
    );

    await conn.commit();
    await bumpCarteraVersion(null, COB);

    const after = await query(
      `SELECT id, estado, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
              cuota_semanal_base, monto_total_pagar, saldo_pendiente, dias_de_cobro,
              renovacion_previa_id, fecha_desembolso, numero_recibo_fisico
       FROM Prestamos WHERE id = ?`,
      [nuevoId]
    );

    console.log(
      JSON.stringify(
        {
          ok: true,
          cliente: cliente[0].nombre_completo,
          liquidacion_ya_registrada: { pago_id: PAGO_SALDO, monto: SALDO_ANT },
          nuevo: after[0],
          resumen: {
            monto: MONTO,
            tasa_global: '25%',
            plazo: `${PLAZO_BASE}+${PRORROGA}`,
            total_pagar: calc.montoTotalPagar,
            cuota: calc.cuotaSemanalBase,
            saldo_anterior: SALDO_ANT,
            efectivo_entregar: efectivo,
            dias: DIAS,
          },
          renovacion_log_id: logId,
        },
        null,
        2
      )
    );
  } catch (e) {
    try {
      await conn.rollback();
    } catch {
      /* */
    }
    throw e;
  } finally {
    conn.release();
    await pool.end();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

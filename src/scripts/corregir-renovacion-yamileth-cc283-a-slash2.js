/**
 * Corrige renovación Yamileth: revertir en CC-283 mal nombrado,
 * renombrar a /2 y reaplicar recibo 002037.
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
const VIEJO_ID = '04366735-f89b-4648-8750-07f9e602413a';
const NUEVO_ID = 'e3e1dcf0-cfa8-4b52-b348-d95ed878eb74';
const PAGO_ID = '40f1c4af-b7fe-4229-b0ad-c2e0f91aec4f';
const LOG_ID = 'd8113f6d-8112-4a0b-b076-d70f36ac4e2e';
const RECIBO = '002037';
const DIA = '2026-09-01';
const FECHA_PAGO = '2026-09-01 17:00:00';
const FECHA_RENOV = '2026-09-01 17:30:00';
const MONTO = 20000;
const PLAZO = 12;
const TASA_MENSUAL = 0.25 / 3;
const DIAS = ['SABADO'];
const COB2 = 'COB-mq879qxc';
const SALDO_ANT = 5500;
const NOMBRE_2 = 'YAMILETH HERNANDEZ DAVILA /2';
const CEDULA_2 = '4893001790000W/2';

const money = (n) => Number(Number(n || 0).toFixed(2));

async function insertPago(conn, { pagoId, prestamoId, monto }) {
  try {
    await conn.execute(
      `INSERT INTO Pagos (
         id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
         latitud, longitud, registrado_por_admin, operador_id, tipo_cobro, is_synced
       ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, 'renovacion', 1)`,
      [pagoId, prestamoId, COB2, monto, FECHA_PAGO, COB2]
    );
  } catch (e) {
    if (!/tipo_cobro/i.test(String(e.message || ''))) throw e;
    await conn.execute(
      `INSERT INTO Pagos (
         id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
         latitud, longitud, registrado_por_admin, operador_id, is_synced
       ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, 1)`,
      [pagoId, prestamoId, COB2, monto, FECHA_PAGO, COB2]
    );
  }
}

(async () => {
  const conn = await getConnection();
  try {
    await conn.beginTransaction();

    // 1) Revertir renovación errónea en CC-283 (nombre sin /2)
    await conn.execute(`UPDATE Pagos SET deleted_at = NOW() WHERE id = ?`, [PAGO_ID]);
    await conn.execute(`UPDATE Renovaciones_Log SET deleted_at = NOW() WHERE id = ?`, [LOG_ID]);
    await conn.execute(`UPDATE Prestamos SET deleted_at = NOW() WHERE id = ?`, [NUEVO_ID]);
    await conn.execute(
      `UPDATE Prestamos SET estado = 'Activo', saldo_pendiente = ?, is_synced = 1, updated_at = NOW() WHERE id = ?`,
      [SALDO_ANT, VIEJO_ID]
    );

    // 2) Cliente /2 (segunda línea Yamileth — recibo -2)
    await conn.execute(
      `UPDATE Clientes SET nombre_completo = ?, cedula = ?, is_synced = 1, updated_at = NOW() WHERE id = ?`,
      [NOMBRE_2, CEDULA_2, CODIGO]
    );

    await conn.commit();
  } catch (e) {
    try {
      await conn.rollback();
    } catch (_) {}
    throw e;
  } finally {
    conn.release();
  }

  // 3) Reaplicar renovación en CC-283 /2
  const calc = calcularCuotaYDistribucion(MONTO, PLAZO, DIAS, TASA_MENSUAL);
  const nuevoId = uuidv4();
  const pagoId = uuidv4();
  const logId = uuidv4();
  const efectivo = money(MONTO - SALDO_ANT);
  const { inicio, fin } = rangoDiaLocal(DIA);

  const viejo = await query(`SELECT * FROM Prestamos WHERE id = ?`, [VIEJO_ID]);
  if (!viejo.length || String(viejo[0].estado) !== 'Activo') {
    throw new Error('Préstamo anterior no restaurado');
  }

  const conn2 = await getConnection();
  try {
    await conn2.beginTransaction();
    await insertPago(conn2, { pagoId, prestamoId: VIEJO_ID, monto: SALDO_ANT });
    await actualizarPrestamoTrasCobro(conn2, VIEJO_ID, {
      esLiquidacion: true,
      prestamo: viejo[0],
      montoEfectivo: SALDO_ANT,
    });
    await conn2.execute(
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
        VIEJO_ID,
        DIA,
        RECIBO,
        COB2,
        COB2,
      ]
    );
    await conn2.execute(
      `INSERT INTO Renovaciones_Log (
        id, prestamo_anterior_id, prestamo_nuevo_id, saldo_pendiente_anterior, nuevo_desembolso,
        base_nominal, tasa_aplicada, monto_total_a_pagar, cuota_semanal, fecha_renovacion,
        cobrador_opero_id, cobrador_entrega_id, plazo_semanas, efectivo_entregar, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        logId,
        VIEJO_ID,
        nuevoId,
        SALDO_ANT,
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
    await recalcularCierreCajaSiExiste(conn2, COB2, DIA);
    await conn2.commit();
  } catch (e) {
    try {
      await conn2.rollback();
    } catch (_) {}
    throw e;
  } finally {
    conn2.release();
  }

  await bumpCarteraVersion(null, [COB2]);

  const ver = await query(
    `SELECT c.id, c.nombre_completo, c.cedula, p.numero_recibo_fisico recibo, p.saldo_pendiente, p.monto_desembolsado
     FROM Clientes c JOIN Prestamos p ON p.cliente_id=c.id AND p.estado='Activo' AND p.deleted_at IS NULL
     WHERE c.id IN ('CC-206', 'CC-283')`
  );
  const [tot] = await query(
    `SELECT COUNT(*) n, ROUND(SUM(monto_pagado),2) m FROM Pagos
     WHERE deleted_at IS NULL AND cobrador_id=? AND fecha_pago>=? AND fecha_pago<?`,
    [COB2, inicio, fin]
  );
  const [cierre] = await query(
    `SELECT monto_efectivo, transacciones FROM Cierre_Caja
     WHERE cobrador_id=? AND deleted_at IS NULL AND DATE(fecha_cierre)=?`,
    [COB2, DIA]
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        corregido: { codigo: CODIGO, nombre: NOMBRE_2, cedula: CEDULA_2, recibo: RECIBO },
        cc206_primera: ver.find((x) => x.id === 'CC-206'),
        cc283_segunda: ver.find((x) => x.id === 'CC-283'),
        cierre_alvaro: { pagos: tot[0], cierre: cierre[0], cuadra: Number(cierre[0]?.monto_efectivo) === Number(tot[0]?.m) },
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

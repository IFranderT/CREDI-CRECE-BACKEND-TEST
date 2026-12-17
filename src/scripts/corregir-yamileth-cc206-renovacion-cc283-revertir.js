/**
 * Corrige Yamileth: CC-283 sin renovación (restaurar 002012 C$5,500);
 * CC-206 es la /2 y recibe renovación 002037 con su saldo C$3,100.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { actualizarPrestamoTrasCobro, recalcularSaldoPrestamoDesdePagos } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { recalcularCierreCajaSiExiste } = require('../utils/recalcularCierreCaja');
const { codigoSinDocumento } = require('../utils/cedulaNic');

const CC283 = 'CC-283';
const CC206 = 'CC-206';
const PREST283_VIEJO = '04366735-f89b-4648-8750-07f9e602413a';
const PREST283_NUEVO = '708ad768-6e52-4d99-9ef1-1e9033ec87e4';
const PAGO283_RENOV = '5ee6c461-c784-4dfc-a84f-e3d633dd3d76';
const LOG283 = 'de07c9c0-6355-49ee-aef5-9b45841fbea8';
const PREST206_VIEJO = '71d2edaf-4e5c-440c-b182-3d940c2a3a27';

const RECIBO = '002037';
const DIA = '2026-09-01';
const FECHA_PAGO = '2026-09-01 17:00:00';
const FECHA_RENOV = '2026-09-01 17:30:00';
const MONTO = 20000;
const PLAZO = 12;
const TASA_MENSUAL = 0.25 / 3;
const DIAS = ['SABADO'];
const COB2 = 'COB-mq879qxc';
const SALDO206 = 3100;
const NOMBRE283 = 'YAMILETH HERNANDEZ DAVILA';
const NOMBRE206 = 'YAMILETH HERNÁNDEZ DÁVILA /2';
const CEDULA206 = '4893001790000W/2';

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
  const yaEn206 = await query(
    `SELECT id FROM Prestamos WHERE numero_recibo_fisico = ? AND deleted_at IS NULL AND cliente_id = ?`,
    [RECIBO, CC206]
  );
  if (yaEn206.length) {
    console.log(JSON.stringify({ ok: true, motivo: 'ya_corregido', prestamo: yaEn206[0] }, null, 2));
    await pool.end();
    return;
  }

  const conn = await getConnection();
  try {
    await conn.beginTransaction();

    // —— Revertir renovación en CC-283 ——
    await conn.execute(`UPDATE Pagos SET deleted_at = NOW() WHERE id = ?`, [PAGO283_RENOV]);
    await conn.execute(`UPDATE Renovaciones_Log SET deleted_at = NOW() WHERE id = ?`, [LOG283]);
    await conn.execute(`UPDATE Prestamos SET deleted_at = NOW() WHERE id = ?`, [PREST283_NUEVO]);
    await recalcularSaldoPrestamoDesdePagos(conn, PREST283_VIEJO);

    await conn.execute(
      `UPDATE Clientes SET nombre_completo = ?, cedula = ?, is_synced = 1, updated_at = NOW() WHERE id = ?`,
      [NOMBRE283, codigoSinDocumento(CC283), CC283]
    );

    // —— CC-206 como /2 ——
    await conn.execute(
      `UPDATE Clientes SET nombre_completo = ?, cedula = ?, is_synced = 1, updated_at = NOW() WHERE id = ?`,
      [NOMBRE206, CEDULA206, CC206]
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

  // —— Renovación en CC-206 ——
  const calc = calcularCuotaYDistribucion(MONTO, PLAZO, DIAS, TASA_MENSUAL);
  const nuevoId = uuidv4();
  const pagoId = uuidv4();
  const logId = uuidv4();
  const efectivo = money(MONTO - SALDO206);
  const { inicio, fin } = rangoDiaLocal(DIA);

  const viejo = await query(`SELECT * FROM Prestamos WHERE id = ? AND deleted_at IS NULL`, [PREST206_VIEJO]);
  if (!viejo.length || String(viejo[0].estado) !== 'Activo') {
    throw new Error(`CC-206 préstamo no activo: ${viejo[0]?.estado}`);
  }
  if (Math.abs(money(viejo[0].saldo_pendiente) - SALDO206) > 1) {
    throw new Error(`CC-206 saldo ${viejo[0].saldo_pendiente} != ${SALDO206}`);
  }

  const conn2 = await getConnection();
  try {
    await conn2.beginTransaction();
    await insertPago(conn2, { pagoId, prestamoId: PREST206_VIEJO, monto: SALDO206 });
    await actualizarPrestamoTrasCobro(conn2, PREST206_VIEJO, {
      esLiquidacion: true,
      prestamo: viejo[0],
      montoEfectivo: SALDO206,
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
        CC206,
        MONTO,
        PLAZO,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        1,
        JSON.stringify(DIAS),
        PREST206_VIEJO,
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
        PREST206_VIEJO,
        nuevoId,
        SALDO206,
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
    `SELECT c.id, c.nombre_completo, c.cedula, p.numero_recibo_fisico recibo,
            ROUND(p.saldo_pendiente,2) saldo, ROUND(p.monto_desembolsado,2) monto, p.estado
     FROM Clientes c
     LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL
       AND (p.estado = 'Activo' OR p.numero_recibo_fisico = '002012')
     WHERE c.id IN ('CC-206', 'CC-283')
     ORDER BY c.id, p.fecha_desembolso DESC`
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
        cc283_restaurado: ver.filter((x) => x.id === 'CC-283'),
        cc206_renovado: ver.filter((x) => x.id === 'CC-206'),
        renovacion: { saldo_anterior: SALDO206, efectivo, recibo: RECIBO, nuevoId, logId },
        cierre_alvaro: {
          pagos: tot[0],
          cierre: cierre[0],
          cuadra: Number(cierre[0]?.monto_efectivo) === Number(tot[0]?.m),
        },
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

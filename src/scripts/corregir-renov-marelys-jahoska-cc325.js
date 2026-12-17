/**
 * Corrige renovación aplicada por error a CC-313 (Marelys Ríos Rugama).
 * El crédito nuevo (C$ 3,000 · 8 sem · 20%) era para CC-325 Marelys Jahoska.
 *
 *   node src/scripts/corregir-renov-marelys-jahoska-cc325.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { recalcularSaldoPrestamoDesdePagos } = require('../utils/registrarPagoNube');
const { sincronizarRutaClienteAsignado } = require('../utils/rutas');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { recalcularCierreCajaSiExiste } = require('../utils/recalcularCierreCaja');

const CC_ERR = 'CC-313';
const CC_OK = 'CC-325';
const VIEJO_ID = 'a9cee538-c79a-4697-9bb0-a45b28cf99fe';
const NUEVO_ERR_ID = 'cf182503-7277-4609-b925-0dbfeb9035c1';
const LOG_ID = 'df815f0c-7586-48d6-83d2-b1b528f4614e';
const PAGO_RENOV_ID = '75434220-b8b5-4ba9-b05b-a6732cf6b08e';

const MONTO = 3000;
const PLAZO = 8;
const TASA_MENSUAL = 0.1; // 8 sem → tasa global 20%
const DIAS = ['LUNES'];
const RECIBO = '2198';
const FECHA = '2026-10-12';
const ADMIN = 'USER-ADMIN-1';
const COB_JAHOSKA = 'COB-mq879qxc'; // Alvaro (asignado a CC-325)
const COB_313 = 'COB-mq879bqw'; // Acner

const money = (n) => Number(Number(n || 0).toFixed(2));

(async () => {
  const jahoska = await query(
    `SELECT id, nombre_completo, cobrador_id FROM Clientes WHERE id = ? AND deleted_at IS NULL`,
    [CC_OK]
  );
  if (!jahoska.length) throw new Error('CC-325 no existe');

  const activos325 = await query(
    `SELECT id FROM Prestamos WHERE cliente_id = ? AND estado = 'Activo' AND deleted_at IS NULL`,
    [CC_OK]
  );
  if (activos325.length) {
    console.log(JSON.stringify({ ok: false, ya_tiene_activo: activos325 }, null, 2));
    await pool.end();
    return;
  }

  const calc = calcularCuotaYDistribucion(MONTO, PLAZO, DIAS, TASA_MENSUAL);
  if (Math.abs(calc.tasaInteresAplicada - 0.2) > 0.0001) {
    throw new Error(`tasa inesperada ${calc.tasaInteresAplicada} (se esperaba 0.20)`);
  }
  if (Math.abs(calc.montoTotalPagar - 3600) > 0.5) {
    throw new Error(`total inesperado ${calc.montoTotalPagar}`);
  }

  const nuevoId = uuidv4();
  const conn = await getConnection();
  try {
    await conn.beginTransaction();

    // 1) Revertir renovación errónea en CC-313
    const [pagoEx] = await conn.execute(
      `SELECT id, monto_pagado, tipo_cobro FROM Pagos WHERE id = ? AND deleted_at IS NULL`,
      [PAGO_RENOV_ID]
    );
    if (!pagoEx.length) throw new Error('Pago renovación CC-313 no encontrado');
    if (Math.abs(Number(pagoEx[0].monto_pagado) - 11730) > 0.5) {
      throw new Error(`Monto pago inesperado: ${pagoEx[0].monto_pagado}`);
    }

    await conn.execute(`UPDATE Pagos SET deleted_at = NOW(), is_synced = 1 WHERE id = ?`, [PAGO_RENOV_ID]);
    await conn.execute(`UPDATE Renovaciones_Log SET deleted_at = NOW() WHERE id = ?`, [LOG_ID]);
    await conn.execute(
      `UPDATE Prestamos SET deleted_at = NOW(), estado = 'Pagado', saldo_pendiente = 0, is_synced = 1, updated_at = NOW()
       WHERE id = ? AND cliente_id = ?`,
      [NUEVO_ERR_ID, CC_ERR]
    );

    await conn.execute(
      `UPDATE Prestamos SET estado = 'Activo', is_synced = 1, updated_at = NOW() WHERE id = ? AND cliente_id = ?`,
      [VIEJO_ID, CC_ERR]
    );
    const saldo313 = await recalcularSaldoPrestamoDesdePagos(conn, VIEJO_ID);
    if (Math.abs(saldo313 - 11730) > 1) {
      throw new Error(`Saldo restaurado CC-313 inesperado: ${saldo313} (esperado ~11730)`);
    }

    // 2) Crédito nuevo correcto en CC-325 Jahoska
    await conn.execute(
      `INSERT INTO Prestamos (
        id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
        cuota_semanal_base, monto_total_pagar, saldo_pendiente, frecuencia_semana,
        dias_de_cobro, periodicidad, renovacion_previa_id, estado, fecha_desembolso,
        numero_recibo_fisico, cobrador_registro_id, cobrador_entrega_id, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', NULL, 'Activo', ?, ?, ?, ?, 1)`,
      [
        nuevoId,
        CC_OK,
        MONTO,
        PLAZO,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        1,
        JSON.stringify(DIAS),
        FECHA,
        RECIBO,
        ADMIN,
        jahoska[0].cobrador_id || COB_JAHOSKA,
      ]
    );

    const cobId = jahoska[0].cobrador_id || COB_JAHOSKA;
    const [cobRow] = await conn.execute(
      `SELECT nombre_completo FROM Usuarios WHERE id = ? LIMIT 1`,
      [cobId]
    );
    await sincronizarRutaClienteAsignado(CC_OK, cobId, cobRow[0]?.nombre_completo, conn);

    await conn.commit();

    try {
      await recalcularCierreCajaSiExiste(null, COB_313, FECHA);
    } catch (e) {
      console.warn('recalcular cierre Acner:', e.message);
    }
    try {
      await bumpCarteraVersion(null, [COB_313, cobId].filter(Boolean));
    } catch (e) {
      console.warn('bump cartera:', e.message);
    }

    const out = {
      ok: true,
      revertido_cc313: {
        prestamo_restaurado: VIEJO_ID,
        saldo: money(saldo313),
        prestamo_erroneo_borrado: NUEVO_ERR_ID,
        pago_renovacion_anulado: PAGO_RENOV_ID,
      },
      credito_cc325_jahoska: {
        id: nuevoId,
        cliente: jahoska[0].nombre_completo,
        desembolso: MONTO,
        total: calc.montoTotalPagar,
        cuota: calc.cuotaSemanalBase,
        tasa: calc.tasaInteresAplicada,
        plazo: PLAZO,
        dias: DIAS,
        recibo: RECIBO,
        cobrador_id: cobId,
      },
    };
    console.log(JSON.stringify(out, null, 2));
  } catch (e) {
    try {
      await conn.rollback();
    } catch (_) {}
    throw e;
  } finally {
    conn.release();
    await pool.end();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

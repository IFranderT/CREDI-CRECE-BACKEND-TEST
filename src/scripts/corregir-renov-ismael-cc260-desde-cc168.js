/**
 * Corrige renovación aplicada por error a CC-168 (Bismarck).
 * Era para CC-260 Ismael Gradis: C$ 11,000 · 12+1 sem · 30% · recibo 2199.
 *
 *   node src/scripts/corregir-renov-ismael-cc260-desde-cc168.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { recalcularSaldoPrestamoDesdePagos } = require('../utils/registrarPagoNube');
const { ejecutarRenovacionAtomica } = require('../utils/renovacionNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { recalcularCierreCajaSiExiste } = require('../utils/recalcularCierreCaja');
const { sincronizarRutaClienteAsignado } = require('../utils/rutas');

const CC_ERR = 'CC-168';
const CC_OK = 'CC-260';
const VIEJO_168 = '8b8fa2d7-eb1d-4bc1-aa20-cf85e5f73a93';
const NUEVO_ERR_168 = '422120d6-198b-4fd5-b74f-fb1c95d5ca7d';
const LOG_ERR = 'd95f453a-e716-41a9-9adf-fb3d02d9a1cf';
const PAGO_ERR = '9a8f1bd8-63e5-4043-bcac-d7b2215df75c';
const VIEJO_260 = 'e05f4c3b-606e-4c6a-812c-533a75e5071e';

const MONTO = 11000;
const PLAZO_BASE = 12;
const PRORROGA = 1;
const TASA_MENSUAL = 0.1; // 12 sem → 30% global
const DIAS = ['VIERNES']; // día de cobro actual de Ismael
const RECIBO = '2199';
const FECHA = '2026-10-12';
const ADMIN = 'USER-ADMIN-1';
const ALVARO = 'COB-mq879qxc';

const money = (n) => Number(Number(n || 0).toFixed(2));

(async () => {
  const ismael = await query(
    `SELECT id, nombre_completo, cobrador_id FROM Clientes WHERE id = ? AND deleted_at IS NULL`,
    [CC_OK]
  );
  if (!ismael.length) throw new Error('CC-260 no existe');

  const viejo260 = await query(
    `SELECT * FROM Prestamos WHERE id = ? AND cliente_id = ? AND deleted_at IS NULL`,
    [VIEJO_260, CC_OK]
  );
  if (!viejo260.length || String(viejo260[0].estado) !== 'Activo') {
    throw new Error('Préstamo activo de CC-260 no encontrado');
  }
  const saldoIsmael = money(viejo260[0].saldo_pendiente);
  if (saldoIsmael <= 0.01) throw new Error('CC-260 sin saldo para renovar');

  const calc = calcularCuotaYDistribucion(MONTO, PLAZO_BASE, DIAS, TASA_MENSUAL);
  if (Math.abs(calc.tasaInteresAplicada - 0.3) > 0.0001) {
    throw new Error(`tasa inesperada ${calc.tasaInteresAplicada}`);
  }
  if (Math.abs(calc.montoTotalPagar - 14300) > 0.5) {
    throw new Error(`total inesperado ${calc.montoTotalPagar}`);
  }

  const nuevoId = uuidv4();
  const efectivo = money(MONTO - saldoIsmael);
  const cobId = ismael[0].cobrador_id || ALVARO;

  const conn = await getConnection();
  try {
    await conn.beginTransaction();

    // 1) Revertir CC-168
    const [pagoEx] = await conn.execute(
      `SELECT id, monto_pagado FROM Pagos WHERE id = ? AND deleted_at IS NULL`,
      [PAGO_ERR]
    );
    if (!pagoEx.length) throw new Error('Pago renovación CC-168 no encontrado');
    if (Math.abs(Number(pagoEx[0].monto_pagado) - 28250) > 0.5) {
      throw new Error(`Monto pago CC-168 inesperado: ${pagoEx[0].monto_pagado}`);
    }

    await conn.execute(`UPDATE Pagos SET deleted_at = NOW(), is_synced = 1 WHERE id = ?`, [PAGO_ERR]);
    await conn.execute(`UPDATE Renovaciones_Log SET deleted_at = NOW() WHERE id = ?`, [LOG_ERR]);
    await conn.execute(
      `UPDATE Prestamos SET deleted_at = NOW(), estado = 'Pagado', saldo_pendiente = 0, is_synced = 1, updated_at = NOW()
       WHERE id = ? AND cliente_id = ?`,
      [NUEVO_ERR_168, CC_ERR]
    );
    await conn.execute(
      `UPDATE Prestamos SET estado = 'Activo', is_synced = 1, updated_at = NOW() WHERE id = ? AND cliente_id = ?`,
      [VIEJO_168, CC_ERR]
    );
    const saldo168 = await recalcularSaldoPrestamoDesdePagos(conn, VIEJO_168);
    if (Math.abs(saldo168 - 28250) > 1) {
      throw new Error(`Saldo restaurado CC-168 inesperado: ${saldo168}`);
    }

    // 2) Renovación correcta en CC-260
    const out = await ejecutarRenovacionAtomica(conn, {
      prestamo_anterior_id: VIEJO_260,
      operador: { id: ADMIN, nombre: 'Administrador Principal' },
      nuevo_prestamo: {
        id: nuevoId,
        cliente_id: CC_OK,
        monto_desembolsado: MONTO,
        plazo_semanas: PLAZO_BASE + PRORROGA,
        plazo_base_semanas: PLAZO_BASE,
        semanas_prorroga: PRORROGA,
        tasa_interes_aplicada: calc.tasaInteresAplicada,
        cuota_semanal_base: calc.cuotaSemanalBase,
        monto_total_pagar: calc.montoTotalPagar,
        saldo_pendiente: calc.montoTotalPagar,
        dias_de_cobro: DIAS,
        periodicidad: 'SEMANAL',
        fecha_desembolso: FECHA,
        numero_recibo_fisico: RECIBO,
        cobrador_registro_id: ADMIN,
        cobrador_entrega_id: cobId,
      },
      log: {
        id: uuidv4(),
        saldo_pendiente_anterior: saldoIsmael,
        nuevo_desembolso: MONTO,
        base_nominal: MONTO,
        tasa_aplicada: calc.tasaInteresAplicada,
        monto_total_a_pagar: calc.montoTotalPagar,
        cuota_semanal: calc.cuotaSemanalBase,
        cobrador_entrega_id: cobId,
        plazo_semanas: PLAZO_BASE + PRORROGA,
        efectivo_entregar: efectivo,
        semanas_prorroga: PRORROGA,
      },
    });

    const [cobRow] = await conn.execute(
      `SELECT nombre_completo FROM Usuarios WHERE id = ? LIMIT 1`,
      [cobId]
    );
    await sincronizarRutaClienteAsignado(CC_OK, cobId, cobRow[0]?.nombre_completo, conn);

    await conn.commit();

    try {
      await recalcularCierreCajaSiExiste(null, ALVARO, FECHA);
    } catch (e) {
      console.warn('cierre Alvaro (sin conn):', e.message);
      const c2 = await getConnection();
      try {
        await recalcularCierreCajaSiExiste(c2, ALVARO, FECHA);
      } finally {
        c2.release();
      }
    }
    await bumpCarteraVersion(null, [ALVARO]);

    const p168 = await query(
      `SELECT id, estado, ROUND(saldo_pendiente,2) saldo, deleted_at
       FROM Prestamos WHERE cliente_id = ? ORDER BY fecha_desembolso DESC LIMIT 3`,
      [CC_ERR]
    );
    const p260 = await query(
      `SELECT id, estado, ROUND(monto_desembolsado,2) desembolso, ROUND(monto_total_pagar,2) total,
              ROUND(saldo_pendiente,2) saldo, plazo_semanas, ROUND(tasa_interes_aplicada,4) tasa,
              numero_recibo_fisico, renovacion_previa_id, deleted_at
       FROM Prestamos WHERE cliente_id = ? ORDER BY fecha_desembolso DESC LIMIT 3`,
      [CC_OK]
    );

    console.log(
      JSON.stringify(
        {
          ok: true,
          revertido_cc168: { saldo_restaurado: money(saldo168), prestamos: p168 },
          renovacion_cc260: {
            id: out.id || nuevoId,
            cliente: ismael[0].nombre_completo,
            saldo_anterior_cobrado: saldoIsmael,
            desembolso: MONTO,
            total: calc.montoTotalPagar,
            cuota: calc.cuotaSemanalBase,
            tasa: calc.tasaInteresAplicada,
            plazo: `${PLAZO_BASE}+${PRORROGA}`,
            efectivo_entregar: efectivo,
            recibo: RECIBO,
            dias: DIAS,
            cobrador_id: cobId,
            prestamos: p260,
          },
        },
        null,
        2
      )
    );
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

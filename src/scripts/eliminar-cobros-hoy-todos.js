/**
 * Anula cobros y gestiones "no pago" del día en TiDB (revierte saldos en cobros).
 * Reabre cierres de caja del mismo día.
 *
 *   node src/scripts/eliminar-cobros-hoy-todos.js              # vista previa
 *   node src/scripts/eliminar-cobros-hoy-todos.js --apply
 *   node src/scripts/eliminar-cobros-hoy-todos.js 2026-07-04 --apply
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, getConnection, pool } = require('../config/db');
const { hoyISO, rangoDiaNicaragua } = require('../utils/zonaHoraria');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { revertirMontoDeCuotas, recalcularSaldoPrestamoDesdeCuotas } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const APPLY = process.argv.includes('--apply');
const REABRIR_CIERRES = !process.argv.includes('--sin-cierres');
const fechaArg = process.argv.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a));
const fecha = fechaArg || hoyISO();

async function listarPagosHoy() {
  const { inicio, fin } = rangoDiaLocal(fecha);
  return query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago,
            pg.cobrador_id, pg.registrado_por_admin,
            c.nombre_completo AS cliente,
            u.nombre_completo AS cobrador_nombre
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago DESC, pg.id DESC`,
    [inicio, fin]
  );
}

async function listarGestionesHoy() {
  const { inicio, fin } = rangoDiaLocal(fecha);
  return query(
    `SELECT g.id, g.prestamo_id, g.motivo, g.fecha_gestion, g.cobrador_id,
            c.nombre_completo AS cliente,
            u.nombre_completo AS cobrador_nombre
     FROM Gestiones_No_Pago g
     JOIN Prestamos p ON p.id = g.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = g.cobrador_id
     WHERE g.deleted_at IS NULL AND g.fecha_gestion >= ? AND g.fecha_gestion < ?
     ORDER BY g.fecha_gestion DESC, g.id DESC`,
    [inicio, fin]
  );
}

async function anularTodos(pagos, gestiones) {
  const conn = await getConnection();
  let anuladosPagos = 0;
  let totalPagos = 0;
  let anuladasGestiones = 0;
  try {
    await conn.beginTransaction();

    for (const pago of pagos) {
      const monto = Number(pago.monto_pagado);
      if (!Number.isFinite(monto) || monto <= 0) continue;

      await revertirMontoDeCuotas(conn, pago.prestamo_id, monto);
      await recalcularSaldoPrestamoDesdeCuotas(conn, pago.prestamo_id);
      await conn.execute(
        `UPDATE Pagos SET deleted_at = NOW(), updated_at = NOW(), is_synced = 1, editado_por_admin_at = NOW()
         WHERE id = ? AND deleted_at IS NULL`,
        [pago.id]
      );
      await conn.execute(
        `UPDATE Solicitudes_Correccion_Cobro SET estado = 'RESUELTA', updated_at = NOW()
         WHERE pago_id = ? AND estado = 'PENDIENTE' AND deleted_at IS NULL`,
        [pago.id]
      );
      anuladosPagos += 1;
      totalPagos += monto;
    }

    for (const g of gestiones) {
      await conn.execute(
        `UPDATE Gestiones_No_Pago SET deleted_at = NOW(), updated_at = NOW(), is_synced = 1
         WHERE id = ? AND deleted_at IS NULL`,
        [g.id]
      );
      anuladasGestiones += 1;
    }

    let cierresReabiertos = 0;
    if (REABRIR_CIERRES) {
      const [r] = await conn.execute(
        `UPDATE Cierre_Caja SET deleted_at = NOW(), updated_at = NOW()
         WHERE deleted_at IS NULL AND DATE(fecha_cierre) = DATE(?)`,
        [fecha]
      );
      cierresReabiertos = r.affectedRows || 0;
    }

    if (anuladosPagos > 0 || anuladasGestiones > 0 || cierresReabiertos > 0) {
      await bumpCarteraVersion(conn);
    }

    await conn.commit();
    return { anuladosPagos, totalPagos, anuladasGestiones, cierresReabiertos };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

async function main() {
  const { inicio, fin } = rangoDiaNicaragua(fecha);
  console.log(`\n=== LIMPIEZA DÍA ${fecha} (cobros + no pago) ===`);
  console.log(`Rango: ${inicio} → ${fin}`);
  console.log(`Modo: ${APPLY ? 'APLICAR' : 'VISTA PREVIA (--apply)'}\n`);

  const pagos = await listarPagosHoy();
  const gestiones = await listarGestionesHoy();

  if (!pagos.length && !gestiones.length) {
    console.log('No hay cobros ni gestiones "no pago" activas hoy en TiDB.');
    return;
  }

  if (pagos.length) {
    console.log('--- Cobros ---');
    let suma = 0;
    for (const p of pagos) {
      suma += Number(p.monto_pagado || 0);
      console.log(
        `  • ${p.cliente} | C$ ${Number(p.monto_pagado).toFixed(2)} | ${p.cobrador_nombre || p.cobrador_id}`
      );
    }
    console.log(`  Total: ${pagos.length} | C$ ${suma.toFixed(2)}\n`);
  } else {
    console.log('--- Cobros --- ninguno\n');
  }

  if (gestiones.length) {
    console.log('--- No pago ---');
    for (const g of gestiones) {
      console.log(
        `  • ${g.cliente} | ${g.motivo || 'Sin motivo'} | ${g.cobrador_nombre || g.cobrador_id}`
      );
    }
    console.log(`  Total: ${gestiones.length}\n`);
  } else {
    console.log('--- No pago --- ninguno\n');
  }

  if (!APPLY) {
    console.log('Ejecutar: node src/scripts/eliminar-cobros-hoy-todos.js --apply');
    return;
  }

  const res = await anularTodos(pagos, gestiones);
  console.log(`✓ Cobros anulados: ${res.anuladosPagos} | C$ ${res.totalPagos.toFixed(2)}`);
  console.log(`✓ No pago anulados: ${res.anuladasGestiones}`);
  if (REABRIR_CIERRES) console.log(`✓ Cierres reabiertos: ${res.cierresReabiertos}`);
  console.log('✓ Cartera actualizada.');

  const restPagos = await listarPagosHoy();
  const restGest = await listarGestionesHoy();
  console.log(`\nVerificación: ${restPagos.length} cobro(s), ${restGest.length} no pago restantes hoy.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => pool.end());

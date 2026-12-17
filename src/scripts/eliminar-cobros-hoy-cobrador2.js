/**
 * Anula cobros y gestiones "no pago" del día SOLO del Cobrador 2 (revierte saldos).
 * No toca pagos de Vielka ni otros cobradores.
 *
 *   node src/scripts/eliminar-cobros-hoy-cobrador2.js              # vista previa
 *   node src/scripts/eliminar-cobros-hoy-cobrador2.js --apply
 *   node src/scripts/eliminar-cobros-hoy-cobrador2.js 2026-07-06 --apply
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, getConnection, pool } = require('../config/db');
const { hoyISO, rangoDiaNicaragua } = require('../utils/zonaHoraria');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { revertirMontoDeCuotas, recalcularSaldoPrestamoDesdeCuotas } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const COB_ID = 'COB-mq879qxc';
const VIELKA_ID = 'COB-mq879bqw';
const APPLY = process.argv.includes('--apply');
const REABRIR_CIERRES = !process.argv.includes('--sin-cierres');
const fechaArg = process.argv.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a));
const fecha = fechaArg || hoyISO();

/** Pagos atribuidos al Cobrador 2 (no los de Vielka u otros). */
const filtroCobrador2 = `(pg.cobrador_id = ? OR (pg.operador_id = ? AND (pg.cobrador_id IS NULL OR pg.cobrador_id = ?)))`;

async function listarPagosHoy() {
  const { inicio, fin } = rangoDiaLocal(fecha);
  return query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago,
            pg.cobrador_id, pg.operador_id, pg.registrado_por_admin,
            c.nombre_completo AS cliente,
            u.nombre_completo AS cobrador_nombre
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND ${filtroCobrador2}
       AND pg.cobrador_id <> ?
     ORDER BY pg.fecha_pago DESC, pg.id DESC`,
    [inicio, fin, COB_ID, COB_ID, COB_ID, VIELKA_ID]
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
     WHERE g.deleted_at IS NULL
       AND g.fecha_gestion >= ? AND g.fecha_gestion < ?
       AND g.cobrador_id = ?
     ORDER BY g.fecha_gestion DESC, g.id DESC`,
    [inicio, fin, COB_ID]
  );
}

async function listarPagosVielkaHoy() {
  const { inicio, fin } = rangoDiaLocal(fecha);
  const rows = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado), 0) AS t
     FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?
       AND (cobrador_id = ? OR operador_id = ?)`,
    [inicio, fin, VIELKA_ID, VIELKA_ID]
  );
  return rows[0];
}

async function anularCobrador2(pagos, gestiones) {
  const conn = await getConnection();
  let anuladosPagos = 0;
  let totalPagos = 0;
  let anuladasGestiones = 0;
  const prestamosAfectados = new Set();
  try {
    await conn.beginTransaction();

    for (const pago of pagos) {
      const monto = Number(pago.monto_pagado);
      if (!Number.isFinite(monto) || monto <= 0) continue;

      await revertirMontoDeCuotas(conn, pago.prestamo_id, monto);
      await recalcularSaldoPrestamoDesdeCuotas(conn, pago.prestamo_id);
      prestamosAfectados.add(pago.prestamo_id);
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
         WHERE deleted_at IS NULL AND cobrador_id = ? AND DATE(fecha_cierre) = DATE(?)`,
        [COB_ID, fecha]
      );
      cierresReabiertos = r.affectedRows || 0;
    }

    if (anuladosPagos > 0 || anuladasGestiones > 0 || cierresReabiertos > 0) {
      await bumpCarteraVersion(conn);
    }

    await conn.commit();
    return { anuladosPagos, totalPagos, anuladasGestiones, cierresReabiertos, prestamosAfectados: prestamosAfectados.size };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

async function main() {
  const { inicio, fin } = rangoDiaNicaragua(fecha);
  const [cob] = await query('SELECT id, nombre_completo FROM Usuarios WHERE id = ?', [COB_ID]);
  const vielka = await listarPagosVielkaHoy();

  console.log(`\n=== LIMPIEZA DÍA ${fecha} — SOLO ${cob?.nombre_completo || COB_ID} ===`);
  console.log(`Rango: ${inicio} → ${fin}`);
  console.log(`Modo: ${APPLY ? 'APLICAR' : 'VISTA PREVIA (--apply)'}`);
  console.log(`Vielka (no se toca): ${vielka.n} pago(s), C$ ${Number(vielka.t).toFixed(2)}\n`);

  const pagos = await listarPagosHoy();
  const gestiones = await listarGestionesHoy();

  if (!pagos.length && !gestiones.length) {
    console.log('No hay cobros ni gestiones del Cobrador 2 hoy en TiDB.');
    return;
  }

  if (pagos.length) {
    console.log('--- Cobros Cobrador 2 (se anularán) ---');
    let suma = 0;
    for (const p of pagos) {
      suma += Number(p.monto_pagado || 0);
      console.log(
        `  • ${p.cliente} | C$ ${Number(p.monto_pagado).toFixed(2)} | cob=${p.cobrador_id} op=${p.operador_id || '-'}`
      );
    }
    console.log(`  Total: ${pagos.length} | C$ ${suma.toFixed(2)}\n`);
  } else {
    console.log('--- Cobros Cobrador 2 --- ninguno\n');
  }

  if (gestiones.length) {
    console.log('--- No pago Cobrador 2 (se anularán) ---');
    for (const g of gestiones) {
      console.log(`  • ${g.cliente} | ${g.motivo || 'Sin motivo'}`);
    }
    console.log(`  Total: ${gestiones.length}\n`);
  } else {
    console.log('--- No pago Cobrador 2 --- ninguno\n');
  }

  if (!APPLY) {
    console.log('Ejecutar: node src/scripts/eliminar-cobros-hoy-cobrador2.js --apply');
    return;
  }

  const res = await anularCobrador2(pagos, gestiones);
  console.log(`✓ Cobros anulados: ${res.anuladosPagos} | C$ ${res.totalPagos.toFixed(2)}`);
  console.log(`✓ Préstamos con saldo revertido: ${res.prestamosAfectados}`);
  console.log(`✓ No pago anulados: ${res.anuladasGestiones}`);
  if (REABRIR_CIERRES) console.log(`✓ Cierres Cobrador 2 reabiertos: ${res.cierresReabiertos}`);
  console.log('✓ Cartera actualizada (bump versión).');

  const restPagos = await listarPagosHoy();
  const restGest = await listarGestionesHoy();
  const vielkaPost = await listarPagosVielkaHoy();
  console.log(`\nVerificación Cobrador 2: ${restPagos.length} cobro(s), ${restGest.length} no pago restantes.`);
  console.log(`Vielka intacta: ${vielkaPost.n} pago(s), C$ ${Number(vielkaPost.t).toFixed(2)}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => pool.end());

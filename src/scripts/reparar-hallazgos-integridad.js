/**
 * DEPRECATED (modelo flexible saldo + pagos):
 * Este script redistribuía Cuotas_Calendario. La integridad ahora solo valida
 * saldo vs Pagos. Conservar solo como archivo histórico; no ejecutar en prod.
 *
 * Repara hallazgos de Integridad de saldos:
 * 1) Ajusta Pagos para que sum(pagos) = monto_total - saldo_pendiente (saldo de negocio se conserva)
 * 2) Redistribuye cuotas desde pagos
 * 3) Restaura saldo/estado originales (no recalcular desde cuotas)
 * 4) Préstamos Pagado: completa pagos históricos hasta cubrir el total
 *
 * Uso: node src/scripts/reparar-hallazgos-integridad.js
 *      DRY_RUN=1 node src/scripts/reparar-hallazgos-integridad.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { aplicarMontoACuotas } = require('../utils/registrarPagoNube');
const { sincronizarCuotasTrasCierrePagado } = require('../utils/cuotasCalendario');
const { runAuditoriaIntegridad } = require('../utils/auditoriaIntegridad');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const DRY = String(process.env.DRY_RUN || '') === '1';
const TOL = 1.5;
const ROOT = path.join(__dirname, '../../..');
const OUT = path.join(ROOT, 'Reparacion_integridad_hallazgos.xlsx');

function n(v) {
  return Number(Number(v || 0).toFixed(2));
}

async function redistribuirCuotasSinTocarSaldo(conn, prestamoId, estado) {
  await conn.execute(
    `UPDATE Cuotas_Calendario SET monto_pagado = 0, estado = 'Programada', updated_at = NOW(), is_synced = 1
     WHERE prestamo_id = ? AND deleted_at IS NULL`,
    [prestamoId]
  );
  const [pagos] = await conn.execute(
    `SELECT monto_pagado, DATE_FORMAT(fecha_pago, '%Y-%m-%d') AS fecha
     FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL
     ORDER BY fecha_pago ASC, id ASC`,
    [prestamoId]
  );
  for (const pg of pagos) {
    await aplicarMontoACuotas(conn, prestamoId, Number(pg.monto_pagado), pg.fecha);
  }
  if (estado === 'Pagado') {
    await sincronizarCuotasTrasCierrePagado(conn, prestamoId);
  }
}

/**
 * Ajusta la suma de pagos al objetivo, preferiendo tocar el pago histórico
 * más antiguo (admin / fecha desembolso) y preservando cobros recientes.
 */
async function alinearPagosAObjetivo(conn, prestamo, objetivo) {
  const prestamoId = prestamo.id;
  const [pagos] = await conn.execute(
    `SELECT id, monto_pagado, DATE_FORMAT(fecha_pago,'%Y-%m-%d') AS fecha, registrado_por_admin
     FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL
     ORDER BY fecha_pago ASC, id ASC`,
    [prestamoId]
  );
  let suma = n(pagos.reduce((s, p) => s + Number(p.monto_pagado), 0));
  const diff = n(objetivo - suma);
  if (Math.abs(diff) <= TOL) return { ok: true, ajuste: 0, suma_antes: suma, suma_despues: suma };

  const cobradorId = prestamo.cobrador_id || null;
  const fechaHist =
    prestamo.fecha_desembolso instanceof Date
      ? prestamo.fecha_desembolso.toISOString().slice(0, 10)
      : String(prestamo.fecha_desembolso || '').slice(0, 10);

  if (diff > 0) {
    // Falta pagado histórico: subir el más antiguo o crear uno
    if (pagos.length) {
      const hist = pagos[0];
      await conn.execute(
        `UPDATE Pagos SET monto_pagado = ?, is_synced = 1 WHERE id = ?`,
        [n(Number(hist.monto_pagado) + diff), hist.id]
      );
    } else {
      await conn.execute(
        `INSERT INTO Pagos
           (id, prestamo_id, cobrador_id, monto_pagado, fecha_pago, latitud, longitud,
            is_synced, registrado_por_admin, operador_id)
         VALUES (?, ?, ?, ?, ?, 0, 0, 1, 1, ?)`,
        [uuidv4(), prestamoId, cobradorId, diff, fechaHist || '2026-07-16', cobradorId]
      );
    }
    return { ok: true, ajuste: diff, suma_antes: suma, suma_despues: n(suma + diff) };
  }

  // Sobra pagado: bajar históricos (no borrar cobros del 27 si hay otros)
  let restante = n(-diff); // cantidad a quitar
  // Preferir pagos admin antiguos, o el más antiguo que no sea el único del 27
  const orden = [...pagos].sort((a, b) => {
    const aHist = Number(a.registrado_por_admin) === 1 ? 0 : 1;
    const bHist = Number(b.registrado_por_admin) === 1 ? 0 : 1;
    if (aHist !== bHist) return aHist - bHist;
    return String(a.fecha).localeCompare(String(b.fecha));
  });

  for (const pg of orden) {
    if (restante <= TOL) break;
    const monto = n(pg.monto_pagado);
    if (monto <= 0) continue;
    const quitar = Math.min(monto, restante);
    const nuevo = n(monto - quitar);
    if (nuevo <= 0.01) {
      await conn.execute(
        `UPDATE Pagos SET deleted_at = NOW(), is_synced = 1 WHERE id = ?`,
        [pg.id]
      );
    } else {
      await conn.execute(
        `UPDATE Pagos SET monto_pagado = ?, is_synced = 1 WHERE id = ?`,
        [nuevo, pg.id]
      );
    }
    restante = n(restante - quitar);
  }

  if (restante > TOL) {
    return { ok: false, error: `no_pude_reducir_pagos_restante_${restante}`, suma_antes: suma };
  }
  return { ok: true, ajuste: diff, suma_antes: suma, suma_despues: objetivo };
}

(async () => {
  const prestamos = await query(
    `SELECT p.id, p.cliente_id, c.nombre_completo, c.cedula, c.cobrador_id,
            p.estado, p.saldo_pendiente, p.monto_total_pagar, p.fecha_desembolso,
            (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos pg
             WHERE pg.prestamo_id=p.id AND pg.deleted_at IS NULL) AS sum_pagos,
            (SELECT COALESCE(SUM(monto_pagado),0) FROM Cuotas_Calendario cc
             WHERE cc.prestamo_id=p.id AND cc.deleted_at IS NULL) AS sum_cuotas,
            (SELECT COUNT(*) FROM Cuotas_Calendario cc
             WHERE cc.prestamo_id=p.id AND cc.deleted_at IS NULL) AS n_cuotas
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
     WHERE p.deleted_at IS NULL AND p.estado IN ('Activo','Pagado')`
  );

  const aReparar = [];
  for (const p of prestamos) {
    const total = n(p.monto_total_pagar);
    const saldo = n(p.saldo_pendiente);
    const sumPagos = n(p.sum_pagos);
    const sumCuotas = n(p.sum_cuotas);
    const esperadoPagos = Math.max(0, n(total - sumPagos));
    const esperadoCuotas = Math.max(0, n(total - sumCuotas));

    let needs = false;
    const motivos = [];
    if (p.estado === 'Activo') {
      if (Math.abs(saldo - esperadoPagos) > TOL) {
        needs = true;
        motivos.push('saldo_vs_pagos');
      }
      if (Math.abs(saldo - esperadoCuotas) > TOL) {
        needs = true;
        motivos.push('saldo_vs_cuotas');
      }
      if (saldo <= 0.01 && total > 0) {
        needs = true;
        motivos.push('activo_saldo_0');
      }
    }
    if (p.estado === 'Pagado') {
      if (saldo > TOL) {
        needs = true;
        motivos.push('pagado_con_saldo');
      }
      if (Math.abs(total - sumPagos) > TOL) {
        needs = true;
        motivos.push('pagado_pagos_incompletos');
      }
    }
    if (Math.abs(sumPagos - sumCuotas) > TOL) {
      needs = true;
      motivos.push('pagos_vs_cuotas');
    }
    if (!needs) continue;
    aReparar.push({ ...p, total, saldo, sumPagos, sumCuotas, motivos: [...new Set(motivos)] });
  }

  console.log(JSON.stringify({ candidatos: aReparar.length, dry: DRY }, null, 2));

  const resultados = [];
  if (!DRY) {
    const conn = await getConnection();
    try {
      for (const p of aReparar) {
        try {
          await conn.beginTransaction();
          const saldoOriginal = n(p.saldo_pendiente);
          let estadoOriginal = p.estado;
          const total = n(p.monto_total_pagar);

          // Objetivo de suma de pagos
          let objetivo;
          if (estadoOriginal === 'Pagado' || saldoOriginal <= 0.01) {
            objetivo = total;
            estadoOriginal = 'Pagado';
          } else {
            objetivo = Math.max(0, n(total - saldoOriginal));
          }

          const alin = await alinearPagosAObjetivo(conn, p, objetivo);
          if (!alin.ok) {
            await conn.rollback();
            resultados.push({
              codigo: p.cliente_id,
              nombre: p.nombre_completo,
              ok: false,
              error: alin.error,
              motivos: p.motivos.join('|'),
            });
            continue;
          }

          if (Number(p.n_cuotas) > 0) {
            await redistribuirCuotasSinTocarSaldo(conn, p.id, estadoOriginal);
          }

          // Restaurar saldo/estado de negocio
          const saldoFinal = estadoOriginal === 'Pagado' ? 0 : saldoOriginal;
          await conn.execute(
            `UPDATE Prestamos SET saldo_pendiente = ?, estado = ?, updated_at = NOW(), is_synced = 1
             WHERE id = ?`,
            [saldoFinal, estadoOriginal, p.id]
          );

          await conn.commit();
          resultados.push({
            codigo: p.cliente_id,
            nombre: p.nombre_completo,
            ok: true,
            estado: estadoOriginal,
            saldo: saldoFinal,
            objetivo_pagos: objetivo,
            ajuste_pagos: alin.ajuste,
            motivos: p.motivos.join('|'),
          });
        } catch (e) {
          await conn.rollback();
          resultados.push({
            codigo: p.cliente_id,
            nombre: p.nombre_completo,
            ok: false,
            error: e.message,
            motivos: p.motivos.join('|'),
          });
        }
      }
    } finally {
      conn.release();
    }
  } else {
    for (const p of aReparar) {
      resultados.push({
        codigo: p.cliente_id,
        nombre: p.nombre_completo,
        ok: true,
        dry_run: true,
        saldo: n(p.saldo_pendiente),
        sum_pagos: p.sumPagos,
        sum_cuotas: p.sumCuotas,
        motivos: p.motivos.join('|'),
      });
    }
  }

  const version = DRY ? null : await bumpCarteraVersion();
  const audit = await runAuditoriaIntegridad();

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resultados), 'Reparados');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { metrica: 'candidatos', valor: aReparar.length },
      { metrica: 'ok', valor: resultados.filter((r) => r.ok).length },
      { metrica: 'error', valor: resultados.filter((r) => !r.ok).length },
      { metrica: 'problemas_antes_aprox', valor: 106 },
      { metrica: 'problemas_despues', valor: audit.problemas_total },
      { metrica: 'calificacion', valor: audit.calificacion },
      { metrica: 'saldos_criticos', valor: audit.saldos_activos.criticos.length },
      { metrica: 'pagos_vs_cuotas', valor: audit.pagos_vs_cuotas.length },
      { metrica: 'estados', valor: audit.estados_inconsistentes.length },
      { metrica: 'version', valor: version || 'DRY' },
    ]),
    'Resumen'
  );
  XLSX.writeFile(wb, OUT);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(OUT)));
  } catch (_) {}

  console.log(
    JSON.stringify(
      {
        reparados_ok: resultados.filter((r) => r.ok).length,
        reparados_error: resultados.filter((r) => !r.ok).length,
        errores: resultados.filter((r) => !r.ok).slice(0, 10),
        auditoria_despues: {
          problemas_total: audit.problemas_total,
          calificacion: audit.calificacion,
          saldos_criticos: audit.saldos_activos.criticos.length,
          pagos_vs_cuotas: audit.pagos_vs_cuotas.length,
          estados: audit.estados_inconsistentes.length,
        },
        version,
        out: OUT,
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

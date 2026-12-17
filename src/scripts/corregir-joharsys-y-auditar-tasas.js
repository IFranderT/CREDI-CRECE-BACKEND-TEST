/**
 * 1) Corrige CC-235 Joharsys: 15,000 · 13 sem = 12 @10%/mes (30%) + 1 prórroga → total 19,500
 * 2) Audita todos los Activos cuyo total/tasa no calzan con 4 sem = 1 mes @10% + resto prórroga
 *
 * Dry-run:  node src/scripts/corregir-joharsys-y-auditar-tasas.js
 * Apply:    CONFIRM_CORREGIR_JOHARSYS_TASA=yes node src/scripts/corregir-joharsys-y-auditar-tasas.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');

const OUT = path.join(__dirname, '../../../Auditoria_tasas_plazo_activos.xlsx');
const APPLY = process.env.CONFIRM_CORREGIR_JOHARSYS_TASA === 'yes';
const TASA_MENSUAL = 0.1;
const TOL = 1.01;
const JOHARSYS_PID = '040402b8-379b-4741-84b2-a55d83f0faf0';

const money = (n) => Number(Number(n || 0).toFixed(2));

function splitPlazo(plazoTotal) {
  const n = Math.max(1, Math.floor(Number(plazoTotal) || 1));
  if (n < 4) {
    return {
      plazo_total: n,
      plazo_base: n,
      prorroga: 0,
      meses: n / 4,
      tasa: Number((TASA_MENSUAL * (n / 4)).toFixed(4)),
    };
  }
  const meses = Math.floor(n / 4);
  const plazo_base = meses * 4;
  return {
    plazo_total: n,
    plazo_base,
    prorroga: n - plazo_base,
    meses,
    tasa: Number((TASA_MENSUAL * meses).toFixed(4)),
  };
}

function esperadoPorModelo(monto, plazoTotal) {
  const sp = splitPlazo(plazoTotal);
  // interés solo sobre semanas base (múltiplos de 4 o el propio plazo si < 4)
  const base = sp.plazo_base;
  const calc = calcularCuotaYDistribucion(monto, base, ['LUNES'], TASA_MENSUAL);
  return {
    ...sp,
    total: money(calc.montoTotalPagar),
    cuota: money(calc.cuotaSemanalBase),
    tasa_calc: calc.tasaInteresAplicada,
  };
}

async function auditarActivos() {
  const rows = await query(`
    SELECT c.id AS codigo, c.nombre_completo,
           p.id AS prestamo_id, p.estado,
           ROUND(p.monto_desembolsado,2) AS mon,
           ROUND(p.monto_total_pagar,2) AS tot,
           ROUND(p.saldo_pendiente,2) AS sal,
           p.plazo_semanas,
           ROUND(p.tasa_interes_aplicada,4) AS tasa,
           ROUND(p.cuota_semanal_base,2) AS cuota,
           p.fecha_desembolso, p.numero_recibo_fisico,
           p.renovacion_previa_id,
           (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
            WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL) AS prorroga_hist
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
    ORDER BY c.id
  `);

  const detalle = [];
  for (const r of rows) {
    const mon = money(r.mon);
    const tot = money(r.tot);
    const plazo = Number(r.plazo_semanas) || 0;
    const prorroga_hist = Number(r.prorroga_hist) || 0;

    // Caso A: plazo_semanas = total (base+prórroga) como en Joharsys mal (13)
    const espA = esperadoPorModelo(mon, plazo);
    // Caso B: plazo_semanas ya es base y prórroga está en historial (plazo product + hist)
    const plazoTotalB = plazo + (prorroga_hist > 0 && plazo % 4 === 0 ? 0 : 0);
    // Si hay prórroga en hist y plazo parece base (múltiplo de 4), total esperado sobre plazo actual
    const espB = esperadoPorModelo(mon, plazo); // interest from stored plazo as product weeks
    // Caso C: plazo stored includes prorroga (plazo - hist = base)
    const baseSiHist = prorroga_hist > 0 && plazo > prorroga_hist ? plazo - prorroga_hist : null;
    const espC =
      baseSiHist != null
        ? (() => {
            const calc = calcularCuotaYDistribucion(mon, baseSiHist, ['LUNES'], TASA_MENSUAL);
            return {
              plazo_total: plazo,
              plazo_base: baseSiHist,
              prorroga: prorroga_hist,
              meses: Math.floor(baseSiHist / 4) || baseSiHist / 4,
              total: money(calc.montoTotalPagar),
              cuota: money(calc.cuotaSemanalBase),
              tasa_calc: calc.tasaInteresAplicada,
            };
          })()
        : null;

    // Mejor match al total actual
    const cands = [
      { modo: 'plazo_como_total_sem', esp: espA },
      { modo: 'plazo_como_base_producto', esp: espB },
    ];
    if (espC) cands.push({ modo: 'plazo_menos_hist_prorroga', esp: espC });

    let best = cands[0];
    for (const c of cands) {
      if (Math.abs(c.esp.total - tot) < Math.abs(best.esp.total - tot)) best = c;
    }

    // Modelo normativo: interpretar plazo_semanas como TOTAL (lo usual al auditar malos)
    // Si tiene prórroga_hist y (plazo - hist) % 4 == 0, usar base = plazo - hist
    let normativo;
    if (prorroga_hist > 0 && plazo > prorroga_hist) {
      const base = plazo - prorroga_hist;
      const calc = calcularCuotaYDistribucion(mon, base, ['LUNES'], TASA_MENSUAL);
      normativo = {
        interpretar: 'plazo_actual_incluye_prorroga_hist',
        plazo_base: base,
        prorroga: prorroga_hist,
        meses: Math.floor(base / 4) || base / 4,
        tasa: calc.tasaInteresAplicada,
        total: money(calc.montoTotalPagar),
        cuota: money(calc.cuotaSemanalBase),
      };
    } else {
      // plazo es total de semanas del recibo
      const calc = esperadoPorModelo(mon, plazo);
      normativo = {
        interpretar: 'plazo_semanas_es_total_recibo',
        plazo_base: calc.plazo_base,
        prorroga: calc.prorroga,
        meses: calc.meses,
        tasa: calc.tasa_calc,
        total: calc.total,
        cuota: calc.cuota,
      };
    }

    const pct_global_nube = mon > 0 ? money((tot / mon - 1) * 100) : null;
    const pct_esperado = money(normativo.tasa * 100);
    const desfase_total = money(tot - normativo.total);
    const desfase_tasa =
      r.tasa != null ? money(Number(r.tasa) - normativo.tasa) : null;

    // Flag: total no calza con modelo 10%/mes 4sem
    const ok_total = Math.abs(desfase_total) <= TOL;
    // Flag: tasa registrada no calza (si existe)
    const ok_tasa =
      r.tasa == null || Math.abs(Number(r.tasa) - normativo.tasa) <= 0.015;

    // También: si pct global del total (tot/mon-1) no ≈ 10%*meses
    const ok_pct = Math.abs(pct_global_nube - pct_esperado) <= 1.01;

    const ok = ok_total && ok_pct;

    detalle.push({
      codigo: r.codigo,
      nombre: r.nombre_completo,
      prestamo_id: r.prestamo_id,
      mon,
      tot_nube: tot,
      sal_nube: money(r.sal),
      plazo_semanas: plazo,
      prorroga_hist,
      tasa_nube: r.tasa != null ? Number(r.tasa) : null,
      cuota_nube: r.cuota != null ? money(r.cuota) : null,
      pct_global_nube,
      pct_esperado_modelo: pct_esperado,
      total_esperado: normativo.total,
      tasa_esperada: normativo.tasa,
      cuota_esperada: normativo.cuota,
      plazo_base_esp: normativo.plazo_base,
      prorroga_esp: normativo.prorroga,
      meses_esp: normativo.meses,
      interpretar: normativo.interpretar,
      desfase_total,
      desfase_tasa,
      ok_total,
      ok_tasa,
      ok_pct,
      calza_modelo: ok,
      fecha_desembolso: r.fecha_desembolso,
      recibo: r.numero_recibo_fisico,
      es_renov: r.renovacion_previa_id ? 'SI' : 'NO',
    });
  }

  return detalle;
}

async function corregirJoharsys(conn) {
  const mon = 15000;
  const plazo_total = 13;
  const sp = splitPlazo(plazo_total);
  const calc = calcularCuotaYDistribucion(mon, sp.plazo_base, ['LUNES'], TASA_MENSUAL);
  const total = money(calc.montoTotalPagar);
  const cuota = money(calc.cuotaSemanalBase);

  const [rows] = await conn.execute(
    `SELECT * FROM Prestamos WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [JOHARSYS_PID]
  );
  if (!rows.length) throw new Error('Joharsys activo no encontrado');
  const ant = rows[0];

  // Soft-delete prórrogas previas del préstamo nuevo
  await conn.execute(
    `UPDATE Historial_Prorrogas SET deleted_at = NOW(), is_synced = 1
     WHERE prestamo_id = ? AND deleted_at IS NULL`,
    [JOHARSYS_PID]
  );

  // Set product weeks + correct totals (sin pagos → saldo = total)
  await conn.execute(
    `UPDATE Prestamos SET
       monto_total_pagar = ?,
       saldo_pendiente = ?,
       tasa_interes_aplicada = ?,
       cuota_semanal_base = ?,
       plazo_semanas = ?,
       updated_at = NOW(),
       is_synced = 1
     WHERE id = ?`,
    [total, total, calc.tasaInteresAplicada, cuota, sp.plazo_base, JOHARSYS_PID]
  );

  // Registrar 1 semana prórroga (alarga plazo a 13)
  if (sp.prorroga > 0) {
    const { aplicarProrrogaEnNube } = require('../utils/prorrogasNube');
    await aplicarProrrogaEnNube(conn, {
      prestamo_id: JOHARSYS_PID,
      semanas_extra: sp.prorroga,
      comentario:
        'Corrección 11-ago: 15k · 13 sem = 12 producto @10%/mes (30% → 19,500) + 1 prórroga (antes lineal 32.5% → 19,875)',
      operador_id: 'USER-ADMIN-1',
    });
  }

  return {
    codigo: 'CC-235',
    antes: {
      tot: money(ant.monto_total_pagar),
      sal: money(ant.saldo_pendiente),
      tasa: Number(ant.tasa_interes_aplicada),
      plazo: Number(ant.plazo_semanas),
      cuota: money(ant.cuota_semanal_base),
    },
    despues: {
      mon,
      tot: total,
      sal: total,
      tasa: calc.tasaInteresAplicada,
      plazo_base: sp.plazo_base,
      prorroga: sp.prorroga,
      plazo_final: sp.plazo_base + sp.prorroga,
      cuota,
    },
  };
}

async function main() {
  console.log('— Auditoría previa —');
  const antes = await auditarActivos();
  const malosAntes = antes.filter((d) => !d.calza_modelo);
  console.log(
    JSON.stringify(
      {
        activos: antes.length,
        calzan: antes.filter((d) => d.calza_modelo).length,
        no_calzan: malosAntes.length,
        joharsys_antes: antes.find((d) => d.codigo === 'CC-235'),
      },
      null,
      2
    )
  );

  let fix = null;
  if (APPLY) {
    const conn = await getConnection();
    try {
      await conn.beginTransaction();
      fix = await corregirJoharsys(conn);
      await bumpCarteraVersion(conn);
      await conn.commit();
      console.log('OK Joharsys corregido', JSON.stringify(fix, null, 2));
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
  } else {
    console.log('Dry-run. CONFIRM_CORREGIR_JOHARSYS_TASA=yes para aplicar corrección Joharsys.');
  }

  const despues = await auditarActivos();
  const malos = despues.filter((d) => !d.calza_modelo);

  const xwb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet([
      {
        activos: despues.length,
        calzan_modelo: despues.filter((d) => d.calza_modelo).length,
        no_calzan: malos.length,
        joharsys_corregido: APPLY ? 'SI' : 'NO (dry-run)',
      },
    ]),
    'Resumen'
  );
  XLSX.utils.book_append_sheet(xwb, XLSX.utils.json_to_sheet(despues), 'Todos_activos');
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(
      malos.length
        ? malos.map((d) => ({
            codigo: d.codigo,
            nombre: d.nombre,
            mon: d.mon,
            tot_nube: d.tot_nube,
            total_esperado: d.total_esperado,
            desfase: d.desfase_total,
            plazo: d.plazo_semanas,
            prorroga_hist: d.prorroga_hist,
            base_esp: d.plazo_base_esp,
            prorroga_esp: d.prorroga_esp,
            pct_nube: d.pct_global_nube,
            pct_esp: d.pct_esperado_modelo,
            tasa_nube: d.tasa_nube,
            tasa_esp: d.tasa_esperada,
            recibo: d.recibo,
            renov: d.es_renov,
            fecha: d.fecha_desembolso,
          }))
        : [{ ok: 1, msg: 'Todos calzan' }]
    ),
    'No_calzan'
  );
  XLSX.writeFile(xwb, OUT);

  console.log(
    JSON.stringify(
      {
        apply: APPLY,
        fix_joharsys: fix,
        joharsys_despues: despues.find((d) => d.codigo === 'CC-235'),
        resumen: {
          activos: despues.length,
          calzan: despues.filter((d) => d.calza_modelo).length,
          no_calzan: malos.length,
        },
        no_calzan: malos.map((d) => ({
          codigo: d.codigo,
          nombre: d.nombre,
          mon: d.mon,
          tot_nube: d.tot_nube,
          total_esp: d.total_esperado,
          desfase: d.desfase_total,
          plazo: d.plazo_semanas,
          prorroga_hist: d.prorroga_hist,
          base_prorroga_esp: `${d.plazo_base_esp}+${d.prorroga_esp}`,
          pct_nube: d.pct_global_nube,
          pct_esp: d.pct_esperado_modelo,
          tasa_nube: d.tasa_nube,
          tasa_esp: d.tasa_esperada,
          recibo: d.recibo,
          renov: d.es_renov,
        })),
        excel: OUT,
      },
      null,
      2
    )
  );
  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {
    /* */
  }
  process.exit(1);
});

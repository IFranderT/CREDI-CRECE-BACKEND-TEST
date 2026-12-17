/**
 * ESTUDIO READ-ONLY de cartera: saldos, cuotas, vencidos, liquidaciones.
 * NO modifica datos. Salida JSON a stdout.
 * Uso: node src/scripts/estudio-cartera-completo.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const {
  calcularLiquidacionAnticipada,
  fechaVencimientoCredito,
  prestamoEstaVencido,
} = require('../utils/finanzasNube');
const { hoyISO } = require('../utils/zonaHoraria');

const TOL = 1.5;
const n = (v) => Number(v || 0);
const round2 = (v) => Number(n(v).toFixed(2));

async function main() {
  const hoy = hoyISO();
  const generadoEn = new Date().toISOString();

  const [resumen] = await query(`
    SELECT
      (SELECT COUNT(*) FROM Clientes WHERE deleted_at IS NULL) AS clientes,
      (SELECT COUNT(*) FROM Prestamos WHERE deleted_at IS NULL AND estado = 'Activo') AS activos,
      (SELECT COUNT(*) FROM Prestamos WHERE deleted_at IS NULL AND estado = 'Pagado') AS pagados,
      (SELECT COUNT(*) FROM Prestamos WHERE deleted_at IS NULL AND estado = 'Cerrado por Renovación') AS renovados,
      (SELECT COUNT(*) FROM Prestamos WHERE deleted_at IS NULL AND estado LIKE '%Castig%') AS castigados,
      (SELECT COUNT(*) FROM Prestamos WHERE deleted_at IS NULL) AS prestamos_total,
      (SELECT COALESCE(SUM(saldo_pendiente),0) FROM Prestamos WHERE deleted_at IS NULL AND estado = 'Activo') AS cartera_activa,
      (SELECT COALESCE(SUM(monto_desembolsado),0) FROM Prestamos WHERE deleted_at IS NULL AND estado = 'Activo') AS capital_activo,
      (SELECT COALESCE(SUM(monto_total_pagar),0) FROM Prestamos WHERE deleted_at IS NULL AND estado = 'Activo') AS total_contrato_activo,
      (SELECT COUNT(*) FROM Pagos WHERE deleted_at IS NULL) AS pagos_total,
      (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos WHERE deleted_at IS NULL) AS monto_pagos_total
  `);

  const porEstado = await query(`
    SELECT estado, COUNT(*) AS n, COALESCE(SUM(saldo_pendiente),0) AS saldo
    FROM Prestamos WHERE deleted_at IS NULL
    GROUP BY estado ORDER BY n DESC
  `);

  const porCobrador = await query(`
    SELECT COALESCE(u.nombre_completo,'(sin cobrador)') AS cobrador, u.id AS cobrador_id,
           COUNT(*) AS activos,
           COALESCE(SUM(p.saldo_pendiente),0) AS cartera,
           COALESCE(SUM(p.monto_desembolsado),0) AS capital
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
    GROUP BY u.id, u.nombre_completo
    ORDER BY cartera DESC
  `);

  const activos = await query(`
    SELECT p.id, p.cliente_id, c.nombre_completo, c.cedula, c.cobrador_id,
           u.nombre_completo AS cobrador,
           p.estado, p.monto_desembolsado, p.monto_total_pagar, p.saldo_pendiente,
           p.cuota_semanal_base, p.plazo_semanas, p.tasa_interes_aplicada,
           p.dias_de_cobro, p.fecha_desembolso, p.frecuencia_semana,
           (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos pg
            WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL) AS total_pagos,
           (SELECT COUNT(*) FROM Pagos pg
            WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL) AS n_pagos,
           (SELECT COALESCE(SUM(GREATEST(0, cc.monto_programado - COALESCE(cc.monto_pagado,0))),0)
            FROM Cuotas_Calendario cc
            WHERE cc.prestamo_id = p.id AND cc.deleted_at IS NULL
              AND cc.estado IN ('Programada','Parcial')) AS saldo_cuotas_pend,
           (SELECT COALESCE(SUM(COALESCE(cc.monto_pagado,0)),0)
            FROM Cuotas_Calendario cc
            WHERE cc.prestamo_id = p.id AND cc.deleted_at IS NULL) AS sum_cuotas_pagado,
           (SELECT COUNT(*) FROM Cuotas_Calendario cc
            WHERE cc.prestamo_id = p.id AND cc.deleted_at IS NULL) AS cuotas_total,
           (SELECT COUNT(*) FROM Cuotas_Calendario cc
            WHERE cc.prestamo_id = p.id AND cc.deleted_at IS NULL
              AND (cc.estado = 'Pagada' OR cc.monto_pagado >= cc.monto_programado - 0.01)) AS cuotas_pagadas,
           (SELECT COUNT(*) FROM Cuotas_Calendario cc
            WHERE cc.prestamo_id = p.id AND cc.deleted_at IS NULL
              AND cc.estado IN ('Programada','Parcial')) AS cuotas_restantes,
           (SELECT MAX(fecha_programada) FROM Cuotas_Calendario cc
            WHERE cc.prestamo_id = p.id AND cc.deleted_at IS NULL) AS ultima_cuota,
           (SELECT MIN(fecha_programada) FROM Cuotas_Calendario cc
            WHERE cc.prestamo_id = p.id AND cc.deleted_at IS NULL
              AND cc.estado IN ('Programada','Parcial')
              AND fecha_programada < ?) AS primera_cuota_atrasada
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
    ORDER BY c.nombre_completo
  `, [hoy]);

  const hallazgos = {
    saldo_vs_pagos: [],
    saldo_vs_cuotas: [],
    pagos_vs_cuotas: [],
    sin_calendario: [],
    cuotas_vs_plazo: [],
    estado_inconsistente: [],
    vencidos: [],
    atrasados_cuota: [],
    multi_activos: [],
  };

  let okSaldos = 0;
  let carteraVencida = 0;
  let nVencidos = 0;
  let nAtrasados = 0;
  let carteraAtrasada = 0;

  for (const r of activos) {
    const total = round2(r.monto_total_pagar);
    const saldo = round2(r.saldo_pendiente);
    const pagos = round2(r.total_pagos);
    const saldoPorPagos = Math.max(0, round2(total - pagos));
    const saldoCuotas = round2(r.saldo_cuotas_pend);
    const sumCuotasPag = round2(r.sum_cuotas_pagado);
    const cuotasTot = Number(r.cuotas_total || 0);
    const cuotasRest = Number(r.cuotas_restantes || 0);
    const plazo = Math.max(1, Number(r.plazo_semanas || 1));
    const freq = Math.max(1, Number(r.frecuencia_semana || 1));
    const visitasEsperadas = Math.ceil(plazo / freq);

    const vencido = prestamoEstaVencido(r, new Date());
    const vencimiento = fechaVencimientoCredito(r.fecha_desembolso, plazo, r.dias_de_cobro);

    const base = {
      prestamo_id: r.id,
      cliente: r.nombre_completo,
      cedula: r.cedula,
      cobrador: r.cobrador || '(sin)',
      saldo,
      total,
      pagos,
      cuota: round2(r.cuota_semanal_base),
      cuotas_restantes: cuotasRest,
      cuotas_total: cuotasTot,
      vencimiento,
    };

    if (Math.abs(saldo - saldoPorPagos) > TOL) {
      hallazgos.saldo_vs_pagos.push({
        ...base,
        esperado_por_pagos: saldoPorPagos,
        diff: round2(saldo - saldoPorPagos),
      });
    } else {
      okSaldos += 1;
    }

    if (cuotasTot === 0) {
      hallazgos.sin_calendario.push(base);
    } else if (Math.abs(saldo - saldoCuotas) > TOL) {
      hallazgos.saldo_vs_cuotas.push({
        ...base,
        saldo_cuotas: saldoCuotas,
        diff: round2(saldo - saldoCuotas),
      });
    }

    if (cuotasTot > 0 && Math.abs(pagos - sumCuotasPag) > TOL) {
      hallazgos.pagos_vs_cuotas.push({
        ...base,
        sum_cuotas_pagado: sumCuotasPag,
        diff: round2(pagos - sumCuotasPag),
      });
    }

    if (cuotasTot > 0 && Math.abs(cuotasTot - visitasEsperadas) > 2) {
      hallazgos.cuotas_vs_plazo.push({
        ...base,
        plazo_semanas: plazo,
        visitas_esperadas: visitasEsperadas,
        diff_visitas: cuotasTot - visitasEsperadas,
      });
    }

    if (saldo <= 0.01 && total > 0) {
      hallazgos.estado_inconsistente.push({
        ...base,
        motivo: 'Activo con saldo ~0 (debería estar Pagado)',
      });
    }

    if (vencido) {
      nVencidos += 1;
      carteraVencida += saldo;
      hallazgos.vencidos.push({
        ...base,
        dias_vencido: vencimiento
          ? Math.max(0, Math.floor((new Date(`${hoy}T12:00:00`) - new Date(`${vencimiento}T12:00:00`)) / 86400000))
          : null,
      });
    }

    if (r.primera_cuota_atrasada) {
      nAtrasados += 1;
      carteraAtrasada += saldo;
      hallazgos.atrasados_cuota.push({
        ...base,
        primera_cuota_atrasada: String(r.primera_cuota_atrasada).slice(0, 10),
      });
    }
  }

  const multi = await query(`
    SELECT c.cedula, c.nombre_completo, COUNT(*) AS n,
           GROUP_CONCAT(p.id ORDER BY p.fecha_desembolso SEPARATOR ', ') AS ids,
           COALESCE(SUM(p.saldo_pendiente),0) AS saldo
    FROM Clientes c
    JOIN Prestamos p ON p.cliente_id = c.id AND p.estado = 'Activo' AND p.deleted_at IS NULL
    WHERE c.deleted_at IS NULL
    GROUP BY c.id, c.cedula, c.nombre_completo
    HAVING COUNT(*) > 1
    ORDER BY n DESC, c.nombre_completo
  `);
  hallazgos.multi_activos = multi.map((m) => ({
    cliente: m.nombre_completo,
    cedula: m.cedula,
    prestamos: Number(m.n),
    saldo: round2(m.saldo),
    ids: m.ids,
  }));

  // Liquidaciones: en prod no hay tipo_cobro; se detectan como préstamos Pagado
  // cuyo último pago cerró la deuda (monto ≈ liquidación teórica o ≥ 2× cuota).
  const pagadosCierre = await query(`
    SELECT p.id AS prestamo_id, c.nombre_completo, c.cedula,
           u.nombre_completo AS cobrador,
           p.estado, p.saldo_pendiente, p.monto_desembolsado, p.monto_total_pagar,
           p.plazo_semanas, p.tasa_interes_aplicada, p.fecha_desembolso, p.dias_de_cobro,
           p.cuota_semanal_base,
           (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos x
            WHERE x.prestamo_id = p.id AND x.deleted_at IS NULL) AS total_pagos,
           (SELECT COUNT(*) FROM Pagos x
            WHERE x.prestamo_id = p.id AND x.deleted_at IS NULL) AS n_pagos,
           (SELECT COUNT(*) FROM Cuotas_Calendario cc
            WHERE cc.prestamo_id = p.id AND cc.deleted_at IS NULL
              AND cc.estado IN ('Programada','Parcial')) AS cuotas_abiertas,
           (SELECT pg.id FROM Pagos pg
            WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL
            ORDER BY pg.fecha_pago DESC, pg.id DESC LIMIT 1) AS ultimo_pago_id,
           (SELECT pg.monto_pagado FROM Pagos pg
            WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL
            ORDER BY pg.fecha_pago DESC, pg.id DESC LIMIT 1) AS ultimo_monto,
           (SELECT pg.fecha_pago FROM Pagos pg
            WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL
            ORDER BY pg.fecha_pago DESC, pg.id DESC LIMIT 1) AS ultimo_fecha
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Pagado'
    ORDER BY ultimo_fecha DESC
  `);

  const liqAnalisis = [];
  let liqOk = 0;
  let liqSaldoNoCero = 0;
  let liqCuotasAbiertas = 0;
  let liqMontoFuera = 0;
  let ahorroTotal = 0;
  let liqAnticipadas = 0;
  let liqVencidas = 0;
  let liqMontoTotal = 0;
  let cierresPorCuotas = 0;

  for (const L of pagadosCierre) {
    const totalPagos = round2(L.total_pagos);
    const ultimo = round2(L.ultimo_monto);
    const pagadoAntes = Math.max(0, round2(totalPagos - ultimo));
    const cuota = round2(L.cuota_semanal_base);
    const liqTeorica = calcularLiquidacionAnticipada(
      {
        monto_desembolsado: L.monto_desembolsado,
        monto_total_pagar: L.monto_total_pagar,
        saldo_pendiente: Math.max(0, round2(n(L.monto_total_pagar) - pagadoAntes)),
        plazo_semanas: L.plazo_semanas,
        tasa_interes_aplicada: L.tasa_interes_aplicada,
        fecha_desembolso: L.fecha_desembolso,
        dias_de_cobro: L.dias_de_cobro,
      },
      L.ultimo_fecha ? new Date(L.ultimo_fecha) : new Date(),
      { pagadoAcumulado: pagadoAntes }
    );
    const esperado = round2(liqTeorica.montoLiquidacion);
    const diffMonto = round2(ultimo - esperado);
    const pareceLiquidacion =
      Math.abs(diffMonto) <= Math.max(10, esperado * 0.08) ||
      (cuota > 0 && ultimo >= cuota * 2.5) ||
      (esperado > 0 && ultimo >= esperado * 0.85);

    // Cierre normal por cuotas (último pago ≈ 1 cuota) no es liquidación anticipada
    const cierreNormal = cuota > 0 && ultimo <= cuota * 1.35 && Math.abs(diffMonto) > Math.max(10, esperado * 0.15);
    if (cierreNormal && !pareceLiquidacion) {
      cierresPorCuotas += 1;
      continue;
    }
    if (!pareceLiquidacion && !cierreNormal) {
      // último pago pequeño pero cerró: cuenta como cumplimiento por cuotas
      if (cuota > 0 && ultimo < cuota * 1.5) {
        cierresPorCuotas += 1;
        continue;
      }
    }

    liqMontoTotal += ultimo;
    if (liqTeorica.vencido) liqVencidas += 1;
    else liqAnticipadas += 1;

    const saldoHoy = round2(L.saldo_pendiente);
    const cuotasAbiertas = Number(L.cuotas_abiertas || 0);
    const issues = [];

    if (saldoHoy > TOL) {
      issues.push('Pagado con saldo > 0');
      liqSaldoNoCero += 1;
    }
    if (cuotasAbiertas > 0) {
      issues.push(`${cuotasAbiertas} cuota(s) aún abiertas`);
      liqCuotasAbiertas += 1;
    }
    if (Math.abs(diffMonto) > Math.max(15, esperado * 0.1)) {
      issues.push(`Último cobro C$ ${ultimo} vs liquidación teórica C$ ${esperado} (diff ${diffMonto})`);
      liqMontoFuera += 1;
    }
    // Cuadratura: total pagado vs contrato (liquidación anticipada debe pagar MENOS que contrato)
    const totalContrato = round2(L.monto_total_pagar);
    const ahorroReal = round2(totalContrato - totalPagos);
    if (liqTeorica.esAnticipado && ahorroReal < -TOL) {
      issues.push(`Pagó de más vs contrato: total pagos C$ ${totalPagos} > contrato C$ ${totalContrato}`);
    }

    if (!issues.length) liqOk += 1;
    ahorroTotal += Math.max(0, round2(liqTeorica.descuentoInteres || 0));

    liqAnalisis.push({
      id: L.ultimo_pago_id,
      prestamo_id: L.prestamo_id,
      cliente: L.nombre_completo,
      cobrador: L.cobrador || '(sin)',
      fecha: L.ultimo_fecha ? String(L.ultimo_fecha).slice(0, 19).replace('T', ' ') : null,
      monto: ultimo,
      esperado,
      diff: diffMonto,
      total_pagado: totalPagos,
      total_contrato: totalContrato,
      ahorro_real: ahorroReal,
      descuento_interes: round2(liqTeorica.descuentoInteres || 0),
      vencido_al_liquidar: !!liqTeorica.vencido,
      estado_hoy: L.estado,
      saldo_hoy: saldoHoy,
      cuotas_abiertas: cuotasAbiertas,
      n_pagos: Number(L.n_pagos || 0),
      issues,
    });
  }

  const liquidaciones = liqAnalisis;

  // Pagados: ¿saldo 0 y cuotas cerradas?
  const pagadosMal = await query(`
    SELECT p.id, c.nombre_completo, p.saldo_pendiente, p.monto_total_pagar,
           (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos pg WHERE pg.prestamo_id=p.id AND pg.deleted_at IS NULL) AS pagos,
           (SELECT COUNT(*) FROM Cuotas_Calendario cc
            WHERE cc.prestamo_id=p.id AND cc.deleted_at IS NULL
              AND cc.estado IN ('Programada','Parcial')) AS cuotas_abiertas
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Pagado'
      AND (
        p.saldo_pendiente > ${TOL}
        OR EXISTS (
          SELECT 1 FROM Cuotas_Calendario cc
          WHERE cc.prestamo_id = p.id AND cc.deleted_at IS NULL
            AND cc.estado IN ('Programada','Parcial')
        )
      )
    ORDER BY p.saldo_pendiente DESC
    LIMIT 40
  `);

  // Distribución cumplimiento cuotas (activos)
  const buckets = { al_dia: 0, atrasado: 0, vencido: 0, sin_cuotas: 0 };
  for (const r of activos) {
    if (Number(r.cuotas_total || 0) === 0) buckets.sin_cuotas += 1;
    else if (prestamoEstaVencido(r, new Date())) buckets.vencido += 1;
    else if (r.primera_cuota_atrasada) buckets.atrasado += 1;
    else buckets.al_dia += 1;
  }

  // Top descuadres
  const topSaldoPagos = [...hallazgos.saldo_vs_pagos]
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))
    .slice(0, 15);
  const topSaldoCuotas = [...hallazgos.saldo_vs_cuotas]
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))
    .slice(0, 15);
  const topVencidos = [...hallazgos.vencidos]
    .sort((a, b) => b.saldo - a.saldo)
    .slice(0, 20);
  const topAtrasados = [...hallazgos.atrasados_cuota]
    .sort((a, b) => b.saldo - a.saldo)
    .slice(0, 20);
  const liqConIssues = liqAnalisis.filter((x) => x.issues.length).slice(0, 25);

  const out = {
    meta: {
      generadoEn,
      hoy,
      fuente: 'TiDB producción (.env.nuevo)',
      tolerancia_cs: TOL,
      modo: 'READ-ONLY — sin cambios',
    },
    resumen: {
      ...Object.fromEntries(
        Object.entries(resumen).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : round2(v)])
      ),
      activos_analizados: activos.length,
      saldos_ok: okSaldos,
      saldos_descuadrados_pagos: hallazgos.saldo_vs_pagos.length,
      saldos_descuadrados_cuotas: hallazgos.saldo_vs_cuotas.length,
      pagos_vs_cuotas_diff: hallazgos.pagos_vs_cuotas.length,
      sin_calendario: hallazgos.sin_calendario.length,
      cuotas_vs_plazo: hallazgos.cuotas_vs_plazo.length,
      estado_inconsistente: hallazgos.estado_inconsistente.length,
      multi_activos: hallazgos.multi_activos.length,
      vencidos_n: nVencidos,
      cartera_vencida: round2(carteraVencida),
      atrasados_n: nAtrasados,
      cartera_atrasada: round2(carteraAtrasada),
    },
    porEstado: porEstado.map((r) => ({
      estado: r.estado,
      n: Number(r.n),
      saldo: round2(r.saldo),
    })),
    porCobrador: porCobrador.map((r) => ({
      cobrador: r.cobrador,
      activos: Number(r.activos),
      cartera: round2(r.cartera),
      capital: round2(r.capital),
    })),
    cumplimiento: buckets,
    liquidaciones: {
      total: liquidaciones.length,
      monto_total: round2(liqMontoTotal),
      ok: liqOk,
      con_issues: liquidaciones.length - liqOk,
      anticipadas: liqAnticipadas,
      al_vencer: liqVencidas,
      cierres_por_cuotas_normales: cierresPorCuotas,
      saldo_no_cero: liqSaldoNoCero,
      cuotas_abiertas: liqCuotasAbiertas,
      monto_fuera_teorico: liqMontoFuera,
      ahorro_interes_teorico: round2(ahorroTotal),
      con_issues_detalle: liqConIssues,
      recientes: liqAnalisis.slice(0, 15),
    },
    pagados_inconsistentes: pagadosMal.map((p) => ({
      cliente: p.nombre_completo,
      saldo: round2(p.saldo_pendiente),
      pagos: round2(p.pagos),
      cuotas_abiertas: Number(p.cuotas_abiertas),
    })),
    top: {
      saldo_vs_pagos: topSaldoPagos,
      saldo_vs_cuotas: topSaldoCuotas,
      vencidos: topVencidos,
      atrasados: topAtrasados,
      multi_activos: hallazgos.multi_activos.slice(0, 15),
      sin_calendario: hallazgos.sin_calendario.slice(0, 15),
      estado_inconsistente: hallazgos.estado_inconsistente.slice(0, 15),
    },
    veredicto: null,
  };

  // Veredicto cualitativo
  const criticos =
    hallazgos.saldo_vs_pagos.length +
    hallazgos.estado_inconsistente.length +
    (liquidaciones.length - liqOk) +
    pagadosMal.length;
  const advertencias =
    hallazgos.saldo_vs_cuotas.length +
    hallazgos.pagos_vs_cuotas.length +
    hallazgos.sin_calendario.length +
    nVencidos;

  let nivel = 'saludable';
  let texto =
    'La lógica de saldos vs pagos cuadra en la mayoría de la cartera activa. Revisar vencidos y atrasos operativos.';
  if (criticos > 20 || hallazgos.saldo_vs_pagos.length > activos.length * 0.1) {
    nivel = 'critico';
    texto =
      'Hay descuadres materiales entre saldo registrado y pagos/liquidaciones. La información NO está lista para confiar ciegamente en reportes de cartera.';
  } else if (criticos > 5 || advertencias > 30) {
    nivel = 'atencion';
    texto =
      'La base es usable, pero hay inconsistencias de calendario/liquidación y cartera vencida/atrasada que deben monitorearse antes de cierres contables.';
  }

  out.veredicto = { nivel, texto, criticos, advertencias };

  console.log(JSON.stringify(out, null, 2));
}

main()
  .catch((e) => {
    console.error(JSON.stringify({ error: e.message, stack: e.stack }));
    process.exitCode = 1;
  })
  .finally(() => pool.end());

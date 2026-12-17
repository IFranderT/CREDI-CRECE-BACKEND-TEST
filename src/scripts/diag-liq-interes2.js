require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { calcularLiquidacionAnticipada } = require('../utils/finanzasNube');

function round2(v) {
  return Number(Number(v || 0).toFixed(2));
}

(async () => {
  const statsAct = await query(`
    SELECT
      COUNT(*) AS n,
      SUM(ABS(monto_total_pagar - monto_desembolsado*(1+tasa_interes_aplicada)) <= 2) AS cuadran_tasa,
      SUM(ABS(monto_total_pagar - monto_desembolsado*(1+tasa_interes_aplicada)) > 2) AS no_cuadran_tasa,
      ROUND(AVG(monto_total_pagar - monto_desembolsado),2) AS avg_interes_contrato,
      ROUND(AVG(monto_desembolsado * tasa_interes_aplicada),2) AS avg_interes_tasa
    FROM Prestamos WHERE estado='Activo' AND deleted_at IS NULL`);

  const activosSample = await query(`
    SELECT c.nombre_completo, p.monto_desembolsado AS capital, p.monto_total_pagar AS contrato,
           p.tasa_interes_aplicada AS tasa, p.plazo_semanas,
           ROUND(p.monto_desembolsado * (1 + p.tasa_interes_aplicada), 2) AS contrato_por_tasa,
           ROUND(p.monto_total_pagar - p.monto_desembolsado, 2) AS interes_contrato,
           ROUND(p.monto_desembolsado * p.tasa_interes_aplicada, 2) AS interes_por_tasa,
           (SELECT ROUND(SUM(monto_programado),2) FROM Cuotas_Calendario cc
            WHERE cc.prestamo_id=p.id AND cc.deleted_at IS NULL) AS suma_cuotas
    FROM Prestamos p JOIN Clientes c ON c.id=p.cliente_id
    WHERE p.estado='Activo' AND p.deleted_at IS NULL
    LIMIT 5`);

  const allPag = await query(`
    SELECT p.id, c.nombre_completo, p.monto_desembolsado, p.monto_total_pagar, p.tasa_interes_aplicada,
           p.plazo_semanas, p.fecha_desembolso, p.dias_de_cobro,
           (SELECT ROUND(SUM(monto_programado),2) FROM Cuotas_Calendario cc
            WHERE cc.prestamo_id=p.id AND cc.deleted_at IS NULL) AS suma_cuotas
    FROM Prestamos p JOIN Clientes c ON c.id=p.cliente_id
    WHERE p.estado='Pagado' AND p.deleted_at IS NULL`);

  const sims = [];
  for (const p of allPag) {
    const pagos = await query(
      `SELECT monto_pagado, fecha_pago FROM Pagos WHERE prestamo_id=? AND deleted_at IS NULL ORDER BY fecha_pago ASC, id ASC`,
      [p.id]
    );
    const total = pagos.reduce((s, x) => s + Number(x.monto_pagado), 0);
    const ultimo = pagos[pagos.length - 1];
    const pagadoAntes = total - Number(ultimo.monto_pagado);
    const capital = Number(p.monto_desembolsado);
    const tasa = Number(p.tasa_interes_aplicada);
    const contratoOriginal = round2(capital * (1 + tasa));
    const contratoHoy = Number(p.monto_total_pagar);

    const liqConOriginal = calcularLiquidacionAnticipada(
      {
        monto_desembolsado: capital,
        monto_total_pagar: contratoOriginal,
        saldo_pendiente: Math.max(0, round2(contratoOriginal - pagadoAntes)),
        plazo_semanas: p.plazo_semanas,
        tasa_interes_aplicada: tasa,
        fecha_desembolso: p.fecha_desembolso,
        dias_de_cobro: p.dias_de_cobro,
      },
      new Date(ultimo.fecha_pago),
      { pagadoAcumulado: pagadoAntes }
    );

    const liqConActual = calcularLiquidacionAnticipada(
      {
        monto_desembolsado: capital,
        monto_total_pagar: contratoHoy,
        saldo_pendiente: Math.max(0, round2(contratoHoy - pagadoAntes)),
        plazo_semanas: p.plazo_semanas,
        tasa_interes_aplicada: tasa,
        fecha_desembolso: p.fecha_desembolso,
        dias_de_cobro: p.dias_de_cobro,
      },
      new Date(ultimo.fecha_pago),
      { pagadoAcumulado: pagadoAntes }
    );

    sims.push({
      cliente: p.nombre_completo,
      capital,
      tasa,
      contrato_hoy: contratoHoy,
      suma_cuotas: Number(p.suma_cuotas || 0),
      contrato_si_tasa_completa: contratoOriginal,
      contrato_rebajado: contratoHoy + 2 < contratoOriginal,
      total_pagado: round2(total),
      ultimo: round2(ultimo.monto_pagado),
      liq_hoy: round2(liqConActual.montoLiquidacion),
      desc_hoy: round2(liqConActual.descuentoInteres),
      liq_si_original: round2(liqConOriginal.montoLiquidacion),
      desc_si_original: round2(liqConOriginal.descuentoInteres),
      ahorro_vs_tasa_completa: round2(contratoOriginal - total),
      semanas: liqConOriginal.semanasUsadas,
    });
  }

  console.log(
    JSON.stringify(
      {
        activos_stats: statsAct[0],
        activos_sample: activosSample,
        resumen_sim: {
          n: sims.length,
          contrato_rebajado_vs_tasa: sims.filter((s) => s.contrato_rebajado).length,
          con_descuento_si_usamos_original: sims.filter((s) => s.desc_si_original > 1).length,
          ahorro_potencial_total: round2(
            sims.reduce((a, s) => a + Math.max(0, s.ahorro_vs_tasa_completa), 0)
          ),
          suma_cuotas_igual_contrato_hoy: sims.filter(
            (s) => Math.abs(s.suma_cuotas - s.contrato_hoy) < 2
          ).length,
          suma_cuotas_igual_tasa_completa: sims.filter(
            (s) => Math.abs(s.suma_cuotas - s.contrato_si_tasa_completa) < 2
          ).length,
        },
        sims,
      },
      null,
      2
    )
  );

  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

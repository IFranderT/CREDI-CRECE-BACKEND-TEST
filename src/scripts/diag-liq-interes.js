/**
 * Diagnóstico READ-ONLY: ¿las liquidaciones anticipadas bajan interés?
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { calcularLiquidacionAnticipada } = require('../utils/finanzasNube');

const round2 = (v) => Number(Number(v || 0).toFixed(2));

(async () => {
  const pagados = await query(`
    SELECT p.*, c.nombre_completo,
           (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos x WHERE x.prestamo_id=p.id AND x.deleted_at IS NULL) AS total_pagos,
           (SELECT COUNT(*) FROM Pagos x WHERE x.prestamo_id=p.id AND x.deleted_at IS NULL) AS n_pagos,
           (SELECT monto_pagado FROM Pagos x WHERE x.prestamo_id=p.id AND x.deleted_at IS NULL ORDER BY fecha_pago DESC, id DESC LIMIT 1) AS ultimo_monto,
           (SELECT fecha_pago FROM Pagos x WHERE x.prestamo_id=p.id AND x.deleted_at IS NULL ORDER BY fecha_pago DESC, id DESC LIMIT 1) AS ultimo_fecha,
           (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos x WHERE x.prestamo_id=p.id AND x.deleted_at IS NULL
              AND (fecha_pago, id) < (
                SELECT fecha_pago, id FROM Pagos y WHERE y.prestamo_id=p.id AND y.deleted_at IS NULL
                ORDER BY fecha_pago DESC, id DESC LIMIT 1
              )) AS pagado_antes
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id
    WHERE p.estado='Pagado' AND p.deleted_at IS NULL
    ORDER BY ultimo_fecha DESC
  `);

  // Fix pagado_antes with simpler approach in JS
  const out = [];
  for (const p of pagados) {
    const pagos = await query(
      `SELECT id, monto_pagado, fecha_pago FROM Pagos WHERE prestamo_id=? AND deleted_at IS NULL ORDER BY fecha_pago ASC, id ASC`,
      [p.id]
    );
    const total = pagos.reduce((s, x) => s + Number(x.monto_pagado), 0);
    const ultimo = pagos[pagos.length - 1];
    const pagadoAntes = total - Number(ultimo?.monto_pagado || 0);
    const capital = Number(p.monto_desembolsado);
    const contrato = Number(p.monto_total_pagar);
    const tasa = Number(p.tasa_interes_aplicada);
    const plazo = Number(p.plazo_semanas);
    const interesContrato = round2(contrato - capital);
    const interesPorTasa = round2(capital * tasa);
    const meses = plazo / 4;
    const tasaMensual = tasa / meses;

    const liq = calcularLiquidacionAnticipada(
      {
        ...p,
        saldo_pendiente: round2(contrato - pagadoAntes),
      },
      new Date(ultimo.fecha_pago),
      { pagadoAcumulado: pagadoAntes }
    );

    const diasVida = Math.floor(
      (new Date(ultimo.fecha_pago) - new Date(p.fecha_desembolso)) / 86400000
    );

    out.push({
      cliente: p.nombre_completo,
      capital,
      contrato,
      interes_en_contrato: interesContrato,
      tasa_global: tasa,
      interes_si_tasa_x_capital: interesPorTasa,
      tasa_mensual_implicita: round2(tasaMensual * 100) + '%',
      plazo_sem: plazo,
      dias_vida: diasVida,
      semanas_usadas_liq: liq.semanasUsadas,
      pagado_antes: round2(pagadoAntes),
      ultimo_cobro: round2(ultimo.monto_pagado),
      total_pagado: round2(total),
      liq_teorica: round2(liq.montoLiquidacion),
      descuento_teorico: round2(liq.descuentoInteres),
      saldo_contrato_antes: round2(liq.saldoContrato),
      vencido: liq.vencido,
      ahorro_real: round2(contrato - total),
      cobro_igual_saldo_contrato: Math.abs(Number(ultimo.monto_pagado) - Number(liq.saldoContrato)) < 1.5,
      cobro_igual_liq_teorica: Math.abs(Number(ultimo.monto_pagado) - Number(liq.montoLiquidacion)) < 1.5,
    });
  }

  const conDescuentoTeorico = out.filter((x) => x.descuento_teorico > 1);
  const sinDescuentoTeorico = out.filter((x) => x.descuento_teorico <= 1);
  const pagaronMenosQueContrato = out.filter((x) => x.ahorro_real > 1);

  console.log(JSON.stringify({
    total: out.length,
    con_descuento_teorico_al_cerrar: conDescuentoTeorico.length,
    sin_descuento_teorico_al_cerrar: sinDescuentoTeorico.length,
    pagaron_menos_que_contrato: pagaronMenosQueContrato.length,
    detalle: out,
  }, null, 2));

  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

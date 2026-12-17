require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { generarAgendaDeCobro } = require('../utils/finanzasNube');
const { hoyISO, toFechaISO } = require('../utils/zonaHoraria');
const { resolverFrecuenciaCobro } = require('../utils/frecuenciaCobro');

(async () => {
  const p = (
    await query(`SELECT * FROM Prestamos WHERE cliente_id='CC-305' AND estado='Activo' AND deleted_at IS NULL LIMIT 1`)
  )[0];

  const raw = p.fecha_desembolso;
  const desISO = toFechaISO(raw);
  console.log({
    hoy: hoyISO(),
    fecha_desembolso_raw: raw,
    fecha_desembolso_toFechaISO: desISO,
    typeof: typeof raw,
  });

  const freq = resolverFrecuenciaCobro({
    tipo_frecuencia: p.periodicidad,
    dias_de_cobro: p.dias_de_cobro,
  });
  const cuota = Number((Number(p.cuota_semanal_base) / Math.max(1, freq.diasParaAgenda.length)).toFixed(2));
  const agenda = generarAgendaDeCobro(desISO, p.plazo_semanas, freq.diasParaAgenda, cuota, {
    tipo_frecuencia: freq.tipo,
  });

  const pagos = await query(
    `SELECT monto_pagado, fecha_pago FROM Pagos WHERE prestamo_id=? AND deleted_at IS NULL ORDER BY fecha_pago`,
    [p.id]
  );
  const totalPagado = pagos.reduce((s, x) => s + Number(x.monto_pagado), 0);
  const hoy = hoyISO();

  let acum = 0;
  const rows = agenda.slice(0, 6).map((v, i) => {
    const monto = Number(v.monto_programado);
    acum = Number((acum + monto).toFixed(2));
    const fecha = v.fecha_programada;
    let estado = 'futura';
    if (fecha < hoy) estado = totalPagado + 0.5 >= acum ? 'cubierta' : 'atrasada';
    else if (fecha === hoy) estado = totalPagado + 0.5 >= acum ? 'cubierta' : 'hoy';
    return { n: i + 1, fecha, dia: v.dia, monto, acumProg: acum, estado, pagadoTotal: totalPagado };
  });

  console.log('pagos', pagos);
  console.log('visitas', rows);
  console.log('nota', {
    problema:
      'La lógica es acumulativa: el pago de ayer cubre la visita #1; la #2 (ayer) queda atrasada si hubo una visita #1 anterior sin pago.',
    pago_ayer: 1136,
    cuota_prog: 1136.36,
  });

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});

require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { cargarCumplimientoCliente } = require('../utils/cumplimientoCliente');
const { generarAgendaDeCobro } = require('../utils/finanzasNube');
const { hoyISO, toFechaISO } = require('../utils/zonaHoraria');
const { resolverFrecuenciaCobro } = require('../utils/frecuenciaCobro');

(async () => {
  console.log('hoy', hoyISO());
  const cli = await query(
    `SELECT id, nombre_completo, cedula FROM Clientes WHERE id='CC-159' AND deleted_at IS NULL`
  );
  console.log('cliente', cli[0]);

  const p = (
    await query(
      `SELECT * FROM Prestamos WHERE cliente_id='CC-159' AND estado='Activo' AND deleted_at IS NULL
       ORDER BY fecha_desembolso DESC LIMIT 1`
    )
  )[0];
  if (!p) {
    console.log('sin activo');
    await pool.end();
    return;
  }

  const desISO = toFechaISO(p.fecha_desembolso);
  console.log({
    prestamo_id: p.id,
    desembolso_raw: p.fecha_desembolso,
    desembolso_ISO: desISO,
    dias: p.dias_de_cobro,
    cuota: p.cuota_semanal_base,
    saldo: p.saldo_pendiente,
    total: p.monto_total_pagar,
    plazo: p.plazo_semanas,
  });

  const pagos = await query(
    `SELECT monto_pagado, fecha_pago, tipo_cobro FROM Pagos
     WHERE prestamo_id=? AND deleted_at IS NULL ORDER BY fecha_pago`,
    [p.id]
  );
  console.log(
    'pagos',
    pagos.map((x) => ({
      monto: x.monto_pagado,
      fecha: toFechaISO(x.fecha_pago),
      raw: x.fecha_pago,
      tipo: x.tipo_cobro,
    }))
  );

  const data = await cargarCumplimientoCliente(query, 'CC-159');
  const s = data.situacion;
  console.log('situacion', {
    etiqueta: s.estado_etiqueta,
    atrasadas: s.visitas_atrasadas,
    hoy: s.visitas_hoy,
    proximas3: s.visitas_proximas?.slice(0, 3),
    total_pagado: s.total_pagado_activo,
    cuota_visita: s.cuota_visita,
  });

  const freq = resolverFrecuenciaCobro({
    tipo_frecuencia: p.periodicidad,
    dias_de_cobro: p.dias_de_cobro,
  });
  const n = Math.max(1, freq.diasParaAgenda.length);
  const cuota = Number((Number(p.cuota_semanal_base) / n).toFixed(2));
  const agenda = generarAgendaDeCobro(desISO, p.plazo_semanas, freq.diasParaAgenda, cuota, {
    tipo_frecuencia: freq.tipo,
  });
  const totalPagado = pagos.reduce((a, x) => a + Number(x.monto_pagado), 0);
  const hoy = hoyISO();
  let acum = 0;
  console.log(
    'agenda primeras 6',
    agenda.slice(0, 6).map((v, i) => {
      const monto = Number(v.monto_programado);
      acum = Number((acum + monto).toFixed(2));
      const fecha = v.fecha_programada;
      let estado = 'futura';
      if (fecha < hoy) estado = totalPagado + 0.5 >= acum ? 'cubierta' : 'atrasada';
      else if (fecha === hoy) estado = totalPagado + 0.5 >= acum ? 'cubierta' : 'hoy';
      return { n: i + 1, fecha, dia: v.dia, monto, acum, estado };
    })
  );

  // Día de la semana del desembolso
  const d = new Date(`${desISO}T12:00:00`);
  const diasNom = ['DOM', 'LUN', 'MAR', 'MIE', 'JUE', 'VIE', 'SAB'];
  console.log('desembolso cae en', diasNom[d.getDay()], desISO);
  console.log(
    'regla agenda: omite fecha === inicioStr (día desembolso). Primer martes cobrable debería ser el siguiente.'
  );

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});

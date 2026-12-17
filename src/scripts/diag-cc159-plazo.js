require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { cargarCumplimientoCliente } = require('../utils/cumplimientoCliente');
const { generarAgendaDeCobro } = require('../utils/finanzasNube');
const { toFechaISO } = require('../utils/zonaHoraria');
const { resolverFrecuenciaCobro } = require('../utils/frecuenciaCobro');

(async () => {
  const p = (
    await query(
      `SELECT * FROM Prestamos WHERE cliente_id='CC-159' AND estado='Activo' AND deleted_at IS NULL
       ORDER BY fecha_desembolso DESC LIMIT 1`
    )
  )[0];
  const des = toFechaISO(p.fecha_desembolso);
  const freq = resolverFrecuenciaCobro({
    tipo_frecuencia: p.periodicidad,
    dias_de_cobro: p.dias_de_cobro,
  });
  const n = Math.max(1, freq.diasParaAgenda.length);
  const cuota = Number((Number(p.cuota_semanal_base) / n).toFixed(2));
  const agenda = generarAgendaDeCobro(des, p.plazo_semanas, freq.diasParaAgenda, cuota, {
    tipo_frecuencia: freq.tipo,
  });
  console.log({
    plazo: p.plazo_semanas,
    des,
    dias: freq.diasParaAgenda,
    agenda_len: agenda.length,
    primera: agenda[0],
    ultima: agenda[agenda.length - 1],
  });
  agenda.forEach((a, i) => console.log(i + 1, a.fecha_programada, a.dia));

  const data = await cargarCumplimientoCliente(query, 'CC-159');
  const s = data.situacion;
  console.log('situacion', {
    etiqueta: s.estado_etiqueta,
    atrasadas: s.visitas_atrasadas?.length,
    hoy: s.visitas_hoy?.length,
    proximas: s.visitas_proximas?.length,
    total_lista:
      (s.visitas_atrasadas?.length || 0) +
      (s.visitas_hoy?.length || 0) +
      (s.visitas_proximas?.length || 0),
  });
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});

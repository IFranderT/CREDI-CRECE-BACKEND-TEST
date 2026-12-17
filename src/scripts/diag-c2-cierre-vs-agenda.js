require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { buildAgendaCobrador } = require('../utils/agendaCobrador');

const COB = 'COB-mq879qxc';
const fecha = process.argv[2] || '2026-07-06';

(async () => {
  const { inicio, fin } = rangoDiaLocal(fecha);

  const pagos = await query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, c.nombre_completo
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND (pg.cobrador_id = ? OR pg.operador_id = ?)
     ORDER BY pg.fecha_pago`,
    [inicio, fin, COB, COB]
  );
  const total = pagos.reduce((s, p) => s + Number(p.monto_pagado || 0), 0);
  console.log('\n=== NUBE Cobrador 2', fecha, '===');
  console.log('Pagos:', pagos.length, '| Total C$', total.toFixed(2));

  const gest = await query(
    `SELECT g.id, g.prestamo_id, c.nombre_completo, g.motivo
     FROM Gestiones_No_Pago g
     JOIN Prestamos p ON p.id = g.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE g.deleted_at IS NULL AND g.fecha_gestion >= ? AND g.fecha_gestion < ?
       AND g.cobrador_id = ?`,
    [inicio, fin, COB]
  );
  console.log('No pago:', gest.length);
  gest.forEach((g) => console.log('  -', g.nombre_completo, '|', g.motivo));

  const dup = await query(
    `SELECT prestamo_id, COUNT(*) n FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?
       AND (cobrador_id = ? OR operador_id = ?)
     GROUP BY prestamo_id HAVING COUNT(*) > 1`,
    [inicio, fin, COB, COB]
  );
  console.log('Duplicados mismo prestamo:', dup.length);

  const armado = await buildAgendaCobrador(COB, fecha);
  const agenda = armado.agenda || [];
  const pagosHoy = armado.pagos_hoy || [];
  const gestHoy = armado.gestiones_hoy || [];
  let cobrados = 0;
  let noPago = 0;
  let pendientes = 0;
  for (const v of agenda) {
    const est = v.estado_visita || v.estado;
    if (est === 'cobrado' || est === 'cobrado_admin') cobrados += 1;
    else if (est === 'no_pago') noPago += 1;
    else pendientes += 1;
  }
  console.log('\n=== AGENDA Cobrador 2 ===');
  console.log('Visitas agenda:', agenda.length);
  console.log('Cobrados en agenda:', cobrados);
  console.log('No pago en agenda:', noPago);
  console.log('Pendientes:', pendientes);
  console.log('pagos_hoy backend:', pagosHoy.length);
  console.log('gestiones_hoy backend:', gestHoy.length);

  const idsPagosAgenda = new Set(pagosHoy.map((p) => p.prestamo_id));
  const idsGestAgenda = new Set(gestHoy.map((g) => g.prestamo_id));
  const cobradosAgendaPrestamos = agenda
    .filter((v) => v.estado_visita === 'cobrado' || v.estado_visita === 'cobrado_admin')
    .map((v) => v.prestamo_id);
  const sinPagoNube = cobradosAgendaPrestamos.filter((id) => !idsPagosAgenda.has(id));
  if (sinPagoNube.length) {
    console.log('\nCobrados en agenda SIN pago en nube:', sinPagoNube.length);
    for (const pid of sinPagoNube.slice(0, 5)) {
      const v = agenda.find((a) => a.prestamo_id === pid);
      console.log(' ', v?.nombre_completo, pid);
    }
  }

  const liq = pagos.filter((p) => Number(p.monto_pagado) > 2000);
  console.log('\nCobros > C$2000 (liquidaciones):', liq.length);
  liq.forEach((p) => console.log(' ', p.nombre_completo, Number(p.monto_pagado).toFixed(2)));

  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

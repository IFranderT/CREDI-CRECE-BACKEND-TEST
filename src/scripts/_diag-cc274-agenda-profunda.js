/**
 * Diagnóstico profundo CC-274: qué devolvería la agenda servidor tras sync limpio.
 *   node src/scripts/_diag-cc274-agenda-profunda.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');
const { buildAgendaCobrador } = require('../utils/agendaCobrador');
const { fechaCalendarioISO } = require('../utils/diasCobro');
const { rangoDiaLocal } = require('../utils/fechasSql');

(async () => {
  const hoy = fechaCalendarioISO();
  const cob = 'COB-mq879bqw'; // Acner/Vielka ruta Eva
  const { inicio, fin } = rangoDiaLocal(hoy);

  console.log('=== hoy', hoy, 'cobrador', cob);

  // 1) Prestamos crudos
  const prestamos = await query(
    `SELECT id, cliente_id, estado, ROUND(saldo_pendiente,2) saldo,
            ROUND(cuota_semanal_base,2) cuota, dias_de_cobro,
            DATE_FORMAT(fecha_desembolso,'%Y-%m-%d') desembolso,
            ROUND(monto_total_pagar,2) total
     FROM Prestamos WHERE cliente_id='CC-274' AND (deleted_at IS NULL OR deleted_at='')`
  );
  console.log('\n1) Prestamos nube', prestamos);

  // 2) Pagos hoy del cliente
  const pagos = await query(
    `SELECT pg.id, pg.prestamo_id, ROUND(pg.monto_pagado,2) monto,
            DATE_FORMAT(pg.fecha_pago,'%Y-%m-%d %H:%i') fecha,
            pg.tipo_cobro, pg.cobrador_id, pg.operador_id,
            COALESCE(pg.registrado_por_admin,0) admin,
            p.estado, ROUND(p.saldo_pendiente,2) saldo_p
     FROM Pagos pg
     JOIN Prestamos p ON p.id=pg.prestamo_id
     WHERE p.cliente_id='CC-274'
       AND pg.fecha_pago>=? AND pg.fecha_pago<?
       AND (pg.deleted_at IS NULL OR pg.deleted_at='')`,
    [inicio, fin]
  );
  console.log('\n2) Pagos hoy', pagos);

  // 3) Agenda servidor completa filtrada CC-274
  const agendaRes = await buildAgendaCobrador(query, cob, hoy);
  const agenda = agendaRes.agenda || [];
  const deElla = agenda.filter(
    (v) => v.cliente_id === 'CC-274' || String(v.nombre_completo || '').toLowerCase().includes('eva del carmen')
  );
  console.log('\n3) Items agenda servidor para Eva:', deElla.length);
  console.log(
    JSON.stringify(
      deElla.map((v) => ({
        prestamo_id: v.prestamo_id,
        tipo_visita: v.tipo_visita,
        estado_visita: v.estado_visita,
        saldo_pendiente: v.saldo_pendiente,
        monto_programado: v.monto_programado,
        monto_cobrado: v.monto_cobrado,
        toca_hoy: v.toca_hoy,
        adicional_dia: v.adicional_dia,
        fuera_de_dia: v.fuera_de_dia,
        etiqueta: v.etiqueta_visita,
        fecha_evento: v.fecha_evento,
        dias_de_cobro: v.dias_de_cobro,
        fecha_desembolso: v.fecha_desembolso,
      })),
      null,
      2
    )
  );

  // 4) Simular lógica local obtenerParadasRutaHoy con datos nube
  const clientes = await query(
    `SELECT DISTINCT c.id AS cliente_id, c.nombre_completo, c.telefono, c.direccion, c.cedula,
            COALESCE(rc.orden_visita,999) AS orden_visita
     FROM Clientes c
     INNER JOIN Ruta_Clientes rc ON c.id=rc.cliente_id
     INNER JOIN Rutas r ON rc.ruta_id=r.id AND r.cobrador_id=? AND r.activa=1
     WHERE c.id='CC-274'`,
    [cob]
  );
  console.log('\n4) En ruta cobrador?', clientes);

  const activos = await query(
    `SELECT * FROM Prestamos WHERE cliente_id='CC-274' AND estado='Activo' AND (deleted_at IS NULL OR deleted_at='')`
  );
  console.log('Activos (debería 0):', activos.length, activos.map((p) => ({ id: p.id, saldo: p.saldo_pendiente })));

  // Pagos hoy que entrarían al 2º loop (como queries.js)
  const pagosRows = await query(
    `SELECT pg.id AS pago_id, pg.monto_pagado, pg.fecha_pago, pg.prestamo_id,
            COALESCE(pg.registrado_por_admin,0) AS registrado_por_admin,
            pg.tipo_cobro,
            p.cliente_id, p.saldo_pendiente, p.cuota_semanal_base, p.dias_de_cobro,
            p.monto_total_pagar, p.estado, p.fecha_desembolso, p.plazo_semanas
     FROM Pagos pg
     JOIN Prestamos p ON pg.prestamo_id=p.id
     WHERE pg.fecha_pago>=? AND pg.fecha_pago<?
       AND (pg.deleted_at IS NULL OR pg.deleted_at='')
       AND (
         p.cliente_id='CC-274'
         OR pg.cobrador_id=?
         OR pg.operador_id=?
       )
     ORDER BY pg.fecha_pago DESC`,
    [inicio, fin, cob, cob]
  );
  const deEllaPagos = pagosRows.filter((p) => p.cliente_id === 'CC-274');
  console.log('\n5) Pagos que vería obtenerParadasRutaHoy para Eva:', deEllaPagos.length);
  console.log(
    JSON.stringify(
      deEllaPagos.map((p) => ({
        pago_id: p.pago_id,
        prestamo_id: p.prestamo_id,
        monto: p.monto_pagado,
        tipo_cobro: p.tipo_cobro,
        estado: p.estado,
        saldo: p.saldo_pendiente,
        dias: p.dias_de_cobro,
        desembolso: p.fecha_desembolso,
      })),
      null,
      2
    )
  );

  // 6) ¿Hay cuotas abiertas fantasmas?
  try {
    const cuotas = await query(
      `SELECT id, prestamo_id, estado, ROUND(monto,2) monto, fecha_programada
       FROM Cuotas WHERE prestamo_id IN (
         SELECT id FROM Prestamos WHERE cliente_id='CC-274'
       ) ORDER BY fecha_programada DESC LIMIT 20`
    );
    console.log('\n6) Cuotas', cuotas);
  } catch (e) {
    console.log('\n6) Cuotas error', e.message);
  }

  // 7) Sync payload shape: qué estado se mandaría en pull de préstamos
  const pullPrestamos = await query(
    `SELECT id, estado, ROUND(saldo_pendiente,2) saldo,
            DATE_FORMAT(fecha_desembolso,'%Y-%m-%d') desembolso
     FROM Prestamos WHERE cliente_id='CC-274'`
  );
  console.log('\n7) Tras wipe+pull, Prestamos locales serían:', pullPrestamos);

  // 8) ¿Visitas adicionales hoy?
  try {
    const va = await query(
      `SELECT * FROM Visitas_Adicionales_Dia
       WHERE (cliente_id='CC-274' OR prestamo_id IN (SELECT id FROM Prestamos WHERE cliente_id='CC-274'))
         AND fecha_dia=?`,
      [hoy]
    );
    console.log('\n8) Visitas adicionales', va);
  } catch (e) {
    console.log('\n8) Visitas_Adicionales_Dia', e.message);
  }

  // 9) Contar cuántas tarjetas “simuladas” saldrían solo con lógica local limpia
  const paradasSim = [];
  const prestamosEnAgenda = new Set();
  for (const p of activos) {
    prestamosEnAgenda.add(p.id);
    paradasSim.push({ origen: 'activo', prestamo_id: p.id, saldo: p.saldo_pendiente, estado: p.estado });
  }
  for (const pg of deEllaPagos) {
    if (prestamosEnAgenda.has(pg.prestamo_id)) {
      paradasSim.push({
        origen: 'activo+pago (misma tarjeta)',
        prestamo_id: pg.prestamo_id,
        saldo: pg.saldo_pendiente,
        tipo: pg.tipo_cobro,
      });
      continue;
    }
    prestamosEnAgenda.add(pg.prestamo_id);
    paradasSim.push({
      origen: 'pago_solo (loop2)',
      prestamo_id: pg.prestamo_id,
      saldo: pg.saldo_pendiente,
      monto: pg.monto_pagado,
      tipo: pg.tipo_cobro,
      estado: pg.estado,
    });
  }
  console.log('\n9) Simulación paradas locales limpia:', paradasSim.length, paradasSim);

  // 10) ¿El snapshot/agenda servidor trae algo distinto al local?
  console.log('\n10) Diferencia agenda servidor vs sim local:');
  console.log('  servidor items', deElla.length);
  console.log('  local limpio esperable', paradasSim.filter((p) => p.origen !== 'activo+pago (misma tarjeta)').length);

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});

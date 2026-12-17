/**
 * Simula exactamente GET ruta-diaria: qué agenda y prestamos baja el cobrador para Eva.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');
const { fechaCalendarioISO, debeIncluirEnAgenda, montoVisitaHoy, diaCobroHoy } = require('../utils/diasCobro');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { capMontoAlSaldo } = require('../utils/cobroMontos');

(async () => {
  const cobradorId = 'COB-mq879bqw';
  const hoy = fechaCalendarioISO();
  const { inicio: diaIni, fin: diaFin } = rangoDiaLocal(hoy);
  const hoyDia = diaCobroHoy();

  const clientes = await query(
    `SELECT DISTINCT c.*, rc.ruta_id, rc.orden_visita
     FROM Clientes c
     INNER JOIN Ruta_Clientes rc ON c.id = rc.cliente_id
     INNER JOIN Rutas r ON rc.ruta_id = r.id AND r.cobrador_id = ? AND r.activa = 1
     WHERE c.deleted_at IS NULL AND c.cobrador_id = ? AND c.id = 'CC-274'`,
    [cobradorId, cobradorId]
  );

  const clienteIds = clientes.map((c) => c.id);
  const ph2 = clienteIds.map(() => '?').join(',');

  const activosRows = await query(
    `SELECT * FROM Prestamos WHERE cliente_id IN (${ph2}) AND estado = 'Activo' AND deleted_at IS NULL
     ORDER BY fecha_desembolso DESC`,
    clienteIds
  );
  let prestamos = [...activosRows];

  const pagos_hoy = await query(
    `SELECT pg.*, p.cliente_id,
            COALESCE(pg.registrado_por_admin, 0) AS registrado_por_admin
     FROM Pagos pg
     INNER JOIN Prestamos p ON pg.prestamo_id = p.id
     WHERE pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND pg.deleted_at IS NULL
       AND p.cliente_id IN (${ph2})`,
    [diaIni, diaFin, ...clienteIds]
  );

  const prestamoPorId = new Map(prestamos.map((p) => [p.id, p]));
  const prestamoIdsPagos = [
    ...new Set(pagos_hoy.map((pg) => pg.prestamo_id).filter((id) => id && !prestamoPorId.has(id))),
  ];
  if (prestamoIdsPagos.length) {
    const phP = prestamoIdsPagos.map(() => '?').join(',');
    const extraPrestamos = await query(
      `SELECT * FROM Prestamos WHERE id IN (${phP}) AND deleted_at IS NULL`,
      prestamoIdsPagos
    );
    for (const p of extraPrestamos) {
      prestamoPorId.set(p.id, p);
      prestamos.push(p);
    }
  }

  const agenda = [];
  const prestamosEnAgenda = new Set();
  const pagoPorPrestamo = new Map(pagos_hoy.map((pg) => [pg.prestamo_id, pg]));

  const pushAgendaItem = (c, p, extra = {}) => {
    if (!p?.id || prestamosEnAgenda.has(p.id)) return;
    prestamosEnAgenda.add(p.id);
    const montoDia = capMontoAlSaldo(
      montoVisitaHoy(p.cuota_semanal_base, p.dias_de_cobro),
      p.saldo_pendiente
    );
    const tocaHoy = extra.toca_hoy != null ? !!extra.toca_hoy : debeIncluirEnAgenda(hoy, p);
    agenda.push({
      prestamo_id: p.id,
      cliente_id: c.id,
      nombre: c.nombre_completo,
      saldo_pendiente: Number(p.saldo_pendiente),
      estado_prestamo: p.estado,
      monto_programado: extra.monto_programado ?? montoDia,
      tipo_visita: extra.tipo_visita || 'activo',
      estado_visita:
        extra.estado_visita ??
        (pagoPorPrestamo.has(p.id) ? 'cobrado' : 'pendiente'),
      toca_hoy: tocaHoy,
      dias_de_cobro: p.dias_de_cobro,
    });
  };

  for (const c of clientes) {
    const p = prestamos.find((x) => x.cliente_id === c.id && x.estado === 'Activo');
    if (p) {
      pushAgendaItem(c, p, { toca_hoy: debeIncluirEnAgenda(hoy, p) });
    }
    for (const pg of pagos_hoy.filter((x) => x.cliente_id === c.id)) {
      if (prestamosEnAgenda.has(pg.prestamo_id)) continue;
      const pr = prestamoPorId.get(pg.prestamo_id);
      if (!pr) continue;
      const esLiq = pr.estado === 'Pagado' || Number(pr.saldo_pendiente || 0) <= 0;
      pushAgendaItem(c, pr, {
        monto_programado: Number(pg.monto_pagado),
        tipo_visita: esLiq ? 'liquidado' : 'cobrado',
        estado_visita: 'cobrado',
        toca_hoy: true,
      });
    }
  }

  console.log(
    JSON.stringify(
      {
        hoy,
        hoyDia,
        clientes: clientes.length,
        prestamos_en_payload: prestamos.map((p) => ({
          id: p.id,
          estado: p.estado,
          saldo: Number(p.saldo_pendiente),
        })),
        pagos_hoy: pagos_hoy.map((p) => ({
          id: p.id,
          prestamo_id: p.prestamo_id,
          monto: Number(p.monto_pagado),
          tipo: p.tipo_cobro,
        })),
        agenda,
        conclusion:
          agenda.length === 1
            ? 'OK nube: 1 sola tarjeta liquidado. El Pendiente+2000 NO viene de la nube limpia.'
            : agenda.length === 0
              ? 'Agenda vacía para Eva'
              : `Agenda tiene ${agenda.length} items — aquí está el duplicado en servidor`,
      },
      null,
      2
    )
  );

  // ¿Hay otro cliente misma cédula / nombre?
  const dup = await query(
    `SELECT id, nombre_completo, cedula, cobrador_id FROM Clientes
     WHERE deleted_at IS NULL AND (
       REPLACE(REPLACE(cedula,'-',''),' ','') LIKE '%1611502600005%'
       OR nombre_completo LIKE '%Eva del Carmen Espinoza%'
     )`
  );
  console.log('\nClientes duplicados por nombre/cédula:', dup);

  // Historial: ¿saldo 2000 quedó en algún lado?
  const hist = await query(
    `SELECT id, estado, ROUND(saldo_pendiente,2) saldo,
            DATE_FORMAT(fecha_desembolso,'%Y-%m-%d') desembolso,
            updated_at
     FROM Prestamos WHERE cliente_id='CC-274'`
  ).catch(() => null);
  if (hist) console.log('\nPrestamos (con updated_at si existe):', hist);
  else {
    const cols = await query(`SHOW COLUMNS FROM Prestamos`);
    console.log(
      '\nCols Prestamos sample:',
      cols.map((c) => c.Field).filter((f) => /update|saldo|estado|fecha/i.test(f))
    );
  }

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});

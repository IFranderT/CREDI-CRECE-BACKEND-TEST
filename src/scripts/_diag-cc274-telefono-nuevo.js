/**
 * Qué recibe un teléfono NUEVO al descargar ruta (payload exacto CC-274).
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');
const {
  fechaCalendarioISO,
  debeIncluirEnAgenda,
  montoVisitaHoy,
  diaCobroHoy,
} = require('../utils/diasCobro');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { capMontoAlSaldo } = require('../utils/cobroMontos');
const { enriquecerPrestamosConRenovacion } = require('../utils/enriquecerRenovacionPrestamo');

(async () => {
  const cobradorId = 'COB-mq879bqw';
  const hoy = fechaCalendarioISO();
  const { inicio: diaIni, fin: diaFin } = rangoDiaLocal(hoy);
  const hoyDia = diaCobroHoy();

  const clientesAll = await query(
    `SELECT DISTINCT c.*, rc.ruta_id, rc.orden_visita
     FROM Clientes c
     INNER JOIN Ruta_Clientes rc ON c.id = rc.cliente_id
     INNER JOIN Rutas r ON rc.ruta_id = r.id AND r.cobrador_id = ? AND r.activa = 1
     WHERE c.deleted_at IS NULL AND c.cobrador_id = ?
     ORDER BY rc.orden_visita ASC, c.id`,
    [cobradorId, cobradorId]
  );
  const clienteIds = clientesAll.map((c) => c.id);
  const ph2 = clienteIds.map(() => '?').join(',');

  const activosRows = await query(
    `SELECT * FROM Prestamos WHERE cliente_id IN (${ph2}) AND estado = 'Activo' AND deleted_at IS NULL
     ORDER BY fecha_desembolso DESC`,
    clienteIds
  );
  const activoPorCliente = new Map();
  for (const p of activosRows) {
    if (!activoPorCliente.has(p.cliente_id)) activoPorCliente.set(p.cliente_id, p);
  }
  let prestamos = [...activoPorCliente.values()];
  prestamos = await enriquecerPrestamosConRenovacion(query, prestamos);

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
      if (!prestamos.some((x) => x.id === p.id)) prestamos.push(p);
    }
  }

  const agenda = [];
  const prestamosEnAgenda = new Set();
  const pagoPorPrestamo = new Map(pagos_hoy.map((pg) => [pg.prestamo_id, pg]));

  const pushAgendaItem = (c, p, extra = {}) => {
    if (!p?.id || prestamosEnAgenda.has(p.id)) {
      console.log('SKIP push', p?.id, 'already?', prestamosEnAgenda.has(p?.id), extra.tipo_visita);
      return;
    }
    prestamosEnAgenda.add(p.id);
    const montoDia = capMontoAlSaldo(
      montoVisitaHoy(p.cuota_semanal_base, p.dias_de_cobro),
      p.saldo_pendiente
    );
    const tocaHoy = extra.toca_hoy != null ? !!extra.toca_hoy : debeIncluirEnAgenda(hoy, p);
    const pg = pagoPorPrestamo.get(p.id);
    agenda.push({
      prestamo_id: p.id,
      cliente_id: c.id,
      nombre_completo: c.nombre_completo,
      cedula: c.cedula,
      saldo_pendiente: Number(p.saldo_pendiente),
      estado_prestamo: p.estado,
      monto_programado: extra.monto_programado ?? montoDia,
      monto_pagado: extra.monto_pagado ?? (pg ? Number(pg.monto_pagado) : 0),
      tipo_visita: extra.tipo_visita || 'activo',
      estado_visita:
        extra.estado_visita ??
        (pg ? (Number(pg.registrado_por_admin) === 1 ? 'cobrado_admin' : 'cobrado') : 'pendiente'),
      toca_hoy: tocaHoy,
      fuera_de_dia: !tocaHoy,
      dias_de_cobro: p.dias_de_cobro,
      fecha_desembolso: p.fecha_desembolso,
      plazo_semanas: p.plazo_semanas,
      fecha_evento: pg?.fecha_pago || null,
      etiqueta_visita: extra.etiqueta_visita || null,
    });
  };

  for (const c of clientesAll) {
    if (c.id !== 'CC-274') continue;
    const p = prestamos.find((x) => x.cliente_id === c.id && x.estado === 'Activo');
    console.log('CC-274 Activo en payload?', !!p, p && { id: p.id, saldo: p.saldo_pendiente });
    if (p) {
      pushAgendaItem(c, p, {
        toca_hoy: debeIncluirEnAgenda(hoy, p),
        etiqueta_visita: debeIncluirEnAgenda(hoy, p) ? null : 'Fuera de día',
      });
    }
    const pagosCliente = pagos_hoy.filter((pg) => pg.cliente_id === c.id);
    console.log('CC-274 pagos en payload', pagosCliente.length);
    for (const pg of pagosCliente) {
      if (prestamosEnAgenda.has(pg.prestamo_id)) continue;
      const pr = prestamoPorId.get(pg.prestamo_id);
      console.log('pago→prestamo', {
        pago: pg.id,
        prestamo: pg.prestamo_id,
        found: !!pr,
        estado: pr?.estado,
        saldo: pr?.saldo_pendiente,
        tipo_cobro: pg.tipo_cobro,
      });
      if (!pr) continue;
      const esLiq = pr.estado === 'Pagado' || Number(pr.saldo_pendiente || 0) <= 0;
      pushAgendaItem(c, pr, {
        monto_programado: Number(pg.monto_pagado),
        monto_pagado: Number(pg.monto_pagado),
        tipo_visita: esLiq ? 'liquidado' : 'cobrado',
        estado_visita: Number(pg.registrado_por_admin) === 1 ? 'cobrado_admin' : 'cobrado',
        etiqueta_visita: esLiq ? 'Liquidación' : null,
        toca_hoy: true,
      });
    }
  }

  const evaPrestamos = prestamos.filter((p) => p.cliente_id === 'CC-274');
  const evaAgenda = agenda.filter((a) => a.cliente_id === 'CC-274');
  const evaPagos = pagos_hoy.filter((p) => p.cliente_id === 'CC-274');

  console.log(
    JSON.stringify(
      {
        hoy,
        hoyDia,
        eva_en_prestamos_payload: evaPrestamos.map((p) => ({
          id: p.id,
          estado: p.estado,
          saldo: Number(p.saldo_pendiente),
          desembolso: p.fecha_desembolso,
          dias: p.dias_de_cobro,
        })),
        eva_pagos: evaPagos.map((p) => ({
          id: p.id,
          prestamo_id: p.prestamo_id,
          monto: Number(p.monto_pagado),
          tipo: p.tipo_cobro,
        })),
        eva_agenda: evaAgenda,
        cuantas_tarjetas_baja_el_telefono: evaAgenda.length,
      },
      null,
      2
    )
  );

  // Simular lógica LOCAL del app tras upsert (solo lo del payload)
  const localPrestamos = evaPrestamos.map((p) => ({ ...p }));
  const localActivos = localPrestamos.filter((p) => p.estado === 'Activo');
  const localParadas = [];
  const enAg = new Set();
  for (const prestamo of localActivos) {
    enAg.add(prestamo.id);
    const pg = evaPagos.find((x) => x.prestamo_id === prestamo.id);
    localParadas.push({
      origen: 'activo',
      prestamo_id: prestamo.id,
      saldo: Number(prestamo.saldo_pendiente),
      tipo: pg ? (pg.tipo_cobro === 'liquidacion' ? 'liquidado' : 'cobrado') : 'pendiente',
    });
  }
  for (const pg of evaPagos) {
    if (enAg.has(pg.prestamo_id)) continue;
    const pr = localPrestamos.find((p) => p.id === pg.prestamo_id) || prestamoPorId.get(pg.prestamo_id);
    localParadas.push({
      origen: 'pago_loop',
      prestamo_id: pg.prestamo_id,
      saldo: Number(pr?.saldo_pendiente),
      monto: Number(pg.monto_pagado),
      tipo: pg.tipo_cobro,
      estado_pr: pr?.estado,
    });
  }
  console.log('\nParadas locales esperadas tras sync limpio:', localParadas);

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});

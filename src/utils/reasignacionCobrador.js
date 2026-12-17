const { rangoDiaLocal, whereCierreCalendarioDia } = require('./fechasSql');
const { hoyISO } = require('./zonaHoraria');
const { fechaCalendarioISO } = require('./diasCobro');

/**
 * Impide reasignar cobrador si el día sigue abierto y el cobrador anterior
 * ya registró cobro o "no pago" hoy para ese cliente.
 *
 * @param {Function} runQuery - debe devolver filas (array), p.ej. query o async (s,p)=> (await conn.execute(s,p))[0]
 * @param {{ clienteId: string, cobradorAnteriorId: string|null, cobradorNuevoId: string|null|undefined, fecha?: string }} opts
 */
async function validarReasignacionCobrador(runQuery, opts) {
  const clienteId = opts.clienteId;
  const prev = opts.cobradorAnteriorId || null;
  const next = opts.cobradorNuevoId === undefined ? null : opts.cobradorNuevoId;

  if (!clienteId || !prev || prev === next) {
    return { ok: true };
  }

  const hoy = opts.fecha || fechaCalendarioISO() || hoyISO();
  const { inicio, fin } = rangoDiaLocal(hoy);

  const gestiones = await runQuery(
    `SELECT g.id, g.motivo, g.fecha_gestion
     FROM Gestiones_No_Pago g
     INNER JOIN Prestamos p ON p.id = g.prestamo_id
     WHERE p.cliente_id = ?
       AND g.deleted_at IS NULL
       AND g.fecha_gestion >= ? AND g.fecha_gestion < ?
       AND (g.cobrador_id = ? OR g.operador_id = ?)
     LIMIT 5`,
    [clienteId, inicio, fin, prev, prev]
  );

  const pagos = await runQuery(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago
     FROM Pagos pg
     INNER JOIN Prestamos p ON p.id = pg.prestamo_id
     WHERE p.cliente_id = ?
       AND pg.deleted_at IS NULL
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND (pg.cobrador_id = ? OR pg.operador_id = ?)
     LIMIT 5`,
    [clienteId, inicio, fin, prev, prev]
  );

  if ((!gestiones || !gestiones.length) && (!pagos || !pagos.length)) {
    return { ok: true };
  }

  const cierres = await runQuery(
    `SELECT id FROM Cierre_Caja
     WHERE cobrador_id = ?
       AND deleted_at IS NULL
       AND ${whereCierreCalendarioDia('fecha_cierre')}
     LIMIT 1`,
    [prev, hoy]
  );

  if (cierres && cierres.length) {
    return { ok: true };
  }

  const cob = await runQuery(`SELECT nombre_completo FROM Usuarios WHERE id = ? LIMIT 1`, [prev]);
  const nombrePrev = cob?.[0]?.nombre_completo || 'el cobrador anterior';
  const detalle =
    gestiones && gestiones.length
      ? `no pago (${gestiones[0].motivo || 'sin motivo'})`
      : `cobro de C$ ${Number(pagos[0].monto_pagado || 0).toFixed(2)}`;

  return {
    ok: false,
    status: 409,
    code: 'REASIGNACION_BLOQUEADA_GESTION_DIA',
    message:
      `No se puede cambiar de cobrador: ${nombrePrev} ya registró ${detalle} hoy ` +
      `y su día sigue abierto. Espere a que cierre caja, o reasigne mañana.`,
  };
}

module.exports = { validarReasignacionCobrador };

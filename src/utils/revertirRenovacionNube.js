/**
 * Revierte una renovación mal aplicada:
 * - Soft-delete del préstamo nuevo (y prórrogas / log)
 * - Anula el pago tipo renovación del crédito viejo
 * - Reactiva el crédito anterior y recalcula saldo
 *
 * Solo si el crédito nuevo no tiene cobros posteriores.
 */
const { recalcularSaldoPrestamoDesdePagos } = require('./registrarPagoNube');
const { recalcularCierresCajaSiExisten } = require('./recalcularCierreCaja');

const money = (n) => Number(Number(n || 0).toFixed(2));

/**
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {{ prestamo_nuevo_id: string, motivo?: string, operador_id?: string, forzar?: boolean }} opts
 */
async function revertirRenovacionEnNube(conn, opts) {
  const prestamoNuevoId = String(opts.prestamo_nuevo_id || '').trim();
  const motivo = String(opts.motivo || '').trim().slice(0, 500);
  const operadorId = opts.operador_id || null;
  if (!prestamoNuevoId) {
    const err = new Error('Falta prestamo_nuevo_id.');
    err.status = 400;
    throw err;
  }

  const [nuevoRows] = await conn.execute(
    `SELECT p.*, c.nombre_completo AS cliente_nombre, c.cobrador_id AS cliente_cobrador_id
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.id = ? AND p.deleted_at IS NULL
     LIMIT 1`,
    [prestamoNuevoId]
  );
  if (!nuevoRows.length) {
    const err = new Error('Préstamo de renovación no encontrado.');
    err.status = 404;
    throw err;
  }
  const nuevo = nuevoRows[0];
  const previaId = nuevo.renovacion_previa_id;
  if (!previaId) {
    const err = new Error('Este crédito no es una renovación (sin renovacion_previa_id).');
    err.status = 400;
    throw err;
  }
  if (String(nuevo.estado) !== 'Activo') {
    const err = new Error(
      `Solo se puede revertir si el crédito nuevo está Activo (estado actual: ${nuevo.estado}).`
    );
    err.status = 400;
    throw err;
  }

  const [pagosNuevo] = await conn.execute(
    `SELECT id, monto_pagado, fecha_pago, tipo_cobro
     FROM Pagos
     WHERE prestamo_id = ? AND deleted_at IS NULL
     ORDER BY fecha_pago ASC, id ASC`,
    [prestamoNuevoId]
  );
  if (pagosNuevo.length && !opts.forzar) {
    const err = new Error(
      `No se puede revertir: el crédito nuevo ya tiene ${pagosNuevo.length} cobro(s). Anule esos abonos primero o contacte soporte.`
    );
    err.status = 409;
    err.data = { pagos_nuevo: pagosNuevo };
    throw err;
  }

  const [antRows] = await conn.execute(
    `SELECT * FROM Prestamos WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [previaId]
  );
  if (!antRows.length) {
    const err = new Error('No se encontró el crédito anterior de la renovación.');
    err.status = 404;
    throw err;
  }
  const anterior = antRows[0];

  // Otro activo distinto del nuevo bloquearía reactivar el viejo
  const [otroActivo] = await conn.execute(
    `SELECT id FROM Prestamos
     WHERE cliente_id = ? AND estado = 'Activo' AND deleted_at IS NULL
       AND id NOT IN (?, ?)
     LIMIT 1`,
    [nuevo.cliente_id, prestamoNuevoId, previaId]
  );
  if (otroActivo.length) {
    const err = new Error(
      'El cliente tiene otro crédito activo distinto de esta renovación. Revise la cartera antes de revertir.'
    );
    err.status = 409;
    throw err;
  }

  const [logs] = await conn.execute(
    `SELECT * FROM Renovaciones_Log
     WHERE prestamo_nuevo_id = ? AND (deleted_at IS NULL OR deleted_at = '')
     ORDER BY fecha_renovacion DESC LIMIT 5`,
    [prestamoNuevoId]
  );
  const log = logs[0] || null;
  const saldoEsperado = log ? money(log.saldo_pendiente_anterior) : null;

  const [pagosRenov] = await conn.execute(
    `SELECT id, monto_pagado, fecha_pago, cobrador_id, tipo_cobro
     FROM Pagos
     WHERE prestamo_id = ? AND deleted_at IS NULL
       AND (tipo_cobro = 'renovacion' OR LOWER(COALESCE(tipo_cobro,'')) = 'renovacion')
     ORDER BY fecha_pago DESC, id DESC`,
    [previaId]
  );

  let pagoCierre = null;
  if (pagosRenov.length) {
    if (saldoEsperado != null) {
      pagoCierre =
        pagosRenov.find((p) => Math.abs(money(p.monto_pagado) - saldoEsperado) <= 0.51) ||
        pagosRenov[0];
    } else {
      pagoCierre = pagosRenov[0];
    }
  } else if (saldoEsperado != null && saldoEsperado > 0.009) {
    // Compat: renovación antigua sin tipo_cobro
    const [candidatos] = await conn.execute(
      `SELECT id, monto_pagado, fecha_pago, cobrador_id, tipo_cobro
       FROM Pagos
       WHERE prestamo_id = ? AND deleted_at IS NULL
         AND ABS(monto_pagado - ?) <= 0.51
       ORDER BY fecha_pago DESC, id DESC
       LIMIT 3`,
      [previaId, saldoEsperado]
    );
    pagoCierre = candidatos[0] || null;
  }

  // Soft-delete prórrogas del nuevo
  try {
    await conn.execute(
      `UPDATE Historial_Prorrogas SET deleted_at = NOW(), is_synced = 1
       WHERE prestamo_id = ? AND (deleted_at IS NULL OR deleted_at = '')`,
      [prestamoNuevoId]
    );
  } catch (_) {
    /* tabla puede no existir en entornos viejos */
  }

  // Soft-delete log
  if (logs.length) {
    for (const l of logs) {
      await conn.execute(
        `UPDATE Renovaciones_Log SET deleted_at = NOW() WHERE id = ?`,
        [l.id]
      ).catch(async () => {
        await conn.execute(`UPDATE Renovaciones_Log SET deleted_at = NOW() WHERE id = ?`, [l.id]);
      });
    }
  } else {
    await conn.execute(
      `UPDATE Renovaciones_Log SET deleted_at = NOW()
       WHERE prestamo_nuevo_id = ? OR (prestamo_anterior_id = ? AND prestamo_nuevo_id = ?)`,
      [prestamoNuevoId, previaId, prestamoNuevoId]
    ).catch(() => {});
  }

  // Soft-delete crédito nuevo
  await conn.execute(
    `UPDATE Prestamos
     SET deleted_at = NOW(), estado = 'Pagado', saldo_pendiente = 0,
         is_synced = 1, updated_at = NOW()
     WHERE id = ?`,
    [prestamoNuevoId]
  );

  // Anular pago de cierre por renovación
  const fechasCierre = [];
  const cobradoresCierre = new Set();
  if (pagoCierre) {
    await conn.execute(
      `UPDATE Pagos
       SET deleted_at = NOW(), updated_at = NOW(), is_synced = 1, editado_por_admin_at = NOW()
       WHERE id = ?`,
      [pagoCierre.id]
    );
    if (pagoCierre.fecha_pago) fechasCierre.push(pagoCierre.fecha_pago);
    if (pagoCierre.cobrador_id) cobradoresCierre.add(pagoCierre.cobrador_id);
  }

  // Reactivar crédito anterior + recalcular saldo
  await conn.execute(
    `UPDATE Prestamos SET estado = 'Activo', is_synced = 1, updated_at = NOW() WHERE id = ?`,
    [previaId]
  );
  const saldoRestaurado = await recalcularSaldoPrestamoDesdePagos(conn, previaId);

  // Recalcular cierres afectados
  let cierres = [];
  for (const cobId of cobradoresCierre) {
    const part = await recalcularCierresCajaSiExisten(conn, cobId, fechasCierre);
    cierres = cierres.concat(part || []);
  }

  return {
    ok: true,
    motivo: motivo || null,
    operador_id: operadorId,
    cliente_id: nuevo.cliente_id,
    cliente_nombre: nuevo.cliente_nombre,
    cobrador_id: nuevo.cliente_cobrador_id || anterior.cobrador_registro_id || null,
    prestamo_nuevo_id: prestamoNuevoId,
    prestamo_anterior_id: previaId,
    pago_renovacion_anulado: pagoCierre
      ? { id: pagoCierre.id, monto: money(pagoCierre.monto_pagado), fecha: pagoCierre.fecha_pago }
      : null,
    saldo_anterior_restaurado: money(saldoRestaurado),
    renovacion_log_ids: logs.map((l) => l.id),
    recibo_anulado: nuevo.numero_recibo_fisico || null,
    cierres_recalculados: (cierres || []).filter((c) => !c.sin_cambio),
  };
}

module.exports = { revertirRenovacionEnNube };

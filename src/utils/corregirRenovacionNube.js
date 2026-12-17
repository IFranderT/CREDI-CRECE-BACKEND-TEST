/**
 * Corrige monto / plazo / tasa / recibo de una renovación ya aplicada
 * (sin deshacer el cierre del crédito anterior).
 *
 * Importante: NO borra Historial_Prorrogas al corregir monto.
 * En este sistema, tras renovar con prórroga, Prestamos.plazo_semanas ya incluye
 * base+prórroga (aplicarProrrogaEnNube suma semanas); el historial es la auditoría del +N.
 */
const { calcularCuotaYDistribucion } = require('./finanzasNube');
const { recalcularSaldoPrestamoDesdePagos } = require('./registrarPagoNube');

const money = (n) => Number(Number(n || 0).toFixed(2));

function parseDias(val) {
  if (Array.isArray(val)) return val.filter(Boolean);
  if (typeof val === 'string') {
    try {
      const p = JSON.parse(val);
      return Array.isArray(p) && p.length ? p.filter(Boolean) : ['LUNES'];
    } catch {
      return ['LUNES'];
    }
  }
  return ['LUNES'];
}

/**
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {{
 *   prestamo_nuevo_id: string,
 *   monto_desembolsado?: number,
 *   plazo_semanas?: number,
 *   tasa_mensual?: number,
 *   numero_recibo_fisico?: string|null,
 *   dias_de_cobro?: string[],
 *   motivo?: string,
 *   operador_id?: string,
 * }} opts
 */
async function corregirRenovacionEnNube(conn, opts) {
  const prestamoNuevoId = String(opts.prestamo_nuevo_id || '').trim();
  if (!prestamoNuevoId) {
    const err = new Error('Falta prestamo_nuevo_id.');
    err.status = 400;
    throw err;
  }

  const [rows] = await conn.execute(
    `SELECT p.*, c.nombre_completo AS cliente_nombre, c.cobrador_id AS cliente_cobrador_id
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.id = ? AND p.deleted_at IS NULL
     LIMIT 1`,
    [prestamoNuevoId]
  );
  if (!rows.length) {
    const err = new Error('Préstamo de renovación no encontrado.');
    err.status = 404;
    throw err;
  }
  const p = rows[0];
  if (!p.renovacion_previa_id) {
    const err = new Error('Este crédito no es una renovación.');
    err.status = 400;
    throw err;
  }
  if (String(p.estado) !== 'Activo') {
    const err = new Error(`Solo se corrigen renovaciones activas (estado: ${p.estado}).`);
    err.status = 400;
    throw err;
  }

  let prorroga = 0;
  let prorrogaRows = [];
  try {
    const [pr] = await conn.execute(
      `SELECT id, semanas_extra, comentario, deleted_at
       FROM Historial_Prorrogas
       WHERE prestamo_id = ?
       ORDER BY fecha_prorroga DESC, id DESC`,
      [prestamoNuevoId]
    );
    prorrogaRows = pr || [];
    prorroga = prorrogaRows
      .filter((r) => !r.deleted_at)
      .reduce((s, r) => s + Math.max(0, Math.floor(Number(r.semanas_extra) || 0)), 0);
  } catch (_) {
    prorroga = 0;
  }

  // plazo_semanas en Prestamos YA incluye prórroga (renovacionNube + aplicarProrrogaEnNube).
  const plazoActual = Math.max(1, Math.floor(Number(p.plazo_semanas) || 1));
  const plazoBaseActual = Math.max(1, plazoActual - prorroga);
  const montoActual = money(p.monto_desembolsado);
  const diasActual = parseDias(opts.dias_de_cobro != null ? opts.dias_de_cobro : p.dias_de_cobro);

  const monto =
    opts.monto_desembolsado != null ? money(opts.monto_desembolsado) : montoActual;
  const plazoNuevo =
    opts.plazo_semanas != null
      ? Math.max(1, Math.floor(Number(opts.plazo_semanas)))
      : plazoActual;

  if (!(monto > 0)) {
    const err = new Error('Monto de renovación inválido.');
    err.status = 400;
    throw err;
  }

  let tasaMensual = opts.tasa_mensual;
  if (tasaMensual == null || tasaMensual === '') {
    const tasaGlobal = Number(p.tasa_interes_aplicada) || 0;
    const meses = plazoActual / 4;
    tasaMensual = meses > 0 ? tasaGlobal / meses : 0.1;
  }
  tasaMensual = Number(tasaMensual);
  if (tasaMensual > 1 && tasaMensual <= 100) tasaMensual = tasaMensual / 100;
  if (!(tasaMensual >= 0)) tasaMensual = 0.1;

  const calc = calcularCuotaYDistribucion(monto, plazoNuevo, diasActual, tasaMensual, {
    periodicidad: p.periodicidad,
  });

  const [pagadoRows] = await conn.execute(
    `SELECT COALESCE(SUM(monto_pagado), 0) AS total
     FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL`,
    [prestamoNuevoId]
  );
  const pagado = money(pagadoRows[0]?.total);
  if (pagado > calc.montoTotalPagar + 0.05) {
    const err = new Error(
      `No se puede bajar el total a ${money(calc.montoTotalPagar)}: ya hay cobros por ${pagado}.`
    );
    err.status = 409;
    throw err;
  }

  // Preservar Historial_Prorrogas siempre (auditoría 20+4).
  // Solo se actualiza la cuota registrada en el historial vigente.
  if (prorroga > 0) {
    try {
      await conn.execute(
        `UPDATE Historial_Prorrogas
         SET nueva_cuota_semanal = ?, saldo_anterior = ?, updated_at = NOW(), is_synced = 1
         WHERE prestamo_id = ? AND (deleted_at IS NULL OR deleted_at = '')`,
        [calc.cuotaSemanalBase, calc.montoTotalPagar, prestamoNuevoId]
      );
    } catch (_) {
      /* ignore */
    }
  }

  const recibo =
    opts.numero_recibo_fisico !== undefined
      ? opts.numero_recibo_fisico
        ? String(opts.numero_recibo_fisico).trim().slice(0, 40)
        : null
      : p.numero_recibo_fisico;

  const tasaPrestamo = Number(Number(calc.tasaInteresAplicada).toFixed(2));
  const diasJson = JSON.stringify(calc.diasDeCobro || diasActual);

  await conn.execute(
    `UPDATE Prestamos SET
       monto_desembolsado = ?,
       plazo_semanas = ?,
       tasa_interes_aplicada = ?,
       monto_total_pagar = ?,
       cuota_semanal_base = ?,
       dias_de_cobro = ?,
       periodicidad = ?,
       frecuencia_semana = ?,
       numero_recibo_fisico = ?,
       updated_at = NOW(),
       is_synced = 1
     WHERE id = ?`,
    [
      calc.montoDesembolso,
      plazoNuevo,
      tasaPrestamo,
      calc.montoTotalPagar,
      calc.cuotaSemanalBase,
      diasJson,
      calc.periodicidad || p.periodicidad || 'SEMANAL',
      calc.frecuenciaSemanal || 1,
      recibo,
      prestamoNuevoId,
    ]
  );

  const saldoNuevo = await recalcularSaldoPrestamoDesdePagos(conn, prestamoNuevoId);

  const [logs] = await conn.execute(
    `SELECT * FROM Renovaciones_Log
     WHERE prestamo_nuevo_id = ? AND (deleted_at IS NULL OR deleted_at = '')
     ORDER BY fecha_renovacion DESC LIMIT 1`,
    [prestamoNuevoId]
  );
  let efectivo = null;
  if (logs.length) {
    const log = logs[0];
    const saldoAnt = money(log.saldo_pendiente_anterior);
    efectivo = money(calc.montoDesembolso - saldoAnt);
    const tasaLog = Number(Math.min(9.9999, Math.max(0, calc.tasaInteresAplicada)).toFixed(4));
    await conn.execute(
      `UPDATE Renovaciones_Log SET
         nuevo_desembolso = ?,
         base_nominal = ?,
         tasa_aplicada = ?,
         monto_total_a_pagar = ?,
         cuota_semanal = ?,
         plazo_semanas = ?,
         efectivo_entregar = ?,
         updated_at = NOW(),
         is_synced = 1
       WHERE id = ?`,
      [
        calc.montoDesembolso,
        calc.montoDesembolso,
        tasaLog,
        calc.montoTotalPagar,
        calc.cuotaSemanalBase,
        plazoNuevo,
        efectivo,
        log.id,
      ]
    );
  }

  return {
    ok: true,
    motivo: opts.motivo ? String(opts.motivo).trim().slice(0, 500) : null,
    operador_id: opts.operador_id || null,
    cliente_id: p.cliente_id,
    cliente_nombre: p.cliente_nombre,
    cobrador_id: p.cliente_cobrador_id,
    prestamo_nuevo_id: prestamoNuevoId,
    prorroga_conservada: prorroga,
    plazo_base: Math.max(1, plazoNuevo - prorroga),
    antes: {
      monto_desembolsado: montoActual,
      plazo_semanas: plazoActual,
      plazo_base: plazoBaseActual,
      semanas_prorroga: prorroga,
      monto_total_pagar: money(p.monto_total_pagar),
      cuota_semanal_base: money(p.cuota_semanal_base),
      numero_recibo_fisico: p.numero_recibo_fisico,
    },
    despues: {
      monto_desembolsado: calc.montoDesembolso,
      plazo_semanas: plazoNuevo,
      plazo_base: Math.max(1, plazoNuevo - prorroga),
      semanas_prorroga: prorroga,
      tasa_interes_aplicada: tasaPrestamo,
      monto_total_pagar: calc.montoTotalPagar,
      cuota_semanal_base: calc.cuotaSemanalBase,
      saldo_pendiente: money(saldoNuevo),
      numero_recibo_fisico: recibo,
      efectivo_entregar: efectivo,
      pagado_acumulado: pagado,
    },
  };
}

module.exports = { corregirRenovacionEnNube };

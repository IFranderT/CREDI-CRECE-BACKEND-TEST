/**
 * Corrige un crédito NUEVO (sin renovacion_previa_id) activo y sin cobros:
 * monto, plazo base, prórroga, tasa, recibo, días de cobro, cobrador.
 * Reusa la lógica de interés base + prórroga (corregirPlazoProrrogaEnNube).
 */
const {
  calcularCuotaYDistribucion,
  parseTasaMensualInput,
  TASA_MENSUAL_DEFAULT,
} = require('./finanzasNube');
const { corregirPlazoProrrogaEnNube, parseDiasCobro } = require('./prorrogasNube');
const { resolverFrecuenciaCobro, TIPO_DIAS_MES } = require('./frecuenciaCobro');
const {
  sincronizarRutaClienteAsignado,
  quitarClienteDeRutaOperador,
  optimizarOrdenRuta,
} = require('./rutas');
const { validarReasignacionCobrador } = require('./reasignacionCobrador');

const money = (n) => Number(Number(n || 0).toFixed(2));

/**
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {{
 *   prestamo_id: string,
 *   monto_desembolsado?: number,
 *   plazo_base?: number,
 *   semanas_prorroga?: number,
 *   tasa_mensual?: number|string,
 *   numero_recibo_fisico?: string|null,
 *   dias_de_cobro?: any,
 *   tipo_frecuencia?: string,
 *   dias_mes?: any,
 *   periodicidad?: string,
 *   cobrador_id?: string|null,
 *   cobrador_entrega_id?: string|null,
 *   motivo?: string,
 *   operador_id?: string,
 * }} opts
 */
async function corregirPrestamoEnNube(conn, opts) {
  const prestamoId = String(opts.prestamo_id || '').trim();
  if (!prestamoId) {
    const err = new Error('Falta prestamo_id.');
    err.status = 400;
    throw err;
  }

  const [rows] = await conn.execute(
    `SELECT p.*, c.nombre_completo AS cliente_nombre, c.cobrador_id AS cliente_cobrador_id
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.id = ? AND p.deleted_at IS NULL
     LIMIT 1`,
    [prestamoId]
  );
  if (!rows.length) {
    const err = new Error('Préstamo no encontrado.');
    err.status = 404;
    throw err;
  }
  const p = rows[0];

  if (p.renovacion_previa_id) {
    const err = new Error(
      'Este crédito es una renovación. Use «Corregir renovación» para ese caso.'
    );
    err.status = 400;
    throw err;
  }
  if (String(p.estado) !== 'Activo') {
    const err = new Error(`Solo se corrigen créditos activos (estado: ${p.estado}).`);
    err.status = 400;
    throw err;
  }

  const [pagos] = await conn.execute(
    `SELECT COUNT(*) AS n FROM Pagos
     WHERE prestamo_id = ? AND deleted_at IS NULL`,
    [prestamoId]
  );
  const nPagos = Number(pagos[0]?.n || 0);
  if (nPagos > 0) {
    const err = new Error(
      `No se puede corregir: este crédito nuevo ya tiene ${nPagos} cobro(s). Anule esos abonos primero.`
    );
    err.status = 409;
    throw err;
  }

  let prorrogaActual = 0;
  try {
    const [pr] = await conn.execute(
      `SELECT COALESCE(SUM(semanas_extra), 0) AS sem
       FROM Historial_Prorrogas
       WHERE prestamo_id = ? AND deleted_at IS NULL AND semanas_extra > 0`,
      [prestamoId]
    );
    prorrogaActual = Number(pr[0]?.sem || 0);
  } catch (_) {
    prorrogaActual = 0;
  }

  const plazoActual = Math.max(1, Math.floor(Number(p.plazo_semanas) || 1));
  const plazoBaseActual = Math.max(1, plazoActual - prorrogaActual);
  const montoActual = money(p.monto_desembolsado);
  const cobradorAntes = p.cliente_cobrador_id || null;

  const monto =
    opts.monto_desembolsado != null ? money(opts.monto_desembolsado) : montoActual;
  if (!(monto > 0)) {
    const err = new Error('Monto de desembolso inválido.');
    err.status = 400;
    throw err;
  }

  const plazoBase =
    opts.plazo_base != null
      ? Math.max(1, Math.floor(Number(opts.plazo_base)))
      : plazoBaseActual;
  const semanasProrroga =
    opts.semanas_prorroga != null
      ? Math.max(0, Math.floor(Number(opts.semanas_prorroga)))
      : prorrogaActual;

  let tasaMensual = opts.tasa_mensual;
  if (tasaMensual == null || tasaMensual === '') {
    const tasaGlobal = Number(p.tasa_interes_aplicada) || 0;
    const meses = plazoBaseActual / 4;
    tasaMensual = meses > 0 ? tasaGlobal / meses : TASA_MENSUAL_DEFAULT;
  }
  tasaMensual = parseTasaMensualInput(tasaMensual);

  const freqResolved = resolverFrecuenciaCobro({
    tipo_frecuencia: opts.tipo_frecuencia || opts.periodicidad || p.periodicidad,
    dias_de_cobro:
      opts.dias_de_cobro != null ? opts.dias_de_cobro : parseDiasCobro(p.dias_de_cobro),
    dias_mes: opts.dias_mes,
  });
  const diasAgenda = freqResolved.diasParaAgenda;
  if (!Array.isArray(diasAgenda) || !diasAgenda.length) {
    const err = new Error('Seleccione al menos un día de cobro.');
    err.status = 400;
    throw err;
  }
  const diasJson = JSON.stringify(
    freqResolved.tipo === TIPO_DIAS_MES
      ? diasAgenda.map((d) => Number(d))
      : diasAgenda.map((d) => String(d).toUpperCase())
  );
  const frecuencia = diasAgenda.length || 1;

  const recibo =
    opts.numero_recibo_fisico !== undefined
      ? opts.numero_recibo_fisico
        ? String(opts.numero_recibo_fisico).trim().slice(0, 40)
        : null
      : p.numero_recibo_fisico;

  const cobradorNuevo =
    opts.cobrador_id !== undefined ? opts.cobrador_id || null : cobradorAntes;

  if (cobradorNuevo) {
    const [cobOk] = await conn.execute(
      `SELECT id, nombre_completo FROM Usuarios WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
      [cobradorNuevo]
    );
    if (!cobOk.length) {
      const err = new Error('Cobrador no encontrado.');
      err.status = 400;
      throw err;
    }
  }

  // Preview financiero (interés solo sobre base)
  const calcBase = calcularCuotaYDistribucion(monto, plazoBase, diasAgenda, tasaMensual, {
    tipo_frecuencia: freqResolved.tipo,
    dias_mes: opts.dias_mes,
    periodicidad: freqResolved.periodicidad,
  });
  const plazoTotal = plazoBase + semanasProrroga;
  const cuotaFinal = money(calcBase.montoTotalPagar / plazoTotal);

  const antes = {
    monto_desembolsado: montoActual,
    plazo_semanas: plazoActual,
    plazo_base: plazoBaseActual,
    semanas_prorroga: prorrogaActual,
    tasa_interes_aplicada: Number(p.tasa_interes_aplicada),
    monto_total_pagar: money(p.monto_total_pagar),
    cuota_semanal_base: money(p.cuota_semanal_base),
    dias_de_cobro: parseDiasCobro(p.dias_de_cobro),
    numero_recibo_fisico: p.numero_recibo_fisico,
    cobrador_id: cobradorAntes,
  };

  // 1) Monto / días / recibo / metadata cobrador entrega
  const cobEntrega =
    opts.cobrador_entrega_id !== undefined
      ? opts.cobrador_entrega_id || null
      : p.cobrador_entrega_id || cobradorNuevo;

  await conn.execute(
    `UPDATE Prestamos SET
       monto_desembolsado = ?,
       dias_de_cobro = ?,
       frecuencia_semana = ?,
       periodicidad = ?,
       numero_recibo_fisico = ?,
       cobrador_entrega_id = COALESCE(?, cobrador_entrega_id),
       cobrador_registro_id = COALESCE(?, cobrador_registro_id),
       updated_at = NOW(),
       is_synced = 1
     WHERE id = ?`,
    [
      monto,
      diasJson,
      frecuencia,
      freqResolved.periodicidad || p.periodicidad || 'SEMANAL',
      recibo,
      cobEntrega,
      opts.operador_id || null,
      prestamoId,
    ]
  );

  // 2) Plazo base + prórroga + tasa/cuota/total (misma lógica del sistema)
  const plazoOut = await corregirPlazoProrrogaEnNube(conn, {
    prestamo_id: prestamoId,
    plazo_base: plazoBase,
    semanas_prorroga: semanasProrroga,
    recalcular_cuota: true,
    recalcular_interes: true,
    tasa_mensual: tasaMensual,
    comentario:
      opts.motivo ||
      `Corrección crédito nuevo: C$ ${monto} · ${plazoBase}+${semanasProrroga} sem`,
    operador_id: opts.operador_id || null,
  });

  // 3) Reasignar cobrador del cliente + ruta
  let cobradorCambio = null;
  if (opts.cobrador_id !== undefined && cobradorNuevo !== cobradorAntes) {
    const check = await validarReasignacionCobrador(
      async (sql, params) => {
        const [rows] = await conn.execute(sql, params);
        return rows;
      },
      {
        clienteId: p.cliente_id,
        cobradorAnteriorId: cobradorAntes,
        cobradorNuevoId: cobradorNuevo,
      }
    );
    if (!check.ok) {
      const err = new Error(check.message);
      err.status = check.status || 409;
      err.code = check.code;
      throw err;
    }
    await conn.execute(
      `UPDATE Clientes SET cobrador_id = ?, updated_at = NOW(), is_synced = 1 WHERE id = ?`,
      [cobradorNuevo, p.cliente_id]
    );
    if (cobradorAntes && cobradorAntes !== cobradorNuevo) {
      await quitarClienteDeRutaOperador(cobradorAntes, p.cliente_id, conn);
    }
    if (cobradorNuevo) {
      const [cob] = await conn.execute(
        `SELECT nombre_completo FROM Usuarios WHERE id = ? LIMIT 1`,
        [cobradorNuevo]
      );
      const rutaId = await sincronizarRutaClienteAsignado(
        p.cliente_id,
        cobradorNuevo,
        cob[0]?.nombre_completo,
        conn
      );
      if (rutaId) {
        try {
          await optimizarOrdenRuta(rutaId, undefined, undefined, conn);
        } catch (_) {
          /* ignore orden */
        }
      }
    } else {
      await sincronizarRutaClienteAsignado(p.cliente_id, null, null, conn);
    }
    cobradorCambio = { antes: cobradorAntes, despues: cobradorNuevo };
  }

  const [finalRows] = await conn.execute(
    `SELECT p.monto_desembolsado, p.plazo_semanas, p.tasa_interes_aplicada,
            p.monto_total_pagar, p.cuota_semanal_base, p.saldo_pendiente,
            p.dias_de_cobro, p.numero_recibo_fisico, p.periodicidad,
            c.cobrador_id
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.id = ?`,
    [prestamoId]
  );
  const f = finalRows[0];

  return {
    ok: true,
    tipo: 'nuevo',
    motivo: opts.motivo ? String(opts.motivo).trim().slice(0, 500) : null,
    operador_id: opts.operador_id || null,
    cliente_id: p.cliente_id,
    cliente_nombre: p.cliente_nombre,
    prestamo_id: prestamoId,
    cobrador_id: f.cobrador_id,
    cobradores_bump: [...new Set([cobradorAntes, f.cobrador_id].filter(Boolean))],
    cobrador_cambio: cobradorCambio,
    preview_cuota: cuotaFinal,
    plazo_corr: plazoOut?.despues || null,
    antes,
    despues: {
      monto_desembolsado: money(f.monto_desembolsado),
      plazo_semanas: Number(f.plazo_semanas),
      plazo_base: plazoBase,
      semanas_prorroga: semanasProrroga,
      tasa_interes_aplicada: Number(f.tasa_interes_aplicada),
      monto_total_pagar: money(f.monto_total_pagar),
      cuota_semanal_base: money(f.cuota_semanal_base),
      saldo_pendiente: money(f.saldo_pendiente),
      dias_de_cobro: parseDiasCobro(f.dias_de_cobro),
      periodicidad: f.periodicidad,
      numero_recibo_fisico: f.numero_recibo_fisico,
      cobrador_id: f.cobrador_id,
    },
  };
}

module.exports = { corregirPrestamoEnNube };

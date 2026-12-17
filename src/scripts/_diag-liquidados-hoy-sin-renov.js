/**
 * Solo lectura: liquidaciones de hoy vs renovaciones/desembolsos nuevos el mismo día.
 *   node src/scripts/_diag-liquidados-hoy-sin-renov.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');
const { fechaCalendarioISO } = require('../utils/diasCobro');
const { rangoDiaLocal } = require('../utils/fechasSql');

(async () => {
  const hoy = fechaCalendarioISO();
  const { inicio, fin } = rangoDiaLocal(hoy);
  console.log(JSON.stringify({ hoy, inicio, fin }, null, 2));

  // Pagos de hoy marcados liquidacion O que dejaron el préstamo en Pagado/saldo 0
  const liquidados = await query(
    `
    SELECT
      c.id AS codigo,
      c.nombre_completo,
      c.cedula,
      u.nombre_completo AS cobrador,
      pg.id AS pago_id,
      pg.prestamo_id,
      ROUND(pg.monto_pagado, 2) AS monto,
      DATE_FORMAT(pg.fecha_pago, '%Y-%m-%d %H:%i') AS fecha_pago,
      LOWER(TRIM(COALESCE(pg.tipo_cobro, ''))) AS tipo_cobro,
      p.estado AS estado_prestamo,
      ROUND(p.saldo_pendiente, 2) AS saldo,
      ROUND(COALESCE(p.monto_desembolsado, 0), 2) AS desembolsado,
      ROUND(p.monto_total_pagar, 2) AS total,
      DATE_FORMAT(p.fecha_desembolso, '%Y-%m-%d') AS desembolso_prestamo,
      COALESCE(pg.registrado_por_admin, 0) AS por_admin
    FROM Pagos pg
    JOIN Prestamos p ON p.id = pg.prestamo_id
    JOIN Clientes c ON c.id = p.cliente_id
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE pg.fecha_pago >= ? AND pg.fecha_pago < ?
      AND (pg.deleted_at IS NULL OR pg.deleted_at = '')
      AND (p.deleted_at IS NULL OR p.deleted_at = '')
      AND (
        LOWER(TRIM(COALESCE(pg.tipo_cobro, ''))) IN ('liquidacion', 'liquidación', 'renovacion', 'renovación')
        OR LOWER(TRIM(COALESCE(p.estado, ''))) = 'pagado'
        OR CAST(p.saldo_pendiente AS DECIMAL(14,2)) <= 0.01
      )
    ORDER BY pg.fecha_pago ASC
    `,
    [inicio, fin]
  );

  // Desembolsos / créditos nuevos hoy por cliente
  const desembolsosHoy = await query(
    `
    SELECT
      p.cliente_id,
      p.id AS prestamo_nuevo_id,
      p.estado,
      ROUND(p.saldo_pendiente, 2) AS saldo,
      ROUND(COALESCE(p.monto_desembolsado, 0), 2) AS desembolsado,
      DATE_FORMAT(p.fecha_desembolso, '%Y-%m-%d') AS desembolso
    FROM Prestamos p
    WHERE p.fecha_desembolso >= ? AND p.fecha_desembolso < ?
      AND (p.deleted_at IS NULL OR p.deleted_at = '')
    `,
    [inicio, fin]
  );

  const nuevosPorCliente = new Map();
  for (const d of desembolsosHoy) {
    if (!nuevosPorCliente.has(d.cliente_id)) nuevosPorCliente.set(d.cliente_id, []);
    nuevosPorCliente.get(d.cliente_id).push(d);
  }

  // Activos actuales por cliente (para ver si quedó crédito vivo)
  const codigos = [...new Set(liquidados.map((r) => r.codigo))];
  let activosPorCliente = new Map();
  if (codigos.length) {
    const ph = codigos.map(() => '?').join(',');
    const activos = await query(
      `
      SELECT cliente_id, id AS prestamo_id, estado,
             ROUND(saldo_pendiente, 2) AS saldo,
             DATE_FORMAT(fecha_desembolso, '%Y-%m-%d') AS desembolso
      FROM Prestamos
      WHERE cliente_id IN (${ph})
        AND LOWER(TRIM(COALESCE(estado, ''))) = 'activo'
        AND (deleted_at IS NULL OR deleted_at = '')
      `,
      codigos
    );
    for (const a of activos) {
      if (!activosPorCliente.has(a.cliente_id)) activosPorCliente.set(a.cliente_id, []);
      activosPorCliente.get(a.cliente_id).push(a);
    }
  }

  const filas = [];
  const vistosPago = new Set();
  for (const r of liquidados) {
    if (vistosPago.has(r.pago_id)) continue;
    vistosPago.add(r.pago_id);

    const tipo = r.tipo_cobro || '';
    const esTipoRenov = tipo.includes('renov');
    const esTipoLiq = tipo.includes('liquid');
    const nuevos = nuevosPorCliente.get(r.codigo) || [];
    // renovación = pago tipo renovacion O hubo desembolso nuevo hoy (otro prestamo_id)
    const nuevoDistinto = nuevos.filter((n) => n.prestamo_nuevo_id !== r.prestamo_id);
    const huboRenovacionHoy = esTipoRenov || nuevoDistinto.length > 0;
    const activos = activosPorCliente.get(r.codigo) || [];

    filas.push({
      codigo: r.codigo,
      nombre: r.nombre_completo,
      cobrador: r.cobrador,
      monto: r.monto,
      fecha_pago: r.fecha_pago,
      tipo_cobro: tipo || '(vacío)',
      prestamo_id: r.prestamo_id,
      desembolso_prestamo: r.desembolso_prestamo,
      estado_prestamo: r.estado_prestamo,
      saldo: r.saldo,
      por_admin: Number(r.por_admin) === 1,
      hubo_renovacion_hoy: huboRenovacionHoy,
      desembolsos_nuevos_hoy: nuevoDistinto.map((n) => ({
        id: n.prestamo_nuevo_id,
        estado: n.estado,
        saldo: n.saldo,
        desembolsado: n.desembolsado,
      })),
      activos_ahora: activos.map((a) => ({
        id: a.prestamo_id,
        saldo: a.saldo,
        desembolso: a.desembolso,
      })),
      categoria: huboRenovacionHoy
        ? 'liquidado_con_renovacion'
        : esTipoLiq || r.estado_prestamo === 'Pagado'
          ? 'liquidado_sin_renovacion'
          : 'cobro_dejo_saldo_0',
    });
  }

  const sinRenov = filas.filter((f) => f.categoria === 'liquidado_sin_renovacion' || f.categoria === 'cobro_dejo_saldo_0');
  const conRenov = filas.filter((f) => f.categoria === 'liquidado_con_renovacion');

  console.log('\n=== RESUMEN ===');
  console.log(
    JSON.stringify(
      {
        total_pagos_liquidacion_o_cierre: filas.length,
        con_renovacion_hoy: conRenov.length,
        sin_renovacion_hoy: sinRenov.length,
      },
      null,
      2
    )
  );

  console.log('\n=== LIQUIDADOS HOY SIN RENOVACIÓN (como CC-274) ===');
  console.log(JSON.stringify(sinRenov, null, 2));

  console.log('\n=== LIQUIDADOS HOY CON RENOVACIÓN ===');
  console.log(
    JSON.stringify(
      conRenov.map((f) => ({
        codigo: f.codigo,
        nombre: f.nombre,
        monto: f.monto,
        tipo_cobro: f.tipo_cobro,
        fecha_pago: f.fecha_pago,
        nuevos: f.desembolsos_nuevos_hoy,
      })),
      null,
      2
    )
  );

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});

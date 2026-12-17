/**
 * Cartera activa: corte vivo (hoy) o histórico a una fecha calendario Nicaragua.
 * Histórico: no cuenta desembolsos ni abonos posteriores al día de corte.
 */
const { query } = require('../config/db');
const { hoyISO, toFechaISO } = require('./zonaHoraria');
const { rangoDiaLocal } = require('./fechasSql');

const money = (n) => Number(Number(n || 0).toFixed(2));

function resolverCorteCartera(desde, hasta) {
  const d = String(desde || '').slice(0, 10);
  const h = String(hasta || '').slice(0, 10);
  const hoy = hoyISO();
  const rangoAbierto =
    !h ||
    h >= '2099-01-01' ||
    (d <= '2020-01-01' && h >= '2099-01-01');
  if (rangoAbierto) {
    return { corte: hoy, vivo: true };
  }
  const corte = toFechaISO(h || d || hoy);
  return { corte, vivo: corte >= hoy };
}

async function carteraViva(ts) {
  const resumen = await query(
    `SELECT COUNT(*) AS prestamos_activos,
            COALESCE(SUM(saldo_pendiente),0) AS saldo_total,
            COALESCE(SUM(monto_desembolsado),0) AS capital_colocado,
            COALESCE(AVG(saldo_pendiente),0) AS saldo_promedio
     FROM Prestamos WHERE deleted_at IS NULL AND estado = 'Activo'`
  );
  const porEstado = await query(
    `SELECT estado, COUNT(*) AS cantidad, COALESCE(SUM(saldo_pendiente),0) AS monto
     FROM Prestamos WHERE deleted_at IS NULL GROUP BY estado`
  );
  const filas = await query(
    `SELECT c.id AS codigo_cliente, c.nombre_completo, c.cedula,
            p.id AS prestamo_id, p.saldo_pendiente, p.cuota_semanal_base, p.estado
     FROM Prestamos p
     JOIN Clientes c ON p.cliente_id = c.id AND c.deleted_at IS NULL
     WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
     ORDER BY c.nombre_completo`
  );
  const corte = hoyISO();
  return {
    tipo: 'CARTERA ACTIVA',
    corte,
    periodo: { desde: corte, hasta: corte },
    resumen: resumen[0],
    porEstado,
    filas,
    timestamp: ts,
  };
}

/**
 * Saldo al cierre del día = total a pagar − abonos con fecha_pago < fin del día de corte.
 * Incluye préstamos que ese día aún debían (aunque hoy estén Pagado / renovados).
 */
async function carteraAlCorte(corte, ts) {
  const { fin } = rangoDiaLocal(corte);

  const filasRaw = await query(
    `SELECT c.id AS codigo_cliente,
            c.nombre_completo,
            c.cedula,
            p.id AS prestamo_id,
            p.cuota_semanal_base,
            p.monto_desembolsado,
            GREATEST(
              0,
              ROUND(
                COALESCE(p.monto_total_pagar, 0) - COALESCE((
                  SELECT SUM(pg.monto_pagado)
                  FROM Pagos pg
                  WHERE pg.prestamo_id = p.id
                    AND pg.deleted_at IS NULL
                    AND pg.fecha_pago < ?
                ), 0),
                2
              )
            ) AS saldo_pendiente
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
     WHERE p.deleted_at IS NULL
       AND DATE(p.fecha_desembolso) <= DATE(?)
     ORDER BY c.nombre_completo`,
    [fin, corte]
  );

  const filas = [];
  let capital_colocado = 0;
  for (const r of filasRaw || []) {
    const saldo = money(r.saldo_pendiente);
    if (saldo <= 0.009) continue;
    capital_colocado += Number(r.monto_desembolsado || 0);
    filas.push({
      codigo_cliente: r.codigo_cliente,
      nombre_completo: r.nombre_completo,
      cedula: r.cedula,
      prestamo_id: r.prestamo_id,
      saldo_pendiente: saldo,
      cuota_semanal_base: money(r.cuota_semanal_base),
      estado: 'Activo',
    });
  }

  const prestamos_activos = filas.length;
  const saldo_total = money(filas.reduce((s, r) => s + Number(r.saldo_pendiente || 0), 0));
  capital_colocado = money(capital_colocado);
  const saldo_promedio = prestamos_activos
    ? money(saldo_total / prestamos_activos)
    : 0;

  return {
    tipo: 'CARTERA ACTIVA',
    corte,
    periodo: { desde: corte, hasta: corte },
    resumen: {
      prestamos_activos,
      saldo_total,
      capital_colocado,
      saldo_promedio,
    },
    porEstado: [
      {
        estado: 'Activo',
        cantidad: prestamos_activos,
        monto: saldo_total,
      },
    ],
    filas,
    timestamp: ts,
  };
}

async function armarReporteCartera({ desde, hasta, ts = new Date().toISOString() } = {}) {
  const { corte, vivo } = resolverCorteCartera(desde, hasta);
  if (vivo) {
    const data = await carteraViva(ts);
    // Si pidieron explícitamente hoy, dejar periodo/corte alineados.
    if (corte === hoyISO()) {
      data.corte = corte;
      data.periodo = { desde: corte, hasta: corte };
    }
    return data;
  }
  return carteraAlCorte(corte, ts);
}

module.exports = {
  armarReporteCartera,
  resolverCorteCartera,
};

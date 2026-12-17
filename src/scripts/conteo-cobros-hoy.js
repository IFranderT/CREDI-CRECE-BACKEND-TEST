/**
 * Cobros de hoy + sugeridos por día de ruta.
 * node src/scripts/conteo-cobros-hoy.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

function parseDias(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((d) => String(d).toUpperCase());
  try {
    const p = JSON.parse(raw);
    if (Array.isArray(p)) return p.map((d) => String(d).toUpperCase());
  } catch {
    /* */
  }
  return String(raw)
    .toUpperCase()
    .split(/[,;|\s]+/)
    .filter(Boolean);
}

function normalizaDia(d) {
  let x = String(d || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z]/g, '');
  const map = {
    L: 'LUNES',
    LU: 'LUNES',
    LUN: 'LUNES',
    LUNES: 'LUNES',
    M: 'MARTES',
    MA: 'MARTES',
    MAR: 'MARTES',
    MARTES: 'MARTES',
    X: 'MIERCOLES',
    MI: 'MIERCOLES',
    MIE: 'MIERCOLES',
    MIERCOLES: 'MIERCOLES',
    J: 'JUEVES',
    JU: 'JUEVES',
    JUE: 'JUEVES',
    JUEVES: 'JUEVES',
    V: 'VIERNES',
    VI: 'VIERNES',
    VIE: 'VIERNES',
    VIERNES: 'VIERNES',
    S: 'SABADO',
    SA: 'SABADO',
    SAB: 'SABADO',
    SABADO: 'SABADO',
    D: 'DOMINGO',
    DO: 'DOMINGO',
    DOM: 'DOMINGO',
    DOMINGO: 'DOMINGO',
  };
  return map[x] || x;
}

async function main() {
  const now = await query(`
    SELECT
      DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', 'America/Managua')) AS hoy_ni,
      CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', 'America/Managua') AS ahora_ni,
      DAYOFWEEK(DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', 'America/Managua'))) AS dow
  `);
  const hoy = now[0].hoy_ni;
  const hoyISO =
    hoy instanceof Date
      ? hoy.toISOString().slice(0, 10)
      : String(hoy).slice(0, 10);
  const mapDow = {
    1: 'DOMINGO',
    2: 'LUNES',
    3: 'MARTES',
    4: 'MIERCOLES',
    5: 'JUEVES',
    6: 'VIERNES',
    7: 'SABADO',
  };
  const diaHoy = mapDow[Number(now[0].dow)] || 'LUNES';

  const pagosHoy = await query(
    `
    SELECT
      COUNT(*) AS n_pagos,
      ROUND(COALESCE(SUM(p.monto_pagado),0),2) AS suma,
      COUNT(DISTINCT p.cobrador_id) AS cobradores,
      COUNT(DISTINCT p.prestamo_id) AS prestamos
    FROM Pagos p
    WHERE p.deleted_at IS NULL
      AND DATE(CONVERT_TZ(p.fecha_pago, '+00:00', 'America/Managua')) = ?
  `,
    [hoyISO]
  );

  const porCobrador = await query(
    `
    SELECT u.email, u.nombre_completo,
      COUNT(*) AS n_pagos,
      ROUND(SUM(p.monto_pagado),2) AS suma
    FROM Pagos p
    LEFT JOIN Usuarios u ON u.id = p.cobrador_id
    WHERE p.deleted_at IS NULL
      AND DATE(CONVERT_TZ(p.fecha_pago, '+00:00', 'America/Managua')) = ?
    GROUP BY u.id, u.email, u.nombre_completo
    ORDER BY n_pagos DESC
  `,
    [hoyISO]
  );

  const activos = await query(`
    SELECT p.dias_de_cobro, u.email AS cobrador
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo' AND p.saldo_pendiente > 0.01
  `);

  let tocaHoy = 0;
  const porCobToca = {};
  for (const p of activos) {
    const dias = parseDias(p.dias_de_cobro).map(normalizaDia);
    if (dias.includes(diaHoy)) {
      tocaHoy += 1;
      const c = p.cobrador || 'sin';
      porCobToca[c] = (porCobToca[c] || 0) + 1;
    }
  }

  console.log(
    JSON.stringify(
      {
        ahora_ni: now[0].ahora_ni,
        fecha: hoyISO,
        dia: diaHoy,
        cobros_registrados_hoy: pagosHoy[0],
        por_cobrador_cobros: porCobrador,
        sugeridos_por_dia_ruta: { total: tocaHoy, por_cobrador: porCobToca },
      },
      null,
      2
    )
  );
  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {
    /* */
  }
  process.exit(1);
});

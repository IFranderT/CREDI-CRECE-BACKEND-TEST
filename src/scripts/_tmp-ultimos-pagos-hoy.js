require('dotenv').config({ path: '.env.vercel.tokyo-import', override: true });
const { query, getConnection } = require('../config/db');
const { hoyISO, rangoDiaNicaragua, ahoraSqlNicaragua } = require('../utils/zonaHoraria');

function minsAgo(fechaSql, ahoraSql) {
  const a = new Date(String(fechaSql).replace(' ', 'T') + '-06:00');
  const b = new Date(String(ahoraSql).replace(' ', 'T') + '-06:00');
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
  return Math.max(0, Math.round((b - a) / 60000));
}

function fmtHace(mins) {
  if (mins == null) return '—';
  if (mins < 1) return 'hace menos de 1 min';
  if (mins < 60) return `hace ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h < 24) return m ? `hace ${h} h ${m} min` : `hace ${h} h`;
  return `hace ${h} h`;
}

(async () => {
  const hoy = hoyISO();
  const { inicio, fin } = rangoDiaNicaragua(hoy);
  const ahora = ahoraSqlNicaragua();
  console.log(JSON.stringify({ hoy, ahora_nicaragua: ahora, rango: { inicio, fin } }, null, 2));

  const rows = await query(
    `SELECT u.nombre_completo AS cobrador,
            u.email,
            pg.cobrador_id,
            COUNT(*) AS pagos_hoy,
            ROUND(SUM(pg.monto_pagado), 2) AS total_hoy,
            DATE_FORMAT(MAX(pg.fecha_pago), '%Y-%m-%d %H:%i:%s') AS ultimo_pago
     FROM Pagos pg
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     GROUP BY pg.cobrador_id, u.nombre_completo, u.email
     ORDER BY MAX(pg.fecha_pago) DESC`,
    [inicio, fin]
  );

  const out = [];
  for (const r of rows) {
    const det = await query(
      `SELECT DATE_FORMAT(pg.fecha_pago, '%Y-%m-%d %H:%i:%s') AS fecha_pago,
              pg.monto_pagado, c.nombre_completo AS cliente
       FROM Pagos pg
       JOIN Prestamos p ON p.id = pg.prestamo_id
       JOIN Clientes c ON c.id = p.cliente_id
       WHERE pg.deleted_at IS NULL AND pg.cobrador_id = ?
         AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       ORDER BY pg.fecha_pago DESC
       LIMIT 1`,
      [r.cobrador_id, inicio, fin]
    );
    const fecha = det[0]?.fecha_pago || r.ultimo_pago;
    const mins = minsAgo(fecha, ahora);
    out.push({
      cobrador: r.cobrador || r.cobrador_id,
      email: r.email,
      pagos_hoy: Number(r.pagos_hoy),
      total_hoy: Number(r.total_hoy),
      ultimo_pago: fecha,
      cliente_ultimo: det[0]?.cliente || null,
      monto_ultimo: det[0] ? Number(det[0].monto_pagado) : null,
      hace: fmtHace(mins),
      minutos: mins,
    });
  }

  console.log(JSON.stringify(out, null, 2));
  try {
    const c = await getConnection();
    c.release();
  } catch {
    /* */
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

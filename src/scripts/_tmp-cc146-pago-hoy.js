require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');

function horaNic(d) {
  if (!d) return null;
  return new Date(d).toLocaleString('es-NI', {
    timeZone: 'America/Managua',
    hour12: true,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });

  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Managua' });
  const { inicio, fin } = rangoDiaLocal(hoy);

  const [[cli]] = await p.query(
    `SELECT id, nombre_completo, cedula, telefono, cobrador_id,
            (SELECT nombre_completo FROM Usuarios WHERE id = Clientes.cobrador_id) AS cobrador
     FROM Clientes WHERE id = 'CC-146'`
  );

  const [prestamos] = await p.query(
    `SELECT id, estado, saldo_pendiente, monto_total_pagar, cuota_semanal_base,
            fecha_desembolso, deleted_at
     FROM Prestamos WHERE cliente_id = 'CC-146' ORDER BY fecha_desembolso DESC`
  );

  const [pagosHoy] = await p.query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro,
            pg.deleted_at, pg.registrado_por_admin, pg.cobrador_id, pg.operador_id,
            uc.nombre_completo AS cobrador, uo.nombre_completo AS operador,
            pr.estado AS prestamo_estado, pr.saldo_pendiente
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     LEFT JOIN Usuarios uc ON uc.id = pg.cobrador_id
     LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
     WHERE pr.cliente_id = 'CC-146'
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago`,
    [inicio, fin]
  );

  const [pagosRecientes] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.deleted_at,
            uc.nombre_completo AS cobrador
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     LEFT JOIN Usuarios uc ON uc.id = pg.cobrador_id
     WHERE pr.cliente_id = 'CC-146'
     ORDER BY pg.fecha_pago DESC
     LIMIT 5`
  );

  console.log(
    JSON.stringify(
      {
        hoy_nicaragua: hoy,
        cliente: cli,
        prestamos: prestamos.map((pr) => ({
          id: pr.id,
          estado: pr.estado,
          saldo: Number(pr.saldo_pendiente),
          total: Number(pr.monto_total_pagar),
          cuota: Number(pr.cuota_semanal_base),
          deleted: !!pr.deleted_at,
        })),
        pagos_hoy: pagosHoy.map((pg) => ({
          id: pg.id,
          monto: Number(pg.monto_pagado),
          hora: horaNic(pg.fecha_pago),
          tipo: pg.tipo_cobro,
          cobrador: pg.cobrador,
          operador: pg.operador,
          admin: Number(pg.registrado_por_admin),
          borrado: !!pg.deleted_at,
          prestamo_id: pg.prestamo_id,
          saldo_prestamo: Number(pg.saldo_pendiente),
        })),
        ultimos_5_pagos: pagosRecientes.map((pg) => ({
          id: pg.id.slice(0, 8),
          monto: Number(pg.monto_pagado),
          hora: horaNic(pg.fecha_pago),
          tipo: pg.tipo_cobro,
          cobrador: pg.cobrador,
          borrado: !!pg.deleted_at,
        })),
      },
      null,
      2
    )
  );
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

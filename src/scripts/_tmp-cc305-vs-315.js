require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');

const HOY = '2026-10-20';

function horaNic(d) {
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
  const { inicio, fin } = rangoDiaLocal(HOY);

  for (const cid of ['CC-305', 'CC-315']) {
    const [[c]] = await p.query(
      `SELECT id, nombre_completo, cedula, telefono, cobrador_id FROM Clientes WHERE id = ?`,
      [cid]
    );
    const [pr] = await p.query(
      `SELECT id, estado, saldo_pendiente, monto_total_pagar, cuota_semanal_base, fecha_desembolso
       FROM Prestamos WHERE cliente_id = ? AND deleted_at IS NULL ORDER BY fecha_desembolso DESC`,
      [cid]
    );
    const [pagosHoy] = await p.query(
      `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.deleted_at, pg.prestamo_id
       FROM Pagos pg
       JOIN Prestamos pr ON pr.id = pg.prestamo_id
       WHERE pr.cliente_id = ? AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       ORDER BY pg.fecha_pago`,
      [cid, inicio, fin]
    );
    console.log(
      JSON.stringify(
        {
          cliente: c,
          prestamos: pr,
          pagos_hoy: pagosHoy.map((x) => ({
            ...x,
            monto: Number(x.monto_pagado),
            hora: horaNic(x.fecha_pago),
            borrado: !!x.deleted_at,
          })),
        },
        null,
        2
      )
    );
  }

  const [pago] = await p.query(
    `SELECT pg.*, c.id AS cliente_id, c.nombre_completo
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pg.id = '3d77e0e5-6b03-4a6e-a2fd-0131f7857f13'`
  );
  console.log('PAGO_DETALLE', JSON.stringify(pago, null, 2));

  // Buscar cualquier id que contenga e704 o 704f1f5
  const [refs] = await p.query(
    `SELECT id, monto_pagado, fecha_pago, deleted_at, prestamo_id
     FROM Pagos
     WHERE id LIKE '%e704%' OR id LIKE '%E704%' OR id LIKE '%704f1f5%' OR id LIKE '%704F1F5%'`
  );
  console.log('REFS_E704', JSON.stringify(refs, null, 2));

  // Pagos Alvaro hoy cerca de 5:57pm (23:57 UTC?)
  const [cerca] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, c.id AS cliente, c.nombre_completo, pg.deleted_at
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pg.cobrador_id = 'COB-mq879qxc'
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND HOUR(CONVERT_TZ(pg.fecha_pago,'+00:00','-06:00')) BETWEEN 17 AND 18
     ORDER BY pg.fecha_pago`,
    [inicio, fin]
  );
  console.log('ALVARO_17_18H', JSON.stringify(cerca.map((x) => ({
    ...x,
    monto: Number(x.monto_pagado),
    hora: horaNic(x.fecha_pago),
  })), null, 2));

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

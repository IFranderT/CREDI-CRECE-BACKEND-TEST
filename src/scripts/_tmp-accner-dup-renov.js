require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');

const HOY = '2026-10-19';
const ACNER = 'COB-mq879bqw';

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

  const [pagos] = await p.query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro,
            pg.registrado_por_admin, c.nombre_completo, c.id AS cliente_id
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pg.deleted_at IS NULL AND pg.cobrador_id = ?
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY c.nombre_completo, pg.fecha_pago`,
    [ACNER, inicio, fin]
  );

  // Duplicados: mismo prestamo+monto+tipo el mismo día (segundos seguidos)
  const byKey = new Map();
  for (const pg of pagos) {
    const key = `${pg.prestamo_id}|${Number(pg.monto_pagado).toFixed(2)}|${pg.tipo_cobro || ''}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(pg);
  }
  const dups = [...byKey.entries()]
    .filter(([, arr]) => arr.length > 1)
    .map(([key, arr]) => ({
      key,
      cliente: arr[0].nombre_completo,
      monto: Number(arr[0].monto_pagado),
      tipo: arr[0].tipo_cobro,
      veces: arr.length,
      ids: arr.map((x) => x.id.slice(0, 8)),
      horas: arr.map((x) => x.fecha_pago),
    }));

  const totDupExtra = dups.reduce((s, d) => s + d.monto * (d.veces - 1), 0);
  const totTodos = pagos.reduce((s, x) => s + Number(x.monto_pagado), 0);
  const totSinDup = totTodos - totDupExtra;

  console.log(
    JSON.stringify(
      {
        n_pagos: pagos.length,
        tot_con_dup: totTodos,
        duplicados: dups,
        extra_por_duplicados: totDupExtra,
        tot_sin_dup_extra: totSinDup,
        telefono: 41280,
        match: totSinDup === 41280,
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

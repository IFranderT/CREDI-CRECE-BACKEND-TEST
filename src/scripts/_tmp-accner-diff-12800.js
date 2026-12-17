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
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.registrado_por_admin,
            pg.operador_id, uo.nombre_completo AS operador, c.nombre_completo AS cliente,
            c.id AS cliente_id
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
     WHERE pg.deleted_at IS NULL AND pg.cobrador_id = ?
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.registrado_por_admin DESC, pg.fecha_pago`,
    [ACNER, inicio, fin]
  );

  const campo = pagos.filter((x) => Number(x.registrado_por_admin) !== 1);
  const admin = pagos.filter((x) => Number(x.registrado_por_admin) === 1);
  const sum = (a) => a.reduce((s, x) => s + Number(x.monto_pagado), 0);

  // Cierre histórico even soft-deleted
  const [cierres] = await p.query(
    `SELECT id, monto_efectivo, transacciones, fecha_cierre, deleted_at, updated_at
     FROM Cierre_Caja WHERE cobrador_id = ? AND DATE(fecha_cierre) = ?
     ORDER BY updated_at DESC`,
    [ACNER, HOY]
  );

  console.log(
    JSON.stringify(
      {
        total_cobrador_id: { n: pagos.length, tot: sum(pagos) },
        solo_campo_no_admin: { n: campo.length, tot: sum(campo) },
        registrado_por_admin: {
          n: admin.length,
          tot: sum(admin),
          list: admin.map((x) => ({
            cliente: x.cliente,
            monto: Number(x.monto_pagado),
            operador: x.operador,
            tipo: x.tipo_cobro,
            hora: x.fecha_pago,
          })),
        },
        diff_cumplimiento_vs_campo: sum(pagos) - sum(campo),
        cierres,
        // Si teléfono = solo campo: 41280?
        match_41280_campo: sum(campo),
        match_54080_todos: sum(pagos),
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

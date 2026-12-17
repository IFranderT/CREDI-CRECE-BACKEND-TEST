require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });

  const hoy = '2026-10-16';

  const [[cli]] = await p.query(
    `SELECT c.id, c.nombre_completo, c.cobrador_id, u.nombre_completo AS cobrador
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = 'CC-44' AND c.deleted_at IS NULL`
  );
  console.log('=== cliente ===', cli);

  const [prestamos] = await p.query(
    `SELECT id, estado, saldo_pendiente, monto_total_pagar, cuota_semanal_base, fecha_desembolso
     FROM Prestamos WHERE cliente_id='CC-44' AND deleted_at IS NULL ORDER BY fecha_desembolso DESC`
  );
  console.log('=== prestamos ===', prestamos);

  const [pagos] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.cobrador_id, pg.operador_id,
            pg.registrado_por_admin, pg.tipo_cobro, pg.deleted_at, pg.editado_por_admin_at,
            u.nombre_completo AS quien_cobro, uo.nombre_completo AS operador,
            pr.id AS prestamo_id, pr.estado
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
     WHERE pr.cliente_id = 'CC-44'
     ORDER BY pg.fecha_pago DESC
     LIMIT 15`
  );
  console.log('=== ultimos pagos CC-44 ===');
  console.log(JSON.stringify(pagos, null, 2));

  const [hoyCli] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.cobrador_id, pg.operador_id,
            pg.registrado_por_admin, pg.tipo_cobro, pg.deleted_at,
            u.nombre_completo AS quien_cobro, c.id AS cliente_id, c.nombre_completo
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL
       AND DATE(pg.fecha_pago) = ?
       AND pr.cliente_id = 'CC-44'`,
    [hoy]
  );
  console.log('=== pagos CC-44 fecha', hoy, '===', hoyCli);

  if (cli?.cobrador_id) {
    const cobId = cli.cobrador_id;
    // Misma lógica de cierre: cobrador_id del pago
    const [caja] = await p.query(
      `SELECT COUNT(*) n, COALESCE(SUM(monto_pagado),0) tot
       FROM Pagos
       WHERE deleted_at IS NULL AND cobrador_id = ?
         AND DATE(fecha_pago) = ?`,
      [cobId, hoy]
    );
    console.log('=== total cierre por cobrador_id pago', cobId, '===', caja);

    const [lista] = await p.query(
      `SELECT pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.registrado_por_admin,
              c.id, c.nombre_completo, u.nombre_completo AS quien
       FROM Pagos pg
       JOIN Prestamos pr ON pr.id = pg.prestamo_id
       JOIN Clientes c ON c.id = pr.cliente_id
       LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
       WHERE pg.deleted_at IS NULL AND pg.cobrador_id = ? AND DATE(pg.fecha_pago) = ?
       ORDER BY c.nombre_completo`,
      [cobId, hoy]
    );
    console.log('=== lista cierre cobrador (quien cobro) ===');
    for (const x of lista) {
      console.log(`${Number(x.monto_pagado).toFixed(2)}\t${x.id}\t${x.nombre_completo}\treg_admin=${x.registrado_por_admin}\ttipo=${x.tipo_cobro}`);
    }

    // Pagos de clientes de su cartera cobrados por otro
    const [otros] = await p.query(
      `SELECT pg.monto_pagado, pg.fecha_pago, pg.cobrador_id, pg.registrado_por_admin,
              c.id, c.nombre_completo, u.nombre_completo AS quien
       FROM Pagos pg
       JOIN Prestamos pr ON pr.id = pg.prestamo_id
       JOIN Clientes c ON c.id = pr.cliente_id
       LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
       WHERE pg.deleted_at IS NULL
         AND DATE(pg.fecha_pago) = ?
         AND c.cobrador_id = ?
         AND pg.cobrador_id <> ?`,
      [hoy, cobId, cobId]
    );
    console.log('=== cartera Accner cobrados por OTRO hoy ===');
    console.log(JSON.stringify(otros, null, 2));

    const [cierre] = await p.query(
      `SELECT id, fecha_cierre, monto_efectivo, transacciones, observaciones, deleted_at
       FROM Cierre_Caja
       WHERE cobrador_id = ? AND DATE(fecha_cierre) = ?
       ORDER BY updated_at DESC`,
      [cobId, hoy]
    );
    console.log('=== cierres hoy ===', cierre);
  }

  const [activoPagos] = await p.query(
    `SELECT id, monto_pagado, fecha_pago, deleted_at, cobrador_id, tipo_cobro, is_synced
     FROM Pagos WHERE prestamo_id = '92d514e5-d26c-4e77-9b89-8f5edd2b0a5b'
     ORDER BY fecha_pago DESC`
  );
  console.log('=== pagos prestamo ACTIVO ===', activoPagos);

  const [borrados] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at
     FROM Pagos pg JOIN Prestamos pr ON pr.id = pg.prestamo_id
     WHERE pr.cliente_id = 'CC-44' AND pg.deleted_at IS NOT NULL
     ORDER BY pg.deleted_at DESC LIMIT 5`
  );
  console.log('=== pagos soft-delete CC-44 ===', borrados);

  // ayer también
  const [ayer] = await p.query(
    `SELECT pg.monto_pagado, pg.fecha_pago, pg.cobrador_id, u.nombre_completo AS quien
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pr.cliente_id = 'CC-44' AND pg.deleted_at IS NULL
       AND DATE(pg.fecha_pago) IN ('2026-10-15','2026-10-16')`
  );
  console.log('=== CC-44 15 y 16 oct ===', ayer);

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

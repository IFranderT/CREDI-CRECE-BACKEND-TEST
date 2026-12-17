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

  const [grupos] = await p.query(
    `SELECT c.id AS cliente_id, c.nombre_completo, c.cedula,
            uc.nombre_completo AS cobrador,
            COUNT(*) AS n_activos
     FROM Prestamos pr
     JOIN Clientes c ON c.id = pr.cliente_id
     LEFT JOIN Usuarios uc ON uc.id = c.cobrador_id
     WHERE pr.estado = 'Activo' AND pr.deleted_at IS NULL
     GROUP BY c.id, c.nombre_completo, c.cedula, uc.nombre_completo
     HAVING COUNT(*) > 1
     ORDER BY n_activos DESC, c.nombre_completo`
  );

  const detalle = [];
  for (const g of grupos) {
    const [prs] = await p.query(
      `SELECT id, numero_recibo_fisico, saldo_pendiente, monto_total_pagar, plazo_semanas,
              tasa_interes_aplicada, fecha_desembolso, renovacion_previa_id,
              (SELECT COUNT(*) FROM Pagos WHERE prestamo_id = Prestamos.id AND deleted_at IS NULL) AS n_pagos
       FROM Prestamos
       WHERE cliente_id = ? AND estado = 'Activo' AND deleted_at IS NULL
       ORDER BY fecha_desembolso, id`,
      [g.cliente_id]
    );
    detalle.push({
      cliente_id: g.cliente_id,
      nombre: g.nombre_completo,
      cedula: g.cedula,
      cobrador: g.cobrador,
      n_activos: g.n_activos,
      creditos: prs.map((pr) => ({
        id: pr.id,
        recibo: pr.numero_recibo_fisico,
        saldo: Number(pr.saldo_pendiente),
        total: Number(pr.monto_total_pagar),
        plazo: pr.plazo_semanas,
        tasa: Number(pr.tasa_interes_aplicada),
        desembolso: pr.fecha_desembolso,
        es_renovacion: !!pr.renovacion_previa_id,
        pagos: Number(pr.n_pagos),
      })),
    });
  }

  console.log(JSON.stringify({ cantidad_clientes: detalle.length, clientes: detalle }, null, 2));
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

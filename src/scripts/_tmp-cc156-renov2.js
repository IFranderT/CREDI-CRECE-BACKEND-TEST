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

  const [[cli]] = await p.query(
    `SELECT c.*, u.nombre_completo AS cobrador_asignado, u.email AS cobrador_email
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = 'CC-156' AND c.deleted_at IS NULL`
  );
  console.log('=== CLIENTE ===');
  console.log(JSON.stringify(cli, null, 2));

  const [pres] = await p.query(
    `SELECT p.*,
            ur.nombre_completo AS registro_nombre,
            ue.nombre_completo AS entrega_nombre
     FROM Prestamos p
     LEFT JOIN Usuarios ur ON ur.id = p.cobrador_registro_id
     LEFT JOIN Usuarios ue ON ue.id = p.cobrador_entrega_id
     WHERE p.cliente_id = 'CC-156' AND p.deleted_at IS NULL
     ORDER BY p.fecha_desembolso DESC`
  );
  console.log('\n=== PRESTAMOS ===');
  console.log(JSON.stringify(pres, null, 2));

  const nuevo = pres.find((x) => x.renovacion_previa_id) || pres[0];
  if (nuevo) {
    const [logs] = await p.query(
      `SELECT rl.*, uo.nombre_completo AS opero_nombre, ue.nombre_completo AS entrega_log_nombre
       FROM Renovaciones_Log rl
       LEFT JOIN Usuarios uo ON uo.id = rl.cobrador_opero_id
       LEFT JOIN Usuarios ue ON ue.id = rl.cobrador_entrega_id
       WHERE rl.prestamo_nuevo_id = ? AND (rl.deleted_at IS NULL OR rl.deleted_at = '')
       ORDER BY rl.fecha_renovacion DESC`,
      [nuevo.id]
    );
    console.log('\n=== LOG RENOVACION ===');
    console.log(JSON.stringify(logs, null, 2));

    const [pagos] = await p.query(
      `SELECT pg.*, u.nombre_completo AS cobrador_pago, op.nombre_completo AS operador_nombre
       FROM Pagos pg
       LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
       LEFT JOIN Usuarios op ON op.id = pg.operador_id
       WHERE pg.prestamo_id IN (?, ?) AND pg.deleted_at IS NULL
       ORDER BY pg.fecha_pago DESC`,
      [nuevo.id, nuevo.renovacion_previa_id]
    );
    console.log('\n=== PAGOS (nuevo + anterior) ===');
    console.log(JSON.stringify(pagos, null, 2));
  }

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

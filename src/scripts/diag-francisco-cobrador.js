require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const mysql = require('mysql2/promise');

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });

  const [u] = await conn.query(
    `SELECT id, nombre_completo, rol, telefono FROM Usuarios WHERE id = ?`,
    ['COB-mq879bqw']
  );
  console.log('Cobrador asignado al cliente:', JSON.stringify(u[0], null, 2));

  // Verificar tasa típica de la carga: otros préstamos con 22 semanas
  const [peers] = await conn.query(
    `SELECT COUNT(*) n,
            ROUND(AVG(tasa_interes_aplicada),4) avg_tasa,
            MIN(tasa_interes_aplicada) min_tasa,
            MAX(tasa_interes_aplicada) max_tasa
     FROM Prestamos
     WHERE plazo_semanas = 22 AND deleted_at IS NULL`
  );
  console.log('Prestamos 22 sem:', peers[0]);

  const [sample] = await conn.query(
    `SELECT c.nombre_completo, p.monto_desembolsado, p.tasa_interes_aplicada,
            p.cobrador_registro_id, ur.nombre_completo AS registrado_por
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios ur ON ur.id = p.cobrador_registro_id
     WHERE p.plazo_semanas = 22 AND p.deleted_at IS NULL
     ORDER BY p.fecha_desembolso DESC LIMIT 8`
  );
  console.log('Muestra 22 sem:', JSON.stringify(sample, null, 2));

  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

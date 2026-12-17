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
  const [[g]] = await p.query(
    `SELECT g.id, g.cobrador_id, g.operador_id, g.motivo, g.fecha_gestion, g.latitud, g.longitud,
            g.registrado_por_admin,
            uc.nombre_completo AS quien_cobrador,
            uo.nombre_completo AS quien_operador,
            c.nombre_completo AS cliente,
            ua.nombre_completo AS cobrador_asignado
     FROM Gestiones_No_Pago g
     LEFT JOIN Usuarios uc ON uc.id = g.cobrador_id
     LEFT JOIN Usuarios uo ON uo.id = g.operador_id
     LEFT JOIN Prestamos pr ON pr.id = g.prestamo_id
     LEFT JOIN Clientes c ON c.id = pr.cliente_id
     LEFT JOIN Usuarios ua ON ua.id = c.cobrador_id
     WHERE g.id = 'ac7e8cca-f329-4a9b-957e-5c9166e41f2e'`
  );
  console.log(JSON.stringify(g, null, 2));
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

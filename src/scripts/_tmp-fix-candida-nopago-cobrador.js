require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');

/** El no pago lo hizo Álvaro; luego reasignaron CC-329 a Accner.
 *  El API de producción que usa la app aún filtra por g.cobrador_id,
 *  así que reasignamos la gestión al cobrador actual de la cartera. */
const GESTION_ID = 'ac7e8cca-f329-4a9b-957e-5c9166e41f2e';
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

  const [r] = await p.query(
    `UPDATE Gestiones_No_Pago
     SET cobrador_id = ?, updated_at = NOW()
     WHERE id = ?`,
    [ACNER, GESTION_ID]
  );

  const [[g]] = await p.query(
    `SELECT g.id, g.cobrador_id, g.operador_id, uc.nombre_completo AS cobrador, uo.nombre_completo AS operador, g.motivo
     FROM Gestiones_No_Pago g
     LEFT JOIN Usuarios uc ON uc.id = g.cobrador_id
     LEFT JOIN Usuarios uo ON uo.id = g.operador_id
     WHERE g.id = ?`,
    [GESTION_ID]
  );

  console.log(JSON.stringify({ affected: r.affectedRows, gestion: g }, null, 2));
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

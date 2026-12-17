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
  await conn.query(
    `UPDATE Clientes SET direccion = REPLACE(direccion, 'Pasi+on', 'Pasión'), updated_at = NOW()
     WHERE id = 'CC-253'`
  );
  const [all] = await conn.query(
    `SELECT id, nombre_completo, direccion, actividad_economica, telefono
     FROM Clientes
     WHERE id IN ('CC-192','CC-253','CC-254','CC-255','CC-256','CC-257','CC-258','CC-259','CC-260','CC-261')
     ORDER BY id`
  );
  console.log(JSON.stringify(all, null, 2));
  const [[q]] = await conn.query(
    `SELECT COUNT(*) n FROM Clientes
     WHERE deleted_at IS NULL AND (direccion IS NULL OR TRIM(direccion) = '')`
  );
  console.log('quedan sin dir', q.n);
  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

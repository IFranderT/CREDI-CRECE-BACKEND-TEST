require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

(async () => {
  const [cob] = await query(
    `SELECT COUNT(*) AS n FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id
     WHERE r.nombre = 'COBRADOR' AND u.activo = 1`
  );
  const [roles] = await query(
    `SELECT r.nombre, COUNT(*) AS n FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id
     WHERE u.activo = 1
     GROUP BY r.nombre`
  );
  const [avgPagos] = await query(
    `SELECT ROUND(AVG(n),1) AS avg_n, MAX(n) AS max_n, SUM(n) AS total_30d
     FROM (
       SELECT DATE(CONVERT_TZ(fecha_pago,'+00:00','-06:00')) AS d, COUNT(*) AS n
       FROM Pagos
       WHERE deleted_at IS NULL AND fecha_pago >= DATE_SUB(NOW(), INTERVAL 30 DAY)
       GROUP BY d
     ) t`
  );
  const [size] = await query(
    `SELECT ROUND(SUM(DATA_LENGTH+INDEX_LENGTH)/1024/1024, 3) AS total_mb,
            ROUND(SUM(DATA_LENGTH+INDEX_LENGTH)/1024/1024/1024, 4) AS total_gb
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE='BASE TABLE'`
  );
  console.log(
    JSON.stringify(
      {
        fecha: new Date().toISOString(),
        size,
        cobradores_activos: Number(cob.n),
        usuarios_por_rol: roles,
        pagos_30d: avgPagos,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

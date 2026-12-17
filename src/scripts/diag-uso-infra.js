/**
 * READ-ONLY: volumen BD + estimación de uso vs free tiers.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

(async () => {
  const tables = await query(`
    SELECT TABLE_NAME AS tabla,
           TABLE_ROWS AS filas_est,
           ROUND(DATA_LENGTH/1024/1024, 3) AS data_mb,
           ROUND(INDEX_LENGTH/1024/1024, 3) AS index_mb,
           ROUND((DATA_LENGTH+INDEX_LENGTH)/1024/1024, 3) AS total_mb,
           ROUND(AVG_ROW_LENGTH,0) AS avg_row
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE='BASE TABLE'
    ORDER BY (DATA_LENGTH+INDEX_LENGTH) DESC`);

  const counts = {};
  for (const t of tables) {
    try {
      const [r] = await query(`SELECT COUNT(*) AS n FROM \`${t.tabla}\``);
      counts[t.tabla] = Number(r.n);
    } catch {
      counts[t.tabla] = null;
    }
  }

  const [tot] = await query(`
    SELECT
      ROUND(SUM(DATA_LENGTH)/1024/1024, 3) AS data_mb,
      ROUND(SUM(INDEX_LENGTH)/1024/1024, 3) AS index_mb,
      ROUND(SUM(DATA_LENGTH+INDEX_LENGTH)/1024/1024, 3) AS total_mb,
      ROUND(SUM(DATA_LENGTH+INDEX_LENGTH)/1024/1024/1024, 4) AS total_gb
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE='BASE TABLE'`);

  const [cartera] = await query(`
    SELECT
      (SELECT COUNT(*) FROM Clientes WHERE deleted_at IS NULL) AS clientes,
      (SELECT COUNT(*) FROM Prestamos WHERE deleted_at IS NULL AND estado='Activo') AS activos,
      (SELECT COUNT(*) FROM Prestamos WHERE deleted_at IS NULL) AS prestamos,
      (SELECT COUNT(*) FROM Pagos WHERE deleted_at IS NULL) AS pagos,
      (SELECT COUNT(*) FROM Cuotas_Calendario WHERE deleted_at IS NULL) AS cuotas,
      (SELECT COUNT(*) FROM Gestiones_No_Pago WHERE deleted_at IS NULL) AS gestiones,
      (SELECT COUNT(*) FROM Usuarios WHERE deleted_at IS NULL OR deleted_at IS NULL) AS usuarios,
      (SELECT COUNT(*) FROM Cierre_Caja) AS cierres
  `);

  // Growth proxies
  const pagosPorDia = await query(`
    SELECT DATE(CONVERT_TZ(fecha_pago,'+00:00','-06:00')) AS dia,
           COUNT(*) AS n, ROUND(SUM(monto_pagado),2) AS monto
    FROM Pagos WHERE deleted_at IS NULL AND fecha_pago >= DATE_SUB(NOW(), INTERVAL 14 DAY)
    GROUP BY dia ORDER BY dia DESC`);

  const cuotasPorPrestamo = await query(`
    SELECT ROUND(AVG(n),1) AS avg_cuotas, MAX(n) AS max_cuotas
    FROM (
      SELECT prestamo_id, COUNT(*) AS n FROM Cuotas_Calendario
      WHERE deleted_at IS NULL GROUP BY prestamo_id
    ) t`);

  console.log(JSON.stringify({
    db: process.env.DB_NAME || process.env.TIDB_NAME,
    host: (process.env.DB_HOST || '').replace(/^(.{20}).*/, '$1…'),
    size: tot,
    cartera,
    cuotasPorPrestamo: cuotasPorPrestamo[0],
    tablas: tables.map((t) => ({
      tabla: t.tabla,
      filas_reales: counts[t.tabla],
      filas_est: Number(t.filas_est || 0),
      total_mb: Number(t.total_mb || 0),
      data_mb: Number(t.data_mb || 0),
      index_mb: Number(t.index_mb || 0),
    })),
    pagos_14d: pagosPorDia,
  }, null, 2));

  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

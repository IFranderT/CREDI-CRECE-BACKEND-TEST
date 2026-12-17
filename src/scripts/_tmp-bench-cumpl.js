require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { buildCumplimientoBatch, buildAgendaCobrador } = require('../utils/agendaCobrador');

(async () => {
  const pool = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });
  const query = async (sql, params = []) => {
    const [r] = await pool.query(sql, params);
    return r;
  };
  const cobradores = await query(
    `SELECT u.id, u.nombre_completo, r.nombre AS rol FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id WHERE r.nombre='COBRADOR' AND u.activo=1`
  );
  const t0 = Date.now();
  const batch = await buildCumplimientoBatch(query, cobradores, '2026-10-17', {
    incluirVisitas: false,
    incluirGps: false,
  });
  const t1 = Date.now();
  const acner = cobradores.find((c) => /acner/i.test(c.nombre_completo));
  const t2 = Date.now();
  const uno = await buildAgendaCobrador(query, acner.id, '2026-10-17', { incluirGps: false });
  const t3 = Date.now();
  const sample = (uno.agenda || [])[0];
  const fila = batch.cobradores.find((c) => c.cobrador_id === acner.id);
  console.log(
    JSON.stringify(
      {
        batch_ms: t1 - t0,
        detalle_ms: t3 - t2,
        cobradores: batch.cobradores.length,
        acner: {
          total: fila?.total_visitas,
          visitadas: fila?.visitadas,
          pendiente: fila?.pendiente,
          gps: fila?.gps,
        },
        visita_tiene_gps: sample ? 'cumple_gps' in sample || 'gps_estado' in sample : null,
        visitas_count: (uno.agenda || []).length,
        sample_keys: sample ? Object.keys(sample).sort() : null,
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

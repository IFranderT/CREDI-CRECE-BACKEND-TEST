require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { buildAgendaCobrador, buildCumplimientoBatch } = require('../utils/agendaCobrador');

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
    const [rows] = await pool.query(sql, params);
    return rows;
  };

  const ACNER = 'COB-mq879bqw';
  const uno = await buildAgendaCobrador(query, ACNER, '2026-10-17');
  const candida = (uno.agenda || []).find(
    (v) => v.cliente_id === 'CC-329' || /candida/i.test(v.nombre_completo || '')
  );
  console.log(
    JSON.stringify(
      {
        local_code: {
          resumen: {
            total: uno.resumen.total_visitas,
            visitadas: uno.resumen.visitadas,
            pendiente: uno.resumen.pendiente,
            no_pago: uno.resumen.no_pago,
            pct: uno.resumen.porcentaje,
          },
          candida: candida
            ? {
                estado: candida.estado_visita,
                motivo: candida.motivo_no_pago,
                nombre: candida.nombre_completo,
              }
            : null,
        },
      },
      null,
      2
    )
  );

  // Hit production API if we have a token env, else skip
  const base = process.env.API_URL || process.env.EXPO_PUBLIC_API_URL || 'https://credi-crece-api-2026-theta.vercel.app';
  try {
    const url = `${base.replace(/\/$/, '')}/api/admin/cumplimiento-ruta?fecha=2026-10-17&cobrador_id=${ACNER}&detalle=1`;
    const res = await fetch(url, {
      headers: {
        ...(process.env.ADMIN_BEARER ? { Authorization: `Bearer ${process.env.ADMIN_BEARER}` } : {}),
      },
    });
    const body = await res.json().catch(() => ({}));
    const fila = body?.data?.cobradores?.[0];
    const v = (fila?.visitas || []).find((x) => x.cliente_id === 'CC-329' || /candida/i.test(x.nombre_completo || ''));
    console.log(
      JSON.stringify(
        {
          prod_status: res.status,
          prod: {
            resumen: fila
              ? {
                  total: fila.total_visitas,
                  visitadas: fila.visitadas,
                  pendiente: fila.pendiente,
                  no_pago: fila.no_pago,
                  pct: fila.porcentaje,
                }
              : body,
            candida: v
              ? { estado: v.estado_visita, motivo: v.motivo_no_pago, nombre: v.nombre_completo }
              : null,
          },
        },
        null,
        2
      )
    );
  } catch (e) {
    console.log('prod_fetch_error', e.message);
  }

  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

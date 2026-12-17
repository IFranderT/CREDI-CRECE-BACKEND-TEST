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

  const [[c]] = await p.query(
    `SELECT id, nombre_completo, cobrador_id, updated_at, created_at
     FROM Clientes WHERE id = 'CC-329'`
  );
  const [[u]] = await p.query(`SELECT nombre_completo FROM Usuarios WHERE id = ?`, [c.cobrador_id]);

  // Ruta actual
  const [rutas] = await p.query(
    `SELECT rc.ruta_id, rc.orden_visita, r.nombre, r.cobrador_id, u.nombre_completo AS cobrador_ruta
     FROM Ruta_Clientes rc
     JOIN Rutas r ON r.id = rc.ruta_id
     LEFT JOIN Usuarios u ON u.id = r.cobrador_id
     WHERE rc.cliente_id = 'CC-329'`
  );

  // Gestion no pago
  const [[g]] = await p.query(
    `SELECT id, cobrador_id, operador_id, motivo, fecha_gestion, updated_at
     FROM Gestiones_No_Pago WHERE id = 'ac7e8cca-f329-4a9b-957e-5c9166e41f2e'`
  );
  const [[ug]] = await p.query(`SELECT nombre_completo FROM Usuarios WHERE id = ?`, [g.cobrador_id]);

  // Prestamo
  const [[pr]] = await p.query(
    `SELECT id, fecha_desembolso, updated_at, numero_recibo_fisico
     FROM Prestamos WHERE cliente_id = 'CC-329' AND deleted_at IS NULL ORDER BY fecha_desembolso DESC LIMIT 1`
  );

  // Auditoria si existe
  let audit = [];
  try {
    const [a] = await p.query(
      `SELECT * FROM Auditoria
       WHERE (entidad_id = 'CC-329' OR detalle LIKE '%CC-329%' OR detalle LIKE '%Candida%')
       ORDER BY created_at DESC LIMIT 20`
    );
    audit = a;
  } catch (e) {
    audit = [{ note: e.message }];
  }

  let logs = [];
  try {
    const [l] = await p.query(
      `SHOW TABLES LIKE '%Audit%'`
    );
    logs = l;
  } catch (_) {}

  let historialAsig = [];
  try {
    const [h] = await p.query(
      `SHOW TABLES LIKE '%Asign%'`
    );
    historialAsig = h;
  } catch (_) {}

  console.log(
    JSON.stringify(
      {
        cliente: { ...c, cobrador_actual: u.nombre_completo },
        rutas,
        gestion: { ...g, quien: ug.nombre_completo },
        prestamo: pr,
        tablas_audit: logs,
        tablas_asign: historialAsig,
        audit_sample: audit.slice(0, 5),
      },
      null,
      2
    )
  );
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

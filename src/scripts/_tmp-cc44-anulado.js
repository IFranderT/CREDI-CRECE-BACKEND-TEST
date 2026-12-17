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

  // Todos los pagos CC-44 aunque deleted
  const [all] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, pg.updated_at,
            pg.cobrador_id, pg.operador_id, pg.registrado_por_admin, pg.tipo_cobro,
            pg.editado_por_admin_at, pg.is_synced, pr.id AS prestamo_id, pr.estado,
            u.nombre_completo AS quien_cobro, uo.nombre_completo AS operador
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
     WHERE pr.cliente_id = 'CC-44'
     ORDER BY COALESCE(pg.deleted_at, pg.fecha_pago) DESC
     LIMIT 30`
  );
  console.log('=== TODOS pagos CC-44 (incl. borrados) ===');
  console.log(JSON.stringify(all, null, 2));

  // Tablas de auditoría / anulación
  const [tables] = await p.query(`SHOW TABLES`);
  const names = tables.map((t) => Object.values(t)[0]);
  const auditish = names.filter((n) =>
    /audit|historial|log|anul|delete|correccion|evento/i.test(n)
  );
  console.log('=== tablas posibles auditoría ===', auditish);

  for (const t of auditish) {
    try {
      const [cols] = await p.query(`SHOW COLUMNS FROM \`${t}\``);
      const fields = cols.map((c) => c.Field).join(',');
      if (!/cliente|pago|prestamo|cc-44|monto/i.test(fields) && !/payload|detalle|json|data/i.test(fields)) {
        continue;
      }
      // buscar menciones CC-44 o prestamo activo
      const colList = cols.map((c) => c.Field);
      const textCols = colList.filter((f) =>
        /cliente|nombre|detalle|payload|json|data|motivo|comentario|descripcion|id/i.test(f)
      );
      if (!textCols.length) continue;

      // query flexible
      let sql = `SELECT * FROM \`${t}\` WHERE 1=0`;
      const params = [];
      const ors = [];
      for (const f of textCols.slice(0, 8)) {
        ors.push(`CAST(\`${f}\` AS CHAR) LIKE ?`);
        params.push('%CC-44%');
      }
      ors.push(`CAST(\`${textCols[0]}\` AS CHAR) LIKE ?`);
      params.push('%92d514e5%');
      sql = `SELECT * FROM \`${t}\` WHERE (${ors.join(' OR ')}) ORDER BY 1 DESC LIMIT 10`;
      const [rows] = await p.query(sql, params);
      if (rows.length) {
        console.log(`\n=== hits en ${t} ===`);
        console.log(JSON.stringify(rows, null, 2).slice(0, 3000));
      }
    } catch (e) {
      // ignore
    }
  }

  // Pagos borrados hoy en cartera Alvaro (por si confundieron cliente)
  const [delHoy] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, pg.operador_id,
            pg.cobrador_id, c.id AS cliente_id, c.nombre_completo,
            u.nombre_completo AS quien_cobro, uo.nombre_completo AS operador
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
     WHERE pg.deleted_at IS NOT NULL
       AND DATE(pg.deleted_at) >= '2026-10-15'
       AND (c.cobrador_id = 'COB-mq879qxc' OR pg.cobrador_id = 'COB-mq879qxc' OR c.id = 'CC-44')
     ORDER BY pg.deleted_at DESC
     LIMIT 40`
  );
  console.log('\n=== pagos anulados 15-16 oct cartera/Alvaro ===');
  console.log(JSON.stringify(delHoy, null, 2));

  // Buscar Kathering en pagos recientes aunque otro codigo
  const [nom] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, c.id, c.nombre_completo,
            u.nombre_completo AS quien
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE (c.nombre_completo LIKE '%ACU%' OR c.nombre_completo LIKE '%KATHER%')
       AND pg.fecha_pago >= '2026-10-14'
     ORDER BY pg.fecha_pago DESC`
  );
  console.log('\n=== Kather/Acuña desde 14 oct (vivos o no) ===');
  console.log(JSON.stringify(nom, null, 2));

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

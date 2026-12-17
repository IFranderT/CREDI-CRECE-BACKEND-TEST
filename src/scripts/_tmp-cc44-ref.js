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

  const ref = '0EA61B07';
  const like = `%${ref}%`;
  const likeLower = `%${ref.toLowerCase()}%`;

  // Buscar en Pagos por id parcial
  const [byId] = await p.query(
    `SELECT pg.*, c.id AS cliente_id, c.nombre_completo
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pg.id LIKE ? OR pg.id LIKE ? OR LOWER(pg.id) LIKE ?`,
    [`${ref}%`, `%${ref}%`, likeLower]
  );
  console.log('=== Pagos por id ref ===', byId);

  // Cualquier id que empiece como UUID corto usado en recibos
  const [byPrefix] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, pg.cobrador_id,
            pg.is_synced, pg.updated_at, c.id AS cliente_id, c.nombre_completo
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE REPLACE(pg.id,'-','') LIKE ? OR pg.id LIKE ?
     ORDER BY pg.fecha_pago DESC LIMIT 20`,
    [`${ref.toLowerCase()}%`, `${ref.toLowerCase()}%`]
  );
  console.log('=== Pagos prefix ===', byPrefix);

  // Monto 2000 CC-44 cualquier fecha reciente
  const [m2000] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, pg.cobrador_id,
            pg.is_synced, pg.updated_at, pg.tipo_cobro, c.id, c.nombre_completo
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE c.id = 'CC-44' AND pg.monto_pagado = 2000
     ORDER BY pg.fecha_pago DESC`
  );
  console.log('=== CC-44 monto 2000 ===', m2000);

  // Pagos Alvaro alrededor de 14:53 hora NI = 20:53 UTC approx
  const [ventana] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, c.id, c.nombre_completo
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pg.cobrador_id = 'COB-mq879qxc'
       AND pg.fecha_pago BETWEEN '2026-10-16 19:00:00' AND '2026-10-16 23:00:00'
     ORDER BY pg.fecha_pago`
  );
  console.log('=== Alvaro 1-5pm NI aprox (UTC) ===');
  console.log(JSON.stringify(ventana, null, 2));

  // Estado actual prestamo
  const [[pr]] = await p.query(
    `SELECT id, saldo_pendiente, monto_total_pagar, updated_at, is_synced, estado
     FROM Prestamos WHERE id='92d514e5-d26c-4e77-9b89-8f5edd2b0a5b'`
  );
  console.log('=== prestamo activo ahora ===', pr);

  // Buscar ref en todas las tablas texto
  const [tables] = await p.query('SHOW TABLES');
  const names = tables.map((t) => Object.values(t)[0]);
  for (const t of ['Pagos', 'Prestamos', 'Clientes', 'Solicitudes_Correccion_Cobro', 'Cierre_Caja']) {
    if (!names.includes(t)) continue;
    const [cols] = await p.query(`SHOW COLUMNS FROM \`${t}\``);
    const charCols = cols.filter((c) => /char|text|json|uuid|varchar/i.test(c.Type)).map((c) => c.Field);
    if (!charCols.length) continue;
    const ors = charCols.map((f) => `\`${f}\` LIKE ?`).join(' OR ');
    const params = charCols.map(() => like);
    try {
      const [hits] = await p.query(`SELECT * FROM \`${t}\` WHERE ${ors} LIMIT 5`, params);
      if (hits.length) {
        console.log(`=== HIT ${t} ===`, JSON.stringify(hits, null, 2).slice(0, 1500));
      }
    } catch (_) {}
  }

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

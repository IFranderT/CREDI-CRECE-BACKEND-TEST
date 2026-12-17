require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');

const HOY = '2026-10-20';
const REF = 'E704F1F5';

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });
  const { inicio, fin } = rangoDiaLocal(HOY);

  const [cli] = await p.query(
    `SELECT id, nombre_completo, cobrador_id, telefono, cedula
     FROM Clientes
     WHERE id = 'CC-305' OR cedula LIKE '1612802001008%' OR nombre_completo LIKE '%Alex%Rizo%'`
  );
  console.log('CLIENTE', JSON.stringify(cli, null, 2));
  const cid = cli[0]?.id || 'CC-305';

  const [pr] = await p.query(
    `SELECT id, estado, saldo_pendiente, monto_total_pagar, cuota_semanal_base,
            fecha_desembolso, deleted_at, is_synced
     FROM Prestamos WHERE cliente_id = ? AND deleted_at IS NULL
     ORDER BY fecha_desembolso DESC`,
    [cid]
  );
  console.log('PRESTAMOS', JSON.stringify(pr, null, 2));

  const [pagos] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.cobrador_id,
            pg.operador_id, pg.deleted_at, pg.registrado_por_admin, pg.prestamo_id, pg.is_synced,
            uc.nombre_completo AS cobrador, uo.nombre_completo AS operador
     FROM Pagos pg
     LEFT JOIN Usuarios uc ON uc.id = pg.cobrador_id
     LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
     WHERE pg.prestamo_id IN (SELECT id FROM Prestamos WHERE cliente_id = ?)
     ORDER BY pg.fecha_pago DESC LIMIT 20`,
    [cid]
  );
  console.log('PAGOS_CLIENTE', JSON.stringify(pagos, null, 2));

  const [byRef] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, pg.prestamo_id,
            pg.cobrador_id, c.id AS cliente_id, c.nombre_completo
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pg.id LIKE ? OR pg.id LIKE ?`,
    [`${REF}%`, `${REF.toLowerCase()}%`]
  );
  console.log('POR_REF', JSON.stringify(byRef, null, 2));

  const [all2272] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, c.id AS cliente,
            c.nombre_completo, pg.cobrador_id
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND ABS(pg.monto_pagado - 2272) < 0.05`,
    [inicio, fin]
  );
  console.log('TODOS_2272_HOY', JSON.stringify(all2272, null, 2));

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

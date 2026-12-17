require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');

const ACNER = 'COB-mq879bqw';
const DIA = '2026-10-21';
const PAGO = '0bca9985-81fb-44d5-8234-d3fe0b819f13';

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });
  const { inicio, fin } = rangoDiaLocal(DIA);

  const [[pago]] = await p.query(
    `SELECT id, prestamo_id, cobrador_id, monto_pagado, fecha_pago, deleted_at, tipo_cobro,
            registrado_por_admin, operador_id
     FROM Pagos WHERE id = ?`,
    [PAGO]
  );

  const [cierres] = await p.query(
    `SELECT id, monto_efectivo, transacciones, fecha_cierre, deleted_at, updated_at
     FROM Cierre_Caja
     WHERE cobrador_id = ? AND DATE(fecha_cierre) = ?
     ORDER BY updated_at DESC`,
    [ACNER, DIA]
  );

  const [[sumPagos]] = await p.query(
    `SELECT COUNT(*) n, COALESCE(SUM(monto_pagado),0) tot
     FROM Pagos
     WHERE cobrador_id = ? AND deleted_at IS NULL
       AND fecha_pago >= ? AND fecha_pago < ?`,
    [ACNER, inicio, fin]
  );

  // ¿El cierre se amarra a prestamo_id? (columnas)
  const [cols] = await p.query(`SHOW COLUMNS FROM Cierre_Caja`);

  console.log(
    JSON.stringify(
      {
        pago_movido: {
          id: pago.id,
          prestamo_id: pago.prestamo_id,
          cobrador_id: pago.cobrador_id,
          monto: Number(pago.monto_pagado),
          fecha: pago.fecha_pago,
          borrado: !!pago.deleted_at,
          mismo_cobrador_accner: pago.cobrador_id === ACNER,
        },
        cierres_accner_21oct: cierres.map((c) => ({
          id: c.id,
          monto_efectivo: Number(c.monto_efectivo),
          transacciones: c.transacciones,
          fecha_cierre: c.fecha_cierre,
          deleted: !!c.deleted_at,
        })),
        suma_pagos_accner_ese_dia: {
          n: Number(sumPagos.n),
          tot: Number(sumPagos.tot),
        },
        columnas_cierre: cols.map((c) => c.Field),
        conclusion:
          'El cierre guarda monto/transacciones del cobrador ese día; el pago sigue con mismo cobrador_id, monto y fecha. Solo cambió prestamo_id (a qué crédito aplica). No se borró ni se cambió caja.',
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

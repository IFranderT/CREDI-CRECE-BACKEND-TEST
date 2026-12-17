require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { validarReasignacionCobrador } = require('../utils/reasignacionCobrador');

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

  // Simula: Accner es actual; intentar "devolver" a Álvaro no aplica.
  // Simula bloqueo: cobrador anterior Álvaro con gestión hoy → aunque ya está en Accner,
  // validamos prev=Alvaro next=Accner como si aún no se hubiera reasignado.
  const ALVARO = 'COB-mq879qxc';
  const ACNER = 'COB-mq879bqw';

  const r1 = await validarReasignacionCobrador(query, {
    clienteId: 'CC-329',
    cobradorAnteriorId: ALVARO,
    cobradorNuevoId: ACNER,
    fecha: '2026-10-17',
  });
  console.log('Alvaro->Accner (con gestion Alvaro):', r1);

  const r2 = await validarReasignacionCobrador(query, {
    clienteId: 'CC-329',
    cobradorAnteriorId: ACNER,
    cobradorNuevoId: ALVARO,
    fecha: '2026-10-17',
  });
  console.log('Accner->Alvaro (gestion ahora en Accner id):', r2);

  // Cliente sin gestion de Alvaro hoy (pick one from Accner without)
  const libres = await query(
    `SELECT c.id, c.nombre_completo FROM Clientes c
     WHERE c.cobrador_id = ? AND c.deleted_at IS NULL
       AND c.id NOT IN (
         SELECT p.cliente_id FROM Prestamos p
         INNER JOIN Gestiones_No_Pago g ON g.prestamo_id = p.id
         WHERE g.deleted_at IS NULL AND DATE(g.fecha_gestion) = '2026-10-17'
           AND (g.cobrador_id = ? OR g.operador_id = ?)
       )
       AND c.id NOT IN (
         SELECT p.cliente_id FROM Prestamos p
         INNER JOIN Pagos pg ON pg.prestamo_id = p.id
         WHERE pg.deleted_at IS NULL AND DATE(pg.fecha_pago) = '2026-10-17'
           AND (pg.cobrador_id = ? OR pg.operador_id = ?)
       )
     LIMIT 1`,
    [ACNER, ACNER, ACNER, ACNER, ACNER]
  );
  if (libres[0]) {
    const r3 = await validarReasignacionCobrador(query, {
      clienteId: libres[0].id,
      cobradorAnteriorId: ACNER,
      cobradorNuevoId: ALVARO,
      fecha: '2026-10-17',
    });
    console.log('Sin gestion Accner hoy', libres[0].id, libres[0].nombre_completo, r3);
  }

  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

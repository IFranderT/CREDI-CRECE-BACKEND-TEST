require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');

async function main() {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: Number(process.env.DB_PORT || 4000),
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    connectionLimit: 1,
  });

  const [clientes] = await p.query(
    `SELECT * FROM Clientes WHERE deleted_at IS NULL AND (id = ? OR id = ? OR CAST(id AS CHAR) = ?)`,
    ['CC-156', 156, '156']
  );
  console.log('=== CLIENTE ===');
  console.log(JSON.stringify(clientes, null, 2));
  if (!clientes.length) {
    await p.end();
    return;
  }
  const id = clientes[0].id;

  const [cols] = await p.query('SHOW COLUMNS FROM Prestamos');
  console.log('=== COLS Prestamos ===');
  console.log(cols.map((c) => c.Field).join(', '));

  const [pres] = await p.query(
    `SELECT * FROM Prestamos
     WHERE cliente_id = ? AND deleted_at IS NULL
     ORDER BY fecha_desembolso DESC, updated_at DESC, id DESC
     LIMIT 15`,
    [id]
  );
  console.log('=== PRESTAMOS ===');
  console.log(JSON.stringify(pres, null, 2));

  // última renovación = préstamo más reciente con renovacion_previa_id
  const renovs = pres.filter((x) => x.renovacion_previa_id);
  const ultimaRenov = renovs[0] || null;
  const activo = pres.find((x) => String(x.estado || '').toUpperCase() === 'ACTIVO') || ultimaRenov || pres[0];

  console.log('\n=== ULTIMA RENOVACION (si hay) ===');
  console.log(JSON.stringify(ultimaRenov, null, 2));
  console.log('\n=== PRESTAMO ACTIVO / FOCO ===');
  console.log(JSON.stringify(activo, null, 2));

  if (activo) {
    const [pagos] = await p.query(
      `SELECT * FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL ORDER BY fecha_pago DESC, id DESC LIMIT 30`,
      [activo.id]
    ).catch(() => [[]]);
    console.log('\n=== PAGOS del prestamo foco (30) ===');
    console.log(JSON.stringify(pagos, null, 2));

    const antId = activo.renovacion_previa_id || null;
    if (antId) {
      const [ant] = await p.query(`SELECT * FROM Prestamos WHERE id = ?`, [antId]);
      console.log('\n=== PRESTAMO ANTERIOR (renovacion_previa_id) ===');
      console.log(JSON.stringify(ant, null, 2));
      const [pagosAnt] = await p.query(
        `SELECT * FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL ORDER BY fecha_pago DESC, id DESC LIMIT 20`,
        [antId]
      ).catch(() => [[]]);
      console.log('\n=== PAGOS del prestamo anterior (20) ===');
      console.log(JSON.stringify(pagosAnt, null, 2));
    }

    // usuarios cobradores
    const uids = [activo.cobrador_registro_id, activo.cobrador_entrega_id].filter(Boolean);
    if (uids.length) {
      const [us] = await p.query(
        `SELECT id, nombre_completo, email, rol FROM Usuarios WHERE id IN (${uids.map(() => '?').join(',')})`,
        uids
      );
      console.log('\n=== COBRADORES RELACIONADOS ===');
      console.log(JSON.stringify(us, null, 2));
    }
  }

  // tablas auxiliares de renovacion si existen
  for (const t of ['Renovaciones', 'Historial_Renovaciones', 'Prestamo_Renovaciones']) {
    try {
      const [rows] = await p.query(`SELECT * FROM ${t} WHERE cliente_id = ? OR prestamo_nuevo_id IN (SELECT id FROM Prestamos WHERE cliente_id = ?) LIMIT 20`, [id, id]);
      console.log(`\n=== ${t} ===`);
      console.log(JSON.stringify(rows, null, 2));
    } catch (_) {}
  }

  await p.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

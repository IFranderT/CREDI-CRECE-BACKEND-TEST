require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

async function main() {
  const cobradores = await query(
    `SELECT id, nombre_completo, email, activo FROM Usuarios WHERE email IN ('cobrador1','cobrador2') OR nombre_completo LIKE '%Vielka%'`
  );
  console.log('=== Cobradores ===');
  cobradores.forEach((c) => console.log(`  ${c.id} | ${c.nombre_completo} | ${c.email} | activo=${c.activo}`));

  const vielka = cobradores.find((c) => /vielka/i.test(c.nombre_completo) || c.email === 'cobrador1');
  if (!vielka) {
    console.log('No se encontró Vielka');
    return;
  }
  const cid = vielka.id;
  console.log(`\n=== Vielka ID: ${cid} ===`);

  const ruta = await query(`SELECT id, nombre, cobrador_id FROM Rutas WHERE cobrador_id = ?`, [cid]);
  console.log('\nRutas:', ruta.length ? ruta : '(ninguna)');

  const rutaClientes = await query(
    `SELECT COUNT(*) AS n FROM Ruta_Clientes rc
     JOIN Rutas r ON r.id = rc.ruta_id WHERE r.cobrador_id = ?`,
    [cid]
  );
  console.log('Clientes en Ruta_Clientes:', rutaClientes[0]?.n || 0);

  const clientesCobrador = await query(
    `SELECT COUNT(DISTINCT c.id) AS n FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.estado = 'Activo' AND p.deleted_at IS NULL
     WHERE p.cobrador_registro_id = ? OR p.cobrador_entrega_id = ?`,
    [cid, cid]
  );
  console.log('Clientes por cobrador en Prestamos:', clientesCobrador[0]?.n || 0);

  const porCedula = await query(
    `SELECT COUNT(*) AS n FROM Clientes c
     WHERE c.deleted_at IS NULL`
  );
  console.log('Total clientes BD:', porCedula[0]?.n);

  // Carga masiva suele usar cobrador en prestamo o ruta
  const prestamosActivos = await query(
    `SELECT COUNT(*) AS n FROM Prestamos WHERE estado='Activo' AND deleted_at IS NULL`
  );
  console.log('Préstamos activos:', prestamosActivos[0]?.n);

  const sample = await query(
    `SELECT p.id, p.cliente_id, p.cobrador_registro_id, p.cobrador_entrega_id, c.nombre_completo
     FROM Prestamos p JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.estado='Activo' AND p.deleted_at IS NULL LIMIT 5`
  );
  console.log('\nMuestra préstamos (cobrador_registro_id):');
  sample.forEach((r) =>
    console.log(`  ${r.cliente_id} ${r.nombre_completo} reg=${r.cobrador_registro_id} ent=${r.cobrador_entrega_id}`)
  );

  if (ruta.length) {
    const rc = await query(
      `SELECT rc.cliente_id, c.nombre_completo, rc.orden_visita
       FROM Ruta_Clientes rc JOIN Clientes c ON c.id = rc.cliente_id
       WHERE rc.ruta_id = ? ORDER BY rc.orden_visita LIMIT 5`,
      [ruta[0].id]
    );
    console.log('\nPrimeros clientes en ruta Vielka:');
    rc.forEach((r) => console.log(`  ${r.orden_visita}. ${r.cliente_id} ${r.nombre_completo}`));
  }

  // Parametros agenda
  const params = await query(`SELECT clave, LEFT(valor,200) AS v FROM Parametros_Globales WHERE clave LIKE '%COBR%' OR clave LIKE '%RUTA%'`);
  console.log('\nParámetros relacionados:', params.length);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => pool.end());

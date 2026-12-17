require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query } = require('../config/db');

(async () => {
  const ids = ['CC-260', 'CC-270', 'CC-261', 'CC-262', 'CC-263', 'CC-264', 'CC-265', 'CC-266', 'CC-267', 'CC-268', 'CC-269', 'CC-271'];
  const byId = await query(
    `SELECT c.id, c.nombre_completo, c.telefono, c.cedula, c.direccion, c.actividad_economica,
            u.nombre_completo AS cobrador, p.dias_de_cobro, p.estado, p.saldo_pendiente
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
     WHERE c.id IN (${ids.map(() => '?').join(',')}) OR c.nombre_completo LIKE '%abim%' OR c.nombre_completo LIKE '%grad%'
        OR c.nombre_completo LIKE '%isma%' OR c.nombre_completo LIKE '%carlos%antonio%'
     ORDER BY c.id`,
    ids
  );

  console.log('=== MATCH ===');
  for (const r of byId) {
    console.log(
      [
        r.id,
        r.nombre_completo,
        r.cobrador,
        r.dias_de_cobro,
        `tel=${r.telefono || ''}`,
        `act=${r.actividad_economica || ''}`,
        `dir=${(r.direccion || '').slice(0, 70)}`,
        `ced=${r.cedula || ''}`,
        `saldo=${r.saldo_pendiente}`,
      ].join(' | ')
    );
  }

  // Also fuzzy around 260-280
  const rango = await query(`
    SELECT c.id, c.nombre_completo, u.nombre_completo AS cobrador, p.dias_de_cobro,
           c.telefono, LEFT(IFNULL(c.direccion,''),40) dir, LEFT(IFNULL(c.actividad_economica,''),30) act
    FROM Clientes c
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
    WHERE c.deleted_at IS NULL AND c.id REGEXP '^CC-2(6|7)[0-9]$'
    ORDER BY CAST(SUBSTRING(c.id,4) AS UNSIGNED)
  `);
  console.log('\n=== CC-260 a CC-279 ===');
  for (const r of rango) {
    console.log([r.id, r.nombre_completo, r.cobrador, r.dias_de_cobro, r.telefono || '-', r.act || '-', r.dir || '-'].join(' | '));
  }

  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

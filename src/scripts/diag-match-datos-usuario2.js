require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query } = require('../config/db');

(async () => {
  const patterns = [
    '%ismael%',
    '%gradis%',
    '%abimeleth%',
    '%abimelec%',
    '%carlos%lopez%',
    '%antonio lopez%',
    '%dorado%',
    '%santo domingo%',
    '%panteoncito%',
    '%esquipulas%',
  ];

  for (const n of patterns) {
    const rows = await query(
      `SELECT c.id, c.nombre_completo, u.nombre_completo AS cob,
              p.dias_de_cobro, c.telefono,
              LEFT(IFNULL(c.direccion,''), 50) AS dir
       FROM Clientes c
       LEFT JOIN Usuarios u ON u.id = c.cobrador_id
       LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.estado = 'Activo' AND p.deleted_at IS NULL
       WHERE c.deleted_at IS NULL
         AND (c.nombre_completo LIKE ? OR IFNULL(c.direccion,'') LIKE ?)
       LIMIT 20`,
      [n, n]
    );
    if (rows.length) {
      console.log('QUERY', n);
      for (const r of rows) {
        console.log(' ', [r.id, r.nombre_completo, r.cob, r.dias_de_cobro, r.telefono || '', r.dir].join(' | '));
      }
    } else {
      console.log('QUERY', n, '→ 0');
    }
  }

  const rutas = await query(
    `SELECT r.id, r.nombre, u.nombre_completo AS cobrador
     FROM Rutas r
     LEFT JOIN Usuarios u ON u.id = r.cobrador_id
     WHERE r.deleted_at IS NULL AND r.activa = 1`
  );
  console.log('\nRUTAS ACTIVAS');
  for (const r of rutas) console.log(r);

  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

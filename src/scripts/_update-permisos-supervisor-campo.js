/**
 * Amplía permisos SUPERVISOR en TiDB con acciones de modo campo.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { query, pool } = require('../config/db');
const { PERMISOS_DEFAULT } = require('../config/permisos');

(async () => {
  const rows = await query(`SELECT valor FROM Parametros_Globales WHERE clave = 'PERMISOS_ROLES'`);
  let p = rows[0]?.valor ? JSON.parse(rows[0].valor) : { ...PERMISOS_DEFAULT };
  const set = new Set([...(p.SUPERVISOR || []), ...PERMISOS_DEFAULT.SUPERVISOR]);
  p.SUPERVISOR = [...set];
  p.ADMIN = ['*'];
  await query(
    `INSERT INTO Parametros_Globales (id, clave, valor, descripcion, is_synced)
     VALUES (?, 'PERMISOS_ROLES', ?, 'Permisos por rol', 1)
     ON DUPLICATE KEY UPDATE valor = VALUES(valor)`,
    [uuidv4(), JSON.stringify(p)]
  );
  console.log('SUPERVISOR permisos:', p.SUPERVISOR);
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

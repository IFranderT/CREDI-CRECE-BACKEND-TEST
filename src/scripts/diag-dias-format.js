require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query } = require('../config/db');

(async () => {
  const r = await query(`
    SELECT id, cliente_id, dias_de_cobro,
           CAST(dias_de_cobro AS CHAR) AS dias_str
    FROM Prestamos
    WHERE cliente_id IN ('CC-260','CC-11','CC-273','CC-270')
      AND deleted_at IS NULL
    LIMIT 10
  `);
  console.log(JSON.stringify(r, null, 2));

  const c = await query(`
    SELECT id, telefono, direccion, actividad_economica
    FROM Clientes
    WHERE id IN ('CC-260','CC-270','CC-271','CC-273','CC-276')
  `);
  console.log('clientes', JSON.stringify(c, null, 2));

  const cols = await query(`SHOW COLUMNS FROM Prestamos LIKE 'dias_de_cobro'`);
  console.log('col', cols);

  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

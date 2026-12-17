/**
 * Lista clientes con cédula, teléfono o dirección incompletos.
 *   node src/scripts/listar-clientes-datos-faltantes.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

(async () => {
  const rows = await query(`
    SELECT
      c.id AS codigo,
      c.nombre_completo,
      COALESCE(u.nombre_completo, c.cobrador_id) AS cobrador,
      CASE
        WHEN c.cedula IS NULL OR TRIM(c.cedula) = ''
          OR TRIM(c.cedula) IN ('0','N/A','n/a','-')
          OR UPPER(c.cedula) LIKE 'SIN-DOC%'
          OR UPPER(c.cedula) LIKE 'TMP%'
          OR UPPER(c.cedula) LIKE 'SIN DOCUMENTO%'
          OR LENGTH(REPLACE(REPLACE(IFNULL(c.cedula,''),'-',''),' ','')) < 10
        THEN 1 ELSE 0
      END AS falta_cedula,
      CASE
        WHEN c.telefono IS NULL OR TRIM(c.telefono) = ''
          OR TRIM(c.telefono) IN ('0','00000000','N/A','n/a','-')
        THEN 1 ELSE 0
      END AS falta_telefono,
      CASE
        WHEN c.direccion IS NULL OR TRIM(c.direccion) = ''
          OR TRIM(c.direccion) IN ('N/A','n/a','-')
        THEN 1 ELSE 0
      END AS falta_direccion,
      c.cedula,
      c.telefono,
      c.direccion,
      (
        SELECT COUNT(*)
        FROM Prestamos p
        WHERE p.cliente_id = c.id
          AND p.deleted_at IS NULL
          AND UPPER(IFNULL(p.estado,'')) IN ('ACTIVO','MOROSO','RENOVADO','VENCIDO')
      ) AS prestamos_activos
    FROM Clientes c
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE c.deleted_at IS NULL
      AND (
        c.cedula IS NULL OR TRIM(c.cedula) = ''
        OR TRIM(c.cedula) IN ('0','N/A','n/a','-')
        OR UPPER(c.cedula) LIKE 'SIN-DOC%'
        OR UPPER(c.cedula) LIKE 'TMP%'
        OR UPPER(c.cedula) LIKE 'SIN DOCUMENTO%'
        OR LENGTH(REPLACE(REPLACE(IFNULL(c.cedula,''),'-',''),' ','')) < 10
        OR c.telefono IS NULL OR TRIM(c.telefono) = ''
        OR TRIM(c.telefono) IN ('0','00000000','N/A','n/a','-')
        OR c.direccion IS NULL OR TRIM(c.direccion) = ''
        OR TRIM(c.direccion) IN ('N/A','n/a','-')
      )
    ORDER BY (prestamos_activos > 0) DESC, c.id
  `);

  const map = (r) => {
    const faltan = [];
    if (Number(r.falta_cedula)) faltan.push('cedula');
    if (Number(r.falta_telefono)) faltan.push('telefono');
    if (Number(r.falta_direccion)) faltan.push('direccion');
    return {
      codigo: r.codigo,
      nombre: r.nombre_completo,
      cobrador: r.cobrador,
      faltan: faltan.join('+'),
      prestamos_activos: Number(r.prestamos_activos),
      cedula: r.cedula || '',
      telefono: r.telefono || '',
      direccion: String(r.direccion || '').slice(0, 80),
    };
  };

  const activos = rows.filter((r) => Number(r.prestamos_activos) > 0).map(map);
  const inactivos = rows.filter((r) => Number(r.prestamos_activos) <= 0).map(map);

  const countBy = (list, key) =>
    list.filter((x) => x.faltan.split('+').includes(key)).length;

  console.log(
    JSON.stringify(
      {
        total: rows.length,
        con_prestamo_activo: activos.length,
        sin_prestamo_activo: inactivos.length,
        resumen_activos: {
          falta_cedula: countBy(activos, 'cedula'),
          falta_telefono: countBy(activos, 'telefono'),
          falta_direccion: countBy(activos, 'direccion'),
        },
        activos,
        inactivos,
      },
      null,
      2
    )
  );

  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

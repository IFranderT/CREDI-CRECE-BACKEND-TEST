require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query } = require('../config/db');

(async () => {
  const total = await query(`SELECT COUNT(*) AS n FROM Clientes WHERE deleted_at IS NULL`);
  const activos = await query(`
    SELECT COUNT(DISTINCT c.id) AS n
    FROM Clientes c
    INNER JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
    WHERE c.deleted_at IS NULL
  `);

  const soloActivos = await query(`
    SELECT
      COUNT(*) AS filas_prestamo_activo,
      SUM(CASE WHEN c.telefono IS NULL OR TRIM(c.telefono) = '' OR c.telefono IN ('0','N/A','NA','-') THEN 1 ELSE 0 END) AS sin_telefono,
      SUM(CASE WHEN c.direccion IS NULL OR TRIM(c.direccion) = '' OR LOWER(TRIM(c.direccion)) IN ('s/d','sd','n/a','na','pendiente') THEN 1 ELSE 0 END) AS sin_direccion,
      SUM(CASE WHEN c.cedula IS NULL OR TRIM(c.cedula) = '' OR c.cedula IN ('0','PENDIENTE') OR c.cedula LIKE 'PENDIENTE%' THEN 1 ELSE 0 END) AS sin_cedula,
      SUM(CASE WHEN c.cobrador_id IS NULL OR TRIM(c.cobrador_id) = '' THEN 1 ELSE 0 END) AS sin_cobrador,
      SUM(CASE WHEN p.dias_de_cobro IS NULL OR TRIM(p.dias_de_cobro) = '' THEN 1 ELSE 0 END) AS sin_dias_cobro,
      SUM(CASE WHEN (c.latitud IS NULL OR c.longitud IS NULL) AND (c.latitud_cobro IS NULL OR c.longitud_cobro IS NULL) THEN 1 ELSE 0 END) AS sin_gps,
      SUM(CASE WHEN c.actividad_economica IS NULL OR TRIM(c.actividad_economica) = '' THEN 1 ELSE 0 END) AS sin_actividad
    FROM Clientes c
    INNER JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
    WHERE c.deleted_at IS NULL
  `);

  const todos = await query(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN c.telefono IS NULL OR TRIM(c.telefono) = '' OR c.telefono IN ('0','N/A','NA','-') THEN 1 ELSE 0 END) AS sin_telefono,
      SUM(CASE WHEN c.direccion IS NULL OR TRIM(c.direccion) = '' OR LOWER(TRIM(c.direccion)) IN ('s/d','sd','n/a','na','pendiente') THEN 1 ELSE 0 END) AS sin_direccion,
      SUM(CASE WHEN c.cedula IS NULL OR TRIM(c.cedula) = '' OR c.cedula IN ('0','PENDIENTE') OR c.cedula LIKE 'PENDIENTE%' THEN 1 ELSE 0 END) AS sin_cedula,
      SUM(CASE WHEN c.cobrador_id IS NULL OR TRIM(c.cobrador_id) = '' THEN 1 ELSE 0 END) AS sin_cobrador
    FROM Clientes c
    WHERE c.deleted_at IS NULL
  `);

  console.log(
    JSON.stringify(
      {
        total_clientes: total[0].n,
        con_prestamo_activo: activos[0].n,
        todos_clientes: todos[0],
        prestamos_activos: soloActivos[0],
      },
      null,
      2
    )
  );

  const lista = await query(`
    SELECT
      c.id,
      c.nombre_completo,
      u.nombre_completo AS cobrador,
      c.telefono,
      c.cedula,
      LEFT(IFNULL(c.direccion, ''), 50) AS direccion,
      p.dias_de_cobro,
      CASE WHEN c.telefono IS NULL OR TRIM(c.telefono) = '' OR c.telefono IN ('0','N/A','NA','-') THEN 1 ELSE 0 END AS falta_tel,
      CASE WHEN c.direccion IS NULL OR TRIM(c.direccion) = '' OR LOWER(TRIM(c.direccion)) IN ('s/d','sd','n/a','na','pendiente') THEN 1 ELSE 0 END AS falta_dir,
      CASE WHEN c.cedula IS NULL OR TRIM(c.cedula) = '' OR c.cedula IN ('0','PENDIENTE') OR c.cedula LIKE 'PENDIENTE%' THEN 1 ELSE 0 END AS falta_ced,
      CASE WHEN c.cobrador_id IS NULL OR TRIM(c.cobrador_id) = '' THEN 1 ELSE 0 END AS falta_cob,
      CASE WHEN p.dias_de_cobro IS NULL OR TRIM(p.dias_de_cobro) = '' THEN 1 ELSE 0 END AS falta_dias
    FROM Clientes c
    INNER JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE c.deleted_at IS NULL
      AND (
        c.telefono IS NULL OR TRIM(c.telefono) = '' OR c.telefono IN ('0','N/A','NA','-')
        OR c.direccion IS NULL OR TRIM(c.direccion) = '' OR LOWER(TRIM(c.direccion)) IN ('s/d','sd','n/a','na','pendiente')
        OR c.cedula IS NULL OR TRIM(c.cedula) = '' OR c.cedula IN ('0','PENDIENTE') OR c.cedula LIKE 'PENDIENTE%'
        OR c.cobrador_id IS NULL OR TRIM(c.cobrador_id) = ''
        OR p.dias_de_cobro IS NULL OR TRIM(p.dias_de_cobro) = ''
      )
    ORDER BY u.nombre_completo, c.nombre_completo
  `);

  console.log('\n=== ACTIVOS CON DATOS FALTANTES ===', lista.length);
  for (const r of lista) {
    const falt = [];
    if (r.falta_tel) falt.push('telefono');
    if (r.falta_dir) falt.push('direccion');
    if (r.falta_ced) falt.push('cedula');
    if (r.falta_cob) falt.push('cobrador');
    if (r.falta_dias) falt.push('dias_cobro');
    console.log(
      [
        r.id,
        r.nombre_completo,
        r.cobrador || 'SIN COBRADOR',
        falt.join('+'),
        `tel=${r.telefono || ''}`,
        `ced=${r.cedula || ''}`,
        `dias=${r.dias_de_cobro || ''}`,
        `dir=${r.direccion || ''}`,
      ].join(' | ')
    );
  }

  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

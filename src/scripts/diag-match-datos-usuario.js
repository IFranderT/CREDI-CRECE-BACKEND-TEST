require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query } = require('../config/db');

const busquedas = [
  'ismael',
  'gradis',
  'carlos antonio lopez',
  'abimeleth',
  'alioska',
  'blandon',
  'jacqueline',
];

(async () => {
  const likeParts = busquedas.map(() => `c.nombre_completo LIKE ?`).join(' OR ');
  const params = busquedas.map((b) => `%${b}%`);

  const rows = await query(
    `
    SELECT
      c.id,
      c.nombre_completo,
      c.telefono,
      c.cedula,
      c.direccion,
      c.actividad_economica,
      c.cobrador_id,
      u.nombre_completo AS cobrador,
      r.nombre AS ruta,
      r.id AS ruta_id,
      p.id AS prestamo_id,
      p.estado,
      p.dias_de_cobro,
      p.saldo_pendiente
    FROM Clientes c
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
    LEFT JOIN Ruta_Clientes rc ON rc.cliente_id = c.id
    LEFT JOIN Rutas r ON r.id = rc.ruta_id AND r.deleted_at IS NULL AND r.activa = 1
    WHERE c.deleted_at IS NULL AND (${likeParts})
    ORDER BY c.nombre_completo
  `,
    params
  );

  // Deduplicate by client+loan
  const seen = new Set();
  for (const r of rows) {
    const k = `${r.id}|${r.prestamo_id}|${r.ruta_id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const falt = [];
    if (!r.telefono || !String(r.telefono).trim() || ['0', 'N/A', 'NA', '-'].includes(String(r.telefono).trim()))
      falt.push('tel');
    if (!r.direccion || !String(r.direccion).trim()) falt.push('dir');
    if (!r.actividad_economica || !String(r.actividad_economica).trim()) falt.push('actividad');
    if (!r.dias_de_cobro || !String(r.dias_de_cobro).trim()) falt.push('dias');
    console.log(
      [
        r.id,
        r.nombre_completo,
        `cob=${r.cobrador || '-'}`,
        `ruta=${r.ruta || '-'}`,
        `dias=${r.dias_de_cobro || '-'}`,
        `tel=${r.telefono || ''}`,
        `act=${r.actividad_economica || ''}`,
        `dir=${(r.direccion || '').slice(0, 60)}`,
        falt.length ? `FALTA:${falt.join('+')}` : 'OK',
      ].join(' | ')
    );
  }

  // Also check CC-272..277 and recent Vielka/Cobrador2 gaps
  console.log('\n--- CC-272 a CC-277 ---');
  const nuevos = await query(`
    SELECT c.id, c.nombre_completo, c.telefono, c.direccion, c.actividad_economica,
           u.nombre_completo AS cobrador, p.dias_de_cobro
    FROM Clientes c
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
    WHERE c.deleted_at IS NULL AND c.id IN ('CC-272','CC-273','CC-274','CC-275','CC-276','CC-277')
    ORDER BY c.id
  `);
  for (const r of nuevos) {
    console.log(
      [r.id, r.nombre_completo, r.cobrador, r.dias_de_cobro, `tel=${r.telefono || ''}`, `act=${r.actividad_economica || ''}`, `dir=${r.direccion || ''}`].join(
        ' | '
      )
    );
  }

  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

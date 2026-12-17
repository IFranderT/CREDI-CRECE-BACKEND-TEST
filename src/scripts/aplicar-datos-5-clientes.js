require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const DIARIO = ['LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES', 'SABADO'];

const updates = [
  {
    id: 'CC-260',
    actividad_economica: 'Obrero',
    direccion: 'Comunidad El Dorado',
    dias: ['LUNES'],
  },
  {
    id: 'CC-270',
    actividad_economica: 'Vendedor ambulante',
    direccion: 'Barrio Santo Domingo, del preescolar 1 c al Este',
    dias: ['MARTES'],
  },
  {
    id: 'CC-271',
    actividad_economica: 'Mesero',
    direccion: 'Detrás del estadio de béisbol',
    dias: ['LUNES'],
  },
  {
    id: 'CC-273',
    actividad_economica: 'Vendedora ambulante',
    direccion: 'Panteoncito 1 c Norte y 1 c Oeste',
    dias: DIARIO,
    telefono: '58226911',
  },
  {
    id: 'CC-276',
    actividad_economica: 'Venta de verduras y frutas',
    direccion: 'Frente a gasolinera Esquipulas',
    dias: DIARIO,
    telefono: '57232322',
  },
];

(async () => {
  const cobradorIds = new Set();

  for (const u of updates) {
    const prev = await query(
      `SELECT id, nombre_completo, cobrador_id, telefono
       FROM Clientes WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
      [u.id]
    );
    if (!prev.length) {
      console.log('NO ENCONTRADO', u.id);
      continue;
    }
    const c = prev[0];
    if (c.cobrador_id) cobradorIds.add(c.cobrador_id);

    const tel = u.telefono != null ? u.telefono : c.telefono;
    await query(
      `UPDATE Clientes
       SET telefono = ?, direccion = ?, actividad_economica = ?, updated_at = NOW()
       WHERE id = ?`,
      [tel, u.direccion, u.actividad_economica, u.id]
    );

    const prestamos = await query(
      `SELECT id FROM Prestamos
       WHERE cliente_id = ? AND deleted_at IS NULL AND estado = 'Activo'`,
      [u.id]
    );
    const diasJson = JSON.stringify(u.dias);
    for (const p of prestamos) {
      await query(`UPDATE Prestamos SET dias_de_cobro = CAST(? AS JSON), updated_at = NOW() WHERE id = ?`, [
        diasJson,
        p.id,
      ]);
    }

    console.log(
      'OK',
      u.id,
      c.nombre_completo,
      `| tel=${tel}`,
      `| act=${u.actividad_economica}`,
      `| dias=${diasJson}`,
      `| dir=${u.direccion}`,
      `| prestamos=${prestamos.length}`
    );
  }

  const bump = await bumpCarteraVersion(null, [...cobradorIds]);
  console.log('bumpCarteraVersion', bump);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

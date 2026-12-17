require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { debeSugerirCobroEnFecha, diaCobroDeFecha } = require('../utils/diasCobro');

const HOY = '2026-08-14';

/** Form 14-ago: id → cobrador esperado del form */
const FORM = [
  // Cobrador2 / Alvaro
  { id: 9, nombre: 'Migdalia Fajardo', formCob: 'Cobrador2' },
  { id: 276, nombre: 'Jacqueline Sanchez', formCob: 'Cobrador2' },
  { id: 262, nombre: 'Itzayana romero', formCob: 'Cobrador2' },
  { id: 154, nombre: 'Leonel Gutierrez', formCob: 'Cobrador2' },
  { id: 257, nombre: 'Carina benavidez olivas', formCob: 'Cobrador2' },
  { id: 256, nombre: 'Yamileth Gutierrez', formCob: 'Cobrador2' },
  { id: 12, nombre: 'Rosario Hernandez', formCob: 'Cobrador2' },
  { id: 105, nombre: 'Yubelin ochoa', formCob: 'Cobrador2' },
  { id: 89, nombre: 'Ninoska moreno', formCob: 'Cobrador2' },
  { id: 188, nombre: 'Pedro Pablo Figueroa', formCob: 'Cobrador2' },
  { id: 259, nombre: 'Ada Francis alegria', formCob: 'Cobrador2' },
  { id: 85, nombre: 'Maritza romero', formCob: 'Cobrador2' },
  { id: 1, nombre: 'Sobeyda leyton', formCob: 'Cobrador2' },
  { id: 86, nombre: 'Juana herrera', formCob: 'Cobrador2' },
  // Cobrador1 / Accner / Vielka
  { id: 112, nombre: 'Josue Nahum Garcia', formCob: 'Cobrador1' },
  { id: 134, nombre: 'Lisbania Rubio HNA', formCob: 'Cobrador1' },
  { id: 236, nombre: 'Nicky Solis', formCob: 'Cobrador1' },
  { id: 267, nombre: 'Milagros Urbina', formCob: 'Cobrador1' },
  { id: 5, nombre: 'Victor Manuel Rodriguez', formCob: 'Cobrador1' },
  { id: 68, nombre: 'Denis Perez', formCob: 'Cobrador1' },
  { id: 11, nombre: 'Rosa Aura Cruz', formCob: 'Cobrador1' },
  { id: 153, nombre: 'Luis Amador Leon', formCob: 'Cobrador1' },
  { id: 177, nombre: 'Victoria Duarte', formCob: 'Cobrador1' },
  { id: 98, nombre: 'Elsa Centeno', formCob: 'Cobrador1' },
  { id: 274, nombre: 'Eva Espinoza Gutierrez', formCob: 'Cobrador1' },
  { id: 170, nombre: 'Sergio Torrez Guevara', formCob: 'Cobrador1' },
  { id: 275, nombre: 'Rosario zavala', formCob: 'Cobrador1' },
  { id: 203, nombre: 'Flerida avilez', formCob: 'Cobrador1' },
  { id: 33, nombre: 'Maria Lidia Ortiz', formCob: 'Cobrador1' },
  { id: 217, nombre: 'Belkis Torres', formCob: 'Cobrador1' },
  { id: 70, nombre: 'Claudia Rodriguez', formCob: 'Cobrador1' },
  { id: 55, nombre: 'Irela Massiel siles', formCob: 'Cobrador1' },
  { id: 184, nombre: 'Irela Massiel siles hna', formCob: 'Cobrador1' },
  { id: 16, nombre: 'Reyna Ramirez', formCob: 'Cobrador1' },
];

function mapFormCob(label) {
  if (label === 'Cobrador1') return 'Vielka';
  if (label === 'Cobrador2') return 'Cobrador 2';
  return label;
}

function parseDias(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const p = JSON.parse(raw);
      return Array.isArray(p) ? p : [raw];
    } catch {
      return String(raw)
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
    }
  }
  return [];
}

(async () => {
  const diaHoy = diaCobroDeFecha(HOY);
  console.log('HOY', HOY, 'diaCobro', diaHoy);

  const ids = FORM.map((f) => `CC-${f.id}`);
  const rows = await query(
    `
    SELECT c.id, c.nombre_completo, u.nombre_completo AS cobrador, u.id AS cobrador_id,
           p.dias_de_cobro, p.fecha_desembolso, p.estado, p.saldo_pendiente, p.periodicidad,
           r.nombre AS ruta
    FROM Clientes c
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
    LEFT JOIN Ruta_Clientes rc ON rc.cliente_id = c.id
    LEFT JOIN Rutas r ON r.id = rc.ruta_id AND r.deleted_at IS NULL AND r.activa = 1
    WHERE c.deleted_at IS NULL AND c.id IN (${ids.map(() => '?').join(',')})
  `,
    ids
  );

  const byId = new Map();
  for (const r of rows) byId.set(r.id, r);

  const ok = [];
  const malCob = [];
  const noToca = [];
  const sinActivo = [];
  const noExiste = [];

  for (const f of FORM) {
    const codigo = `CC-${f.id}`;
    const n = byId.get(codigo);
    const esperado = mapFormCob(f.formCob);
    if (!n) {
      noExiste.push({ ...f, codigo });
      continue;
    }
    const cobNube = n.cobrador || 'SIN COBRADOR';
    const cobOk =
      (esperado === 'Vielka' && /vielka/i.test(cobNube)) ||
      (esperado === 'Cobrador 2' && /cobrador\s*2/i.test(cobNube));

    if (!n.estado) {
      sinActivo.push({
        codigo,
        form: f.nombre,
        nube: n.nombre_completo,
        cobNube,
        esperado,
        cobOk,
      });
      continue;
    }

    const dias = parseDias(n.dias_de_cobro);
    const toca = debeSugerirCobroEnFecha(HOY, {
      dias_de_cobro: n.dias_de_cobro,
      fecha_desembolso: n.fecha_desembolso,
      periodicidad: n.periodicidad,
    });

    const row = {
      codigo,
      form: f.nombre,
      nube: n.nombre_completo,
      esperado,
      cobNube,
      cobOk,
      dias: dias.join(',') || '-',
      tocaHoy: !!toca,
      saldo: Number(n.saldo_pendiente),
      ruta: n.ruta || '-',
    };

    if (!cobOk) malCob.push(row);
    else if (!toca) noToca.push(row);
    else ok.push(row);
  }

  console.log('\n=== RESUMEN ===');
  console.log({
    total: FORM.length,
    ok_toca_y_cobrador: ok.length,
    toca_pero_cobrador_mal: malCob.filter((x) => x.tocaHoy).length,
    cobrador_mal: malCob.length,
    no_toca_hoy_cobrador_ok: noToca.length,
    sin_prestamo_activo: sinActivo.length,
    no_existe: noExiste.length,
  });

  console.log('\n=== COBRADOR MAL (form vs nube) ===', malCob.length);
  for (const r of malCob) {
    console.log(
      `${r.codigo} | form:${r.esperado} | nube:${r.cobNube} | toca:${r.tocaHoy ? 'SI' : 'NO'} | dias:${r.dias} | ${r.nube}`
    );
  }

  console.log('\n=== NO LES TOCA HOY (cobrador OK) ===', noToca.length);
  for (const r of noToca) {
    console.log(`${r.codigo} | dias:${r.dias} | cob:${r.cobNube} | ${r.nube}`);
  }

  console.log('\n=== SIN PRESTAMO ACTIVO ===', sinActivo.length);
  for (const r of sinActivo) {
    console.log(`${r.codigo} | formCob:${r.esperado} nubeCob:${r.cobNube} ok=${r.cobOk} | ${r.nube}`);
  }

  console.log('\n=== OK (toca hoy + cobrador correcto) ===', ok.length);
  for (const r of ok) {
    console.log(`${r.codigo} | ${r.cobNube} | dias:${r.dias}`);
  }

  await pool.end?.();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

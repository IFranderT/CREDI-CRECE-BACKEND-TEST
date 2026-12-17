/**
 * Cruza datos faltantes en nube vs Saldos 19082026.xlsx
 * y valida formato de cédulas del archivo (13 dígitos + letra, opcional /N).
 *
 *   node src/scripts/cruzar-datos-faltantes-vs-saldos-19082026.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { normalizarCedula, esFormatoCedulaNacional } = require('../utils/cedulaNic');

const FILE = path.join(__dirname, '../../../Saldos 19082026.xlsx');

const FALTANTES = [
  'CC-11',
  'CC-19',
  'CC-21',
  'CC-25',
  'CC-106',
  'CC-202',
  'CC-206',
  'CC-259',
  'CC-263',
  'CC-272',
  'CC-274',
  'CC-275',
  'CC-277',
  'CC-279',
  'CC-280',
];

const pick = (r, keys) => {
  for (const k of keys) {
    if (r[k] != null && String(r[k]).trim() !== '') return String(r[k]).trim();
  }
  // case-insensitive / spaced keys
  const map = {};
  for (const k of Object.keys(r)) map[String(k).toLowerCase().trim()] = r[k];
  for (const k of keys) {
    const v = map[String(k).toLowerCase().trim()];
    if (v != null && String(v).trim() !== '') return String(v).trim();
  }
  return '';
};

const stripSlash = (ced) =>
  normalizarCedula(ced).replace(/\/\d+$/, '');

const hasPhone = (t) => {
  const s = String(t || '').trim();
  return s && !['0', '00000000', 'N/A', 'n/a', '-'].includes(s);
};
const hasDir = (d) => {
  const s = String(d || '').trim();
  return s && !['N/A', 'n/a', '-'].includes(s);
};
const hasCed = (c) => {
  const n = stripSlash(c);
  return n && n !== '0' && esFormatoCedulaNacional(n);
};

(async () => {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const raw = XLSX.utils.sheet_to_json(sheet, { defval: null, raw: true });
  const cols = raw.length ? Object.keys(raw[0]) : [];

  const archivo = raw.map((r, i) => {
    const cedula = pick(r, ['cedula', 'Cedula', 'cédula', 'Cédula']);
    const nombre = pick(r, ['nombre_completo', 'nombre', 'Nombre']);
    const telefono = pick(r, [
      'telefono',
      'teléfono',
      'Telefono',
      'celular',
      'Celular',
      'tel',
      'phone',
    ]);
    const direccion = pick(r, [
      'direccion',
      'dirección',
      'Direccion',
      'domicilio',
      'Dirección',
      'dir',
    ]);
    return {
      fila: i + 2,
      cedula,
      ced_norm: normalizarCedula(cedula),
      ced_base: stripSlash(cedula),
      nombre,
      telefono,
      direccion,
    };
  }).filter((r) => r.cedula || r.nombre);

  // Index by base cedula (without /N) and by normalized full
  const byBase = new Map();
  const byFull = new Map();
  for (const a of archivo) {
    if (a.ced_base) {
      if (!byBase.has(a.ced_base)) byBase.set(a.ced_base, []);
      byBase.get(a.ced_base).push(a);
    }
    if (a.ced_norm) byFull.set(a.ced_norm, a);
  }

  // Cedulas invalidas en archivo
  const cedulasMal = [];
  for (const a of archivo) {
    const rawCed = a.cedula;
    const norm = a.ced_norm;
    if (!norm) {
      cedulasMal.push({
        fila: a.fila,
        nombre: a.nombre,
        cedula_archivo: rawCed,
        motivo: 'vacía',
        len_sin_slash: 0,
      });
      continue;
    }
    // Formato aceptado: 13 digitos + letra (+ opcional /N)
    if (!esFormatoCedulaNacional(norm)) {
      const base = a.ced_base;
      cedulasMal.push({
        fila: a.fila,
        nombre: a.nombre,
        cedula_archivo: rawCed,
        cedula_normalizada: norm,
        motivo: !base
          ? 'vacía tras normalizar'
          : base.length !== 14
            ? `longitud base ${base.length} (esperado 14: 13 dígitos + letra)`
            : !/^\d{13}[A-Z]$/.test(base)
              ? 'no es 13 dígitos + letra final'
              : 'formato inválido',
        len_sin_slash: base.length,
        termina_en_letra: /[A-Z]$/.test(base),
      });
    }
  }

  // Clientes faltantes en nube
  const cloud = await query(
    `
    SELECT
      c.id AS codigo,
      c.nombre_completo,
      c.cedula,
      c.telefono,
      c.direccion,
      COALESCE(u.nombre_completo, c.cobrador_id) AS cobrador
    FROM Clientes c
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE c.deleted_at IS NULL AND c.id IN (${FALTANTES.map(() => '?').join(',')})
    ORDER BY c.id
  `,
    FALTANTES
  );

  const cruce = cloud.map((c) => {
    const cedNube = normalizarCedula(c.cedula);
    const base = stripSlash(c.cedula);
    const esSegundo = /\/\d+$/.test(cedNube) || /\/\s*2\b/i.test(c.nombre_completo || '');

    // Buscar en archivo: exacto, luego base, luego mismo base con o sin /2
    let hits = [];
    if (cedNube && byFull.has(cedNube)) hits.push(byFull.get(cedNube));
    if (base && byBase.has(base)) hits = hits.concat(byBase.get(base));
    // también buscar cédula "0" / "0/2" por nombre aproximado
    if (!hits.length && (base === '0' || !base)) {
      const nom = String(c.nombre_completo || '')
        .toUpperCase()
        .replace(/\/\s*2\b/g, '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Z0-9]+/g, ' ')
        .trim();
      hits = archivo.filter((a) => {
        const an = String(a.nombre || '')
          .toUpperCase()
          .replace(/\/\s*2\b/g, '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^A-Z0-9]+/g, ' ')
          .trim();
        return an && (an.includes(nom.slice(0, 12)) || nom.includes(an.slice(0, 12)));
      });
    }

    // dedupe by fila
    const seen = new Set();
    hits = hits.filter((h) => {
      if (seen.has(h.fila)) return false;
      seen.add(h.fila);
      return true;
    });

    const telArch = hits.map((h) => h.telefono).find(hasPhone) || '';
    const dirArch = hits.map((h) => h.direccion).find(hasDir) || '';
    const cedArch =
      hits.map((h) => h.cedula).find((x) => hasCed(x)) ||
      hits.map((h) => h.cedula).find((x) => stripSlash(x) && stripSlash(x) !== '0') ||
      '';

    const faltaTel = !hasPhone(c.telefono);
    const faltaDir = !hasDir(c.direccion);
    const faltaCed = !hasCed(c.cedula);

    return {
      codigo: c.codigo,
      nombre: c.nombre_completo,
      cobrador: c.cobrador,
      es_segundo_prestamo_slash2: esSegundo,
      nube: {
        cedula: c.cedula || '',
        telefono: c.telefono || '',
        direccion: c.direccion || '',
        falta_cedula: faltaCed,
        falta_telefono: faltaTel,
        falta_direccion: faltaDir,
      },
      en_archivo: hits.length
        ? hits.map((h) => ({
            fila: h.fila,
            cedula: h.cedula,
            telefono: h.telefono || '(vacío)',
            direccion: h.direccion || '(vacío)',
          }))
        : null,
      puede_completar_desde_archivo: {
        telefono: faltaTel && !!telArch ? telArch : null,
        direccion: faltaDir && !!dirArch ? dirArch : null,
        cedula: faltaCed && hasCed(cedArch) ? normalizarCedula(cedArch) : null,
        // para /2: cédula base del titular si existe
        cedula_base_titular:
          esSegundo && base && byBase.has(base) && hasCed(base)
            ? base
            : esSegundo && cedArch && hasCed(cedArch)
              ? stripSlash(cedArch)
              : null,
      },
    };
  });

  const conColsContacto = {
    tiene_columna_telefono: cols.some((c) => /tel|celular|phone/i.test(c)),
    tiene_columna_direccion: cols.some((c) => /direc|domicilio|dir/i.test(c)),
    columnas_archivo: cols,
  };

  console.log(
    JSON.stringify(
      {
        archivo: path.basename(FILE),
        filas_archivo: archivo.length,
        ...conColsContacto,
        resumen_cedulas_mal_formato: {
          total: cedulasMal.length,
          detalle: cedulasMal,
        },
        cruce_faltantes: cruce,
        resumen_cruce: {
          faltantes_revisados: cruce.length,
          encontrados_en_archivo: cruce.filter((x) => x.en_archivo).length,
          telefono_recuperable: cruce.filter((x) => x.puede_completar_desde_archivo.telefono)
            .length,
          direccion_recuperable: cruce.filter((x) => x.puede_completar_desde_archivo.direccion)
            .length,
          cedula_recuperable: cruce.filter(
            (x) =>
              x.puede_completar_desde_archivo.cedula ||
              x.puede_completar_desde_archivo.cedula_base_titular
          ).length,
        },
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

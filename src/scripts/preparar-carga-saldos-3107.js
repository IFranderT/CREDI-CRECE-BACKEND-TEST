/**
 * Consulta cobradores en nube y prepara Excel de carga:
 * - Cobrador 1 → Vielka (email real)
 * - Cobrador 2 → cobrador 2 (email real)
 * - Cédulas/nombres duplicados → /2 (quita HNO/HNA del nombre)
 * - nombres → primer/segundo nombre y apellidos
 * - plazo base (semanas justas del paquete) + semanas_prorroga; tasa_mensual → 10% mes
 *
 * node src/scripts/preparar-carga-saldos-3107.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const { getConnection, pool } = require('../config/db');
const { normalizarCedula } = require('../utils/cedulaNic');
const { splitNombreCompleto } = require('../utils/cliente');
const { parseTasaMensualInput } = require('../utils/finanzasNube');
const { plazoBasePorTasa } = require('../utils/cargaMasivaPrestamos');

const ROOT = path.join(__dirname, '../../..');
const IN = path.join(ROOT, 'Saldos de Cartera 31072026.xlsx');
const OUT = path.join(ROOT, 'Saldos de Cartera 31072026_carga.xlsx');

function money(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const n = Number(String(v).replace(/C\$/gi, '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function num(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const n = Number(String(v).replace(/[%\s,]/g, '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function keyOf(row, want) {
  const w = want.toLowerCase();
  return Object.keys(row).find((k) => k.trim().toLowerCase().replace(/\s+/g, '_') === w);
}

function get(row, want) {
  const k = keyOf(row, want);
  return k != null ? row[k] : undefined;
}

function set(row, want, value) {
  const k = keyOf(row, want);
  if (k) row[k] = value;
  else row[want] = value;
}

function cleanNombre(nombre) {
  return String(nombre || '')
    .replace(/\s*\(\s*HNO\s*\)/gi, '')
    .replace(/\s*\(\s*HNA\s*\)/gi, '')
    .replace(/\s*\(\s*Hermano\s*\)/gi, '')
    .replace(/\s*\(\s*Hermana\s*\)/gi, '')
    .replace(/\s+HNO\s*$/i, '')
    .replace(/\s+HNA\s*$/i, '')
    .replace(/\s+Hno\s*$/i, '')
    .replace(/\s+Hna\s*$/i, '')
    .replace(/\s+Hermano\s*$/i, '')
    .replace(/\s+Hermana\s*$/i, '')
    .replace(/\s+HNA\b/gi, '')
    .replace(/\s+HNO\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function pickCobradores(lista) {
  const activos = (lista || []).filter((u) => Number(u.activo) === 1 || u.activo === true || u.activo == null);
  const all = activos.length ? activos : lista || [];
  const byName = (re) => all.find((u) => re.test(String(u.nombre_completo || '')));
  const byEmail = (re) => all.find((u) => re.test(String(u.email || '')));

  let c1 =
    byName(/vielka/i) ||
    byEmail(/vielka/i) ||
    byName(/cobrador\s*1/i) ||
    byEmail(/cobrador.?1/i);

  let c2 =
    byName(/cobrador\s*2/i) ||
    byEmail(/cobrador.?2/i) ||
    all.find((u) => c1 && u.id !== c1.id);

  if (!c1 && all.length) c1 = all[0];
  if (!c2 && all.length > 1) c2 = all.find((u) => u.id !== c1?.id) || all[1];

  return { c1, c2, all };
}

function partirPlazoYTasa(plazoTotal, tasaRaw) {
  const tasaPaquete = parseTasaMensualInput(tasaRaw ?? '10');
  const ideal = plazoBasePorTasa(tasaPaquete) || 4;
  const total = Math.max(1, Math.floor(num(plazoTotal) || ideal));
  let plazo_semanas;
  let semanas_prorroga;
  if (total > ideal) {
    plazo_semanas = ideal;
    semanas_prorroga = total - ideal;
  } else {
    plazo_semanas = total;
    semanas_prorroga = 0;
  }
  // Interés del paquete con motor mensual 10%: total = capital × (1 + tasa_paquete)
  return {
    plazo_semanas,
    semanas_prorroga,
    tasa_mensual: 10,
    tasa_paquete: Number((tasaPaquete * 100).toFixed(2)),
  };
}

async function main() {
  if (!fs.existsSync(IN)) {
    console.error('No existe:', IN);
    process.exit(1);
  }

  const conn = await getConnection();
  let cobradores;
  try {
    const [rows] = await conn.execute(
      `SELECT u.id, u.email, u.nombre_completo, u.activo, r.nombre AS rol
       FROM Usuarios u
       JOIN Roles r ON u.rol_id = r.id
       WHERE r.nombre = 'COBRADOR'
       ORDER BY u.nombre_completo`
    );
    cobradores = rows;
  } finally {
    conn.release();
    await pool.end();
  }

  console.log('Cobradores en nube:', JSON.stringify(cobradores, null, 2));
  const { c1, c2 } = pickCobradores(cobradores);
  if (!c1?.email || !c2?.email) {
    console.error('No se pudieron resolver Cobrador 1 (Vielka) y Cobrador 2 con email.');
    process.exit(1);
  }
  if (c1.id === c2.id) {
    console.error('Cobrador 1 y 2 resolvieron al mismo usuario:', c1);
    process.exit(1);
  }

  console.log('\nMapeo:');
  console.log('  Cobrador 1 →', c1.nombre_completo, c1.email, c1.id);
  console.log('  Cobrador 2 →', c2.nombre_completo, c2.email, c2.id);

  const wb = XLSX.readFile(IN, { cellDates: true, raw: true });
  const sheetName = wb.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: null, raw: true });

  // Primera aparición de cada cédula = principal; siguientes = /2, /3…
  const seenCed = new Map();
  const cambios = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const cobRaw = String(get(row, 'cobrador_email') || '').trim();
    if (/cobrador\s*1/i.test(cobRaw) || cobRaw === '1') {
      set(row, 'cobrador_email', c1.email);
    } else if (/cobrador\s*2/i.test(cobRaw) || cobRaw === '2') {
      set(row, 'cobrador_email', c2.email);
    } else if (/vielka/i.test(cobRaw)) {
      set(row, 'cobrador_email', c1.email);
    }

    const cedRaw = get(row, 'cedula');
    let base = normalizarCedula(cedRaw);
    base = base.replace(/\/\d+$/, '');
    if (!base || base === '0') {
      base = '0';
    }
    {
      const n = (seenCed.get(base) || 0) + 1;
      seenCed.set(base, n);
      if (n === 1) {
        set(row, 'cedula', base === '0' ? '0' : base);
      } else {
        const suf = `/${n}`;
        set(row, 'cedula', `${base}${suf}`);
        const nomOrig = String(get(row, 'nombre_completo') || '');
        const nom = `${cleanNombre(nomOrig)} ${suf}`.replace(/\s{2,}/g, ' ').trim();
        set(row, 'nombre_completo', nom);
        cambios.push({
          fila: i + 2,
          no: row.No,
          tipo: base === '0' ? 'cedula_0_a_sufijo' : 'duplicado_a_sufijo',
          cedula_antes: cedRaw,
          cedula_despues: `${base}${suf}`,
          nombre_antes: nomOrig,
          nombre_despues: nom,
          cobrador: get(row, 'cobrador_email'),
        });
      }
    }

    // Normalizar nombre de principales que aún digan HNA/HNO
    const nomNow = String(get(row, 'nombre_completo') || '');
    if (/\bHNA\b|\bHNO\b|\(HNA\)|\(HNO\)/i.test(nomNow) && !/\/\d+$/.test(nomNow)) {
      const cleaned = cleanNombre(nomNow);
      if (cleaned !== nomNow) {
        set(row, 'nombre_completo', cleaned);
        cambios.push({
          fila: i + 2,
          no: row.No,
          tipo: 'limpio_hno_hna',
          nombre_antes: nomNow,
          nombre_despues: cleaned,
        });
      }
    }

    // asegurar montos numéricos
    for (const col of ['monto_desembolsado', 'saldo_pendiente', 'monto_pagado_historico']) {
      const v = get(row, col);
      const n = money(v);
      if (n != null) set(row, col, n);
    }
  }

  // Export con cabeceras limpias (sin espacios)
  const cleanKeys = {
    No: 'codigo_cliente',
    no: 'codigo_cliente',
    cedula: 'cedula',
    primer_nombre: 'primer_nombre',
    primer_apellido: 'primer_apellido',
    segundo_nombre: 'segundo_nombre',
    segundo_apellido: 'segundo_apellido',
    nombre_completo: 'nombre_completo',
    telefono: 'telefono',
    direccion: 'direccion',
    actividad_economica: 'actividad_economica',
    cobrador_email: 'cobrador_email',
    monto_desembolsado: 'monto_desembolsado',
    plazo_semanas: 'plazo_semanas',
    tasa_mensual: 'tasa_mensual',
    dias_cobro: 'dias_cobro',
    fecha_desembolso: 'fecha_desembolso',
    saldo_pendiente: 'saldo_pendiente',
    monto_pagado_historico: 'monto_pagado_historico',
    fecha_ultimo_abono: 'fecha_ultimo_abono',
    semanas_pagadas: 'semanas_pagadas',
    latitud: 'latitud',
    longitud: 'longitud',
    orden_visita: 'orden_visita',
  };

  const exportRows = rows.map((row) => {
    const nomFull = cleanNombre(get(row, 'nombre_completo') || '');
    // conservar sufijo /2 en nombre_completo
    const nomRaw = String(get(row, 'nombre_completo') || '').trim();
    const suf = nomRaw.match(/(\/\d+)\s*$/);
    const baseNom = suf ? cleanNombre(nomRaw.replace(/\/\d+\s*$/, '')) : nomFull;
    const parts = splitNombreCompleto(suf ? `${baseNom} ${suf[1]}` : baseNom);
    const plazoFin = partirPlazoYTasa(get(row, 'plazo_semanas'), get(row, 'tasa_mensual'));
    const monto = money(get(row, 'monto_desembolsado'));
    const saldo = money(get(row, 'saldo_pendiente'));
    const totalContrato =
      monto != null && plazoFin.plazo_semanas > 0
        ? Number((monto * (1 + (0.1 * plazoFin.plazo_semanas) / 4)).toFixed(2))
        : null;
    let pagado = '';
    if (totalContrato != null && saldo != null) {
      pagado = Number(Math.max(0, totalContrato - Math.min(saldo, totalContrato)).toFixed(2));
    }

    const o = {};
    const pairs = [
      ['codigo_cliente', get(row, 'no') ?? row.No ?? get(row, 'codigo_cliente')],
      ['cedula', get(row, 'cedula')],
      ['documento_tipo', 'nacional'],
      ['primer_nombre', parts.primer_nombre || ''],
      ['segundo_nombre', parts.segundo_nombre || ''],
      ['primer_apellido', parts.primer_apellido || ''],
      ['segundo_apellido', parts.segundo_apellido || ''],
      ['nombre_completo', parts.nombre_completo || baseNom],
      ['telefono', get(row, 'telefono')],
      ['direccion', get(row, 'direccion')],
      ['actividad_economica', get(row, 'actividad_economica')],
      ['cobrador_email', get(row, 'cobrador_email')],
      ['monto_desembolsado', monto],
      ['plazo_semanas', plazoFin.plazo_semanas],
      ['semanas_prorroga', plazoFin.semanas_prorroga],
      ['tasa_mensual', plazoFin.tasa_mensual],
      ['dias_cobro', get(row, 'dias_cobro')],
      ['fecha_desembolso', (() => {
        const v = get(row, 'fecha_desembolso');
        if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
        const s = String(v || '').trim();
        const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
        return m ? m[1] : s.slice(0, 10);
      })()],
      ['saldo_pendiente', saldo],
      ['monto_pagado_historico', pagado],
      ['fecha_ultimo_abono', (() => {
        const v = get(row, 'fecha_ultimo_abono');
        if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
        const s = String(v || '').trim();
        const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
        if (m) return m[1];
        return s ? s.slice(0, 10) : '';
      })()],
      ['semanas_pagadas', get(row, 'semanas_pagadas') || ''],
      ['latitud', get(row, 'latitud') || ''],
      ['longitud', get(row, 'longitud') || ''],
      ['orden_visita', get(row, 'orden_visita') || ''],
    ];
    for (const [k, v] of pairs) o[k] = v == null ? '' : v;
    return o;
  });

  const outWb = XLSX.utils.book_new();
  const outSh = XLSX.utils.json_to_sheet(exportRows);
  XLSX.utils.book_append_sheet(outWb, outSh, 'carga');
  XLSX.writeFile(outWb, OUT);

  const resumen = {
    origen: path.basename(IN),
    salida: path.basename(OUT),
    filas: exportRows.length,
    cobrador_1: { id: c1.id, nombre: c1.nombre_completo, email: c1.email },
    cobrador_2: { id: c2.id, nombre: c2.nombre_completo, email: c2.email },
    con_prorroga: exportRows.filter((r) => Number(r.semanas_prorroga) > 0).length,
    cambios_dup: cambios.filter((c) => c.tipo === 'duplicado_a_sufijo'),
    cambios_limpieza: cambios.filter((c) => c.tipo === 'limpio_hno_hna'),
    cedulas_0: cambios.filter((c) => c.tipo === 'cedula_vacia_o_0'),
    emails_en_export: (() => {
      const m = {};
      for (const r of exportRows) m[r.cobrador_email] = (m[r.cobrador_email] || 0) + 1;
      return m;
    })(),
  };
  const resumenPath = path.join(ROOT, 'Preparacion_carga_3107_resumen.json');
  fs.writeFileSync(resumenPath, JSON.stringify(resumen, null, 2));
  console.log('\nSalida:', OUT);
  console.log('Resumen:', resumenPath);
  console.log(JSON.stringify({
    filas: resumen.filas,
    cobrador_1: resumen.cobrador_1,
    cobrador_2: resumen.cobrador_2,
    n_dups_a_2: resumen.cambios_dup.length,
    dups: resumen.cambios_dup,
    n_cedula_0: resumen.cedulas_0.length,
    cedulas_0: resumen.cedulas_0,
    emails_en_export: resumen.emails_en_export,
  }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

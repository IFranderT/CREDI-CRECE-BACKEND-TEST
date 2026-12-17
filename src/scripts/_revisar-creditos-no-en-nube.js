/**
 * Créditos en Saldos al 26 que NO están en nube → cruzar con archivos disponibles.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');

const ROOT = path.join(__dirname, '../../..');
const SALDOS = path.join(ROOT, 'Saldos Credicrece al 26072026.xlsx');
const ORIGINAL = path.join(ROOT, 'carteraccreceoriginal.xlsx');
const CARGA16 = path.join(ROOT, 'CrediCrece_carga_masiva_desde_cartera_16072026.xlsx');
const CARGA27 = path.join(ROOT, 'CrediCrece_carga_masiva_corte_27072026.xlsx');
const DIRECCIONES = path.join(ROOT, 'direcciones.xlsx');
const OUT = path.join(ROOT, 'Creditos_no_en_nube_revision.xlsx');

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,]/gi, '').trim());
  return Number.isFinite(n) ? n : null;
}
function txt(v) {
  return String(v ?? '').trim();
}
function pick(row, ...keys) {
  for (const k of keys) if (row[k] != null && row[k] !== '') return row[k];
  for (const [k, v] of Object.entries(row)) {
    const nk = String(k).trim().toLowerCase();
    for (const want of keys) {
      if (nk === String(want).trim().toLowerCase()) return v;
    }
  }
  return '';
}
function normNom(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\(2\)|\(HNA\)|\(HERMANA\)|\bHNA\b|\bHNO\b|\bHERMANA\b/gi, '')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function loadSheet(file, preferred) {
  if (!fs.existsSync(file)) return { rows: [], sheet: null, sheets: [] };
  const wb = XLSX.readFile(file, { cellDates: true, raw: false });
  const name =
    preferred && wb.SheetNames.includes(preferred)
      ? preferred
      : wb.SheetNames.find((n) => /cartera|saldo|hoja1|sheet/i.test(n)) || wb.SheetNames[0];
  return {
    rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: '', raw: false }),
    sheet: name,
    sheets: wb.SheetNames,
  };
}

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });
  const [nubeAct] = await conn.query(
    `SELECT c.id AS codigo, c.cedula, c.nombre_completo, p.saldo_pendiente, p.estado
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL
     WHERE c.deleted_at IS NULL`
  );
  const [nubeCli] = await conn.query(
    `SELECT id, cedula, nombre_completo FROM Clientes WHERE deleted_at IS NULL`
  );
  await conn.end();

  const nubeByCode = new Map(nubeAct.map((r) => [String(r.codigo).toUpperCase(), r]));
  const nubeCliByCode = new Map(nubeCli.map((r) => [String(r.id).toUpperCase(), r]));
  const nubeByCed = new Map();
  const nubeByNom = new Map();
  for (const r of nubeAct) {
    const ced = txt(r.cedula).toUpperCase().replace(/\/\d+$/, '');
    if (ced) {
      if (!nubeByCed.has(ced)) nubeByCed.set(ced, []);
      nubeByCed.get(ced).push(r);
    }
    const nn = normNom(r.nombre_completo);
    if (nn) {
      if (!nubeByNom.has(nn)) nubeByNom.set(nn, []);
      nubeByNom.get(nn).push(r);
    }
  }

  const saldos = loadSheet(SALDOS, 'Saldos Actuales');
  // Prefer original columns if already enriched — use No/cedula/nombre/saldo_archivo_26 or saldo
  const orig = loadSheet(ORIGINAL);
  console.log('carteraccreceoriginal sheets:', orig.sheets, 'rows', orig.rows.length);
  if (orig.rows[0]) console.log('orig headers', Object.keys(orig.rows[0]));

  const c16 = loadSheet(CARGA16, 'Cartera');
  const c27 = loadSheet(CARGA27, 'Cartera');
  const dirs = loadSheet(DIRECCIONES, 'Hoja1');
  const excl27 = fs.existsSync(CARGA27)
    ? XLSX.utils.sheet_to_json(XLSX.readFile(CARGA27).Sheets.Excluidos || {}, { defval: '' })
    : [];
  const excl16 = fs.existsSync(CARGA16)
    ? XLSX.utils.sheet_to_json(XLSX.readFile(CARGA16).Sheets.Excluidos || {}, { defval: '' })
    : [];

  function indexByNo(rows) {
    const m = new Map();
    for (const r of rows) {
      const no = Number(pick(r, 'No', 'no', 'codigo_cliente'));
      const code =
        Number.isFinite(no) && no >= 1
          ? `CC-${no}`
          : String(pick(r, 'codigo_cliente') || '')
              .toUpperCase()
              .replace(/^(\d+)$/, 'CC-$1');
      if (code.startsWith('CC-')) m.set(code, r);
    }
    return m;
  }
  function indexByCed(rows) {
    const m = new Map();
    for (const r of rows) {
      const ced = txt(pick(r, 'cedula')).toUpperCase().replace(/\/\d+$/, '');
      if (!ced) continue;
      if (!m.has(ced)) m.set(ced, []);
      m.get(ced).push(r);
    }
    return m;
  }
  function indexByNom(rows) {
    const m = new Map();
    for (const r of rows) {
      const nn = normNom(pick(r, 'nombre_completo'));
      if (!nn) continue;
      if (!m.has(nn)) m.set(nn, []);
      m.get(nn).push(r);
    }
    return m;
  }

  const origByNo = indexByNo(orig.rows);
  const origByCed = indexByCed(orig.rows);
  const origByNom = indexByNom(orig.rows);
  const c16ByNo = indexByNo(c16.rows);
  const c27ByNo = indexByNo(c27.rows);
  const dirByNo = indexByNo(dirs.rows);
  const exclCodes = new Set(
    [...excl16, ...excl27]
      .map((r) => String(pick(r, 'codigo_cliente') || '').toUpperCase())
      .filter((x) => x.startsWith('CC-'))
  );

  const faltantes = [];
  for (const s of saldos.rows) {
    const no = Number(pick(s, 'No', 'no'));
    const code = Number.isFinite(no) && no >= 1 ? `CC-${no}` : String(pick(s, 'codigo_cliente') || '').toUpperCase();
    if (!code.startsWith('CC-')) continue;
    const saldoArch =
      num(pick(s, 'saldo_archivo_26', 'saldo_pendiente', ' saldo_pendiente ')) ??
      num(pick(s, 'saldo_pendiente'));
    const nombre = txt(pick(s, 'nombre_completo'));
    const cedula = txt(pick(s, 'cedula')).toUpperCase();

    if (nubeByCode.has(code)) continue; // está en nube con préstamo
    // ¿cliente sin préstamo activo?
    const cliSolo = nubeCliByCode.has(code);

    const enOrig = origByNo.get(code) || null;
    const en16 = c16ByNo.get(code) || null;
    const en27 = c27ByNo.get(code) || null;
    const enDir = dirByNo.get(code) || null;
    const enExcl = exclCodes.has(code);

    const cedBase = cedula.replace(/\/\d+$/, '');
    const origCed = cedBase ? origByCed.get(cedBase) || [] : [];
    const nubeCed = cedBase ? nubeByCed.get(cedBase) || [] : [];
    const nubeNom = normNom(nombre) ? nubeByNom.get(normNom(nombre)) || [] : [];
    const origNom = normNom(nombre) ? origByNom.get(normNom(nombre)) || [] : [];

    let motivo = '';
    if (enExcl) motivo = 'Está en Excluidos de carga (liquidado/cancelado) — no debía entrar como activo';
    else if (en27) motivo = 'Está en carga 27 Excel pero NO en nube (¿falló esa fila al importar?)';
    else if (cliSolo) motivo = 'Cliente existe en nube pero SIN préstamo activo';
    else if (saldoArch != null && saldoArch <= 2)
      motivo = 'Saldo archivo ≈ 0 — probablemente liquidado; no entra en carga de activos';
    else if (en16 && !en27)
      motivo =
        'Estaba en carga 16 pero NO en corte 27 (liquidado con cobros 17–26 o excluido al armar el corte)';
    else if (enOrig && !en16 && !en27)
      motivo = 'Está en carteraccreceoriginal pero nunca entró a carga 16 ni 27';
    else if (!enOrig && !en16 && !en27 && enDir)
      motivo = 'Solo aparece en direcciones.xlsx (nuevos) — revisar si debió ir a carga 27';
    else if (!enOrig && !en16 && !en27)
      motivo = 'No está en original, ni carga 16, ni carga 27 — solo en archivo de saldos al 26';
    else motivo = 'Revisar manualmente';

    if (nubeCed.length || nubeNom.length) {
      motivo +=
        ' | Posible ficha relacionada en nube: ' +
        [...nubeCed, ...nubeNom]
          .map((x) => `${x.codigo}(${x.nombre_completo}) saldo=${x.saldo_pendiente}`)
          .filter((v, i, a) => a.indexOf(v) === i)
          .join('; ');
    }

    faltantes.push({
      codigo_cliente: code,
      cedula,
      nombre_completo: nombre,
      saldo_archivo_26: saldoArch,
      cliente_en_nube_sin_prestamo: cliSolo ? 'SI' : 'NO',
      en_carteraccreceoriginal: enOrig ? 'SI' : 'NO',
      saldo_original: enOrig
        ? num(pick(enOrig, 'saldo_pendiente', ' saldo_pendiente ', 'Saldo'))
        : '',
      nombre_original: enOrig ? txt(pick(enOrig, 'nombre_completo')) : '',
      en_carga_16: en16 ? 'SI' : 'NO',
      saldo_carga_16: en16 ? num(en16.saldo_pendiente) : '',
      en_carga_27: en27 ? 'SI' : 'NO',
      saldo_carga_27: en27 ? num(en27.saldo_pendiente) : '',
      en_excluidos_carga: enExcl ? 'SI' : 'NO',
      en_direcciones: enDir ? 'SI' : 'NO',
      hits_original_misma_cedula: origCed.length,
      hits_original_mismo_nombre: origNom.length,
      motivo_probable: motivo,
    });
  }

  // También: en original con saldo>0 que no están en nube
  const origFaltan = [];
  for (const [code, r] of origByNo) {
    if (nubeByCode.has(code)) continue;
    const sal = num(pick(r, 'saldo_pendiente', ' saldo_pendiente ', 'Saldo', 'saldo'));
    if (sal != null && sal <= 2) continue;
    origFaltan.push({
      codigo_cliente: code,
      nombre: txt(pick(r, 'nombre_completo')),
      cedula: txt(pick(r, 'cedula')),
      saldo_original: sal,
      en_saldos_26: faltantes.some((f) => f.codigo_cliente === code) ? 'SI' : 'NO',
      en_carga_16: c16ByNo.has(code) ? 'SI' : 'NO',
      en_carga_27: c27ByNo.has(code) ? 'SI' : 'NO',
    });
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(faltantes), 'No_en_nube');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { metric: 'en_saldos_26_sin_prestamo_nube', valor: faltantes.length },
      {
        metric: 'de_esos_en_original',
        valor: faltantes.filter((f) => f.en_carteraccreceoriginal === 'SI').length,
      },
      {
        metric: 'de_esos_en_carga16',
        valor: faltantes.filter((f) => f.en_carga_16 === 'SI').length,
      },
      {
        metric: 'de_esos_en_carga27',
        valor: faltantes.filter((f) => f.en_carga_27 === 'SI').length,
      },
      {
        metric: 'de_esos_excluidos',
        valor: faltantes.filter((f) => f.en_excluidos_carga === 'SI').length,
      },
      {
        metric: 'saldo_archivo_cero',
        valor: faltantes.filter((f) => (f.saldo_archivo_26 || 0) <= 2).length,
      },
      { metric: 'original_con_saldo_no_en_nube', valor: origFaltan.length },
    ]),
    'Resumen'
  );
  if (origFaltan.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(origFaltan), 'Original_no_en_nube');
  }

  // append to saldos workbook too
  const saldosWb = XLSX.readFile(SALDOS);
  if (saldosWb.SheetNames.includes('No_en_nube')) {
    delete saldosWb.Sheets.No_en_nube;
    saldosWb.SheetNames = saldosWb.SheetNames.filter((n) => n !== 'No_en_nube');
  }
  XLSX.utils.book_append_sheet(saldosWb, XLSX.utils.json_to_sheet(faltantes), 'No_en_nube');
  XLSX.writeFile(saldosWb, SALDOS);
  XLSX.writeFile(wb, OUT);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(OUT)));
    XLSX.writeFile(saldosWb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(SALDOS)));
  } catch {
    /* ignore */
  }

  console.log(JSON.stringify({ total: faltantes.length, faltantes, origFaltan_count: origFaltan.length, out: OUT }, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

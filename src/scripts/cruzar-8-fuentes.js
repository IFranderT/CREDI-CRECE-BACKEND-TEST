/**
 * Cruza los 8 no-cuadran vs:
 * - cartera original
 * - carga 16
 * - nuevos créditos
 * - formulario (último saldo 27)
 * - nube actual
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const { pool, query } = require('../config/db');

const ROOT = path.join(__dirname, '../../..');
const CODES = ['CC-235', 'CC-179', 'CC-16', 'CC-8', 'CC-11', 'CC-58', 'CC-68', 'CC-133'];
const TOL = 2;

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,%]/gi, '').trim());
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
function codigoDe(id) {
  const n = parseInt(String(id).replace(/^CC-/i, ''), 10);
  return Number.isFinite(n) && n >= 1 ? `CC-${n}` : '';
}
function fechaISO(v) {
  if (v == null || v === '') return '';
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Managua' }).format(v);
  }
  if (typeof v === 'number') {
    const d = XLSX.SSF.parse_date_code(v);
    return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : '';
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
  if (m) {
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    return `${y}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
  }
  return '';
}
function eq(a, b) {
  if (a == null || b == null) return null;
  return Math.abs(Number(a) - Number(b)) <= TOL;
}
function loadSheetMap(file, opts = {}) {
  if (!fs.existsSync(file)) return { exists: false, by: new Map(), cols: [], sheet: '' };
  const wb = XLSX.readFile(file, { cellDates: true });
  const sheetName = opts.sheet || wb.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName] || wb.Sheets[wb.SheetNames[0]], {
    defval: '',
    raw: true,
  });
  const by = new Map();
  for (const r of rows) {
    const code =
      codigoDe(pick(r, 'codigo_cliente', 'codigo', 'Codigo', 'No', 'ID', 'id', 'ID del Cliente', 'cliente_id')) ||
      codigoDe(pick(r, ...Object.keys(r).filter((k) => /codigo|id|no/i.test(k)).slice(0, 5)));
    // fallback: any cell that looks like CC-n or plain id in first cols
    let c = code;
    if (!c) {
      for (const k of Object.keys(r).slice(0, 8)) {
        const tryC = codigoDe(r[k]);
        if (tryC) {
          c = tryC;
          break;
        }
      }
    }
    if (!c) continue;
    by.set(c, r);
  }
  return {
    exists: true,
    by,
    cols: rows[0] ? Object.keys(rows[0]) : [],
    sheet: sheetName,
    file: path.basename(file),
  };
}
function saldoFrom(row) {
  if (!row) return null;
  return num(
    pick(
      row,
      'saldo_pendiente',
      ' saldo_pendiente ',
      'Saldo',
      'saldo',
      'SALDO',
      'Saldo Pendiente',
      'saldo_actual',
      'Saldo Actual'
    )
  );
}

(async () => {
  const files = {
    original: loadSheetMap(path.join(ROOT, 'carteraccreceoriginal.xlsx')),
    carga16: loadSheetMap(path.join(ROOT, 'CrediCrece_carga_masiva_desde_cartera_16072026.xlsx'), {
      sheet: 'Cartera',
    }),
    nuevos2027: loadSheetMap(path.join(ROOT, 'Nuevos Creditos Julio 2027 (1).xlsx')),
    nuevos2026: loadSheetMap(path.join(ROOT, 'Nuevos Creditos Julio 2026 new.xlsx')),
    saldos26: loadSheetMap(path.join(ROOT, 'Saldos Credicrece al 26072026 new.xlsx')),
    corte27: loadSheetMap(path.join(ROOT, 'CrediCrece_carga_masiva_corte_27072026.xlsx'), {
      sheet: 'Cartera',
    }),
  };

  // also try other sheets of original if empty matches
  if (files.original.exists && files.original.by.size < 10) {
    const wb = XLSX.readFile(path.join(ROOT, 'carteraccreceoriginal.xlsx'), { cellDates: true });
    console.log('original sheets', wb.SheetNames);
    for (const sn of wb.SheetNames) {
      const m = loadSheetMap(path.join(ROOT, 'carteraccreceoriginal.xlsx'), { sheet: sn });
      console.log(' sheet', sn, 'rows_codes', m.by.size, 'cols', m.cols.slice(0, 15));
      if (m.by.size > files.original.by.size) files.original = m;
    }
  }

  const cob = XLSX.utils.sheet_to_json(
    XLSX.readFile(path.join(ROOT, 'Cobros formulario.xlsx'), { cellDates: true }).Sheets[
      'Respuestas de formulario 1'
    ],
    { defval: '', raw: true }
  );
  const formBy = new Map();
  for (const r of cob) {
    const code = codigoDe(r['ID del Cliente']);
    if (!CODES.includes(code)) continue;
    if (!formBy.has(code)) formBy.set(code, []);
    formBy.get(code).push({
      fecha: fechaISO(r.Timestamp),
      pago: num(r['Pago: '] ?? r['Pago:']),
      saldo: num(r['Saldo: '] ?? r['Saldo:']),
    });
  }

  const nubeRows = await query(
    `SELECT c.id AS codigo, c.nombre_completo, p.saldo_pendiente, p.estado,
            DATE_FORMAT(p.fecha_desembolso,'%Y-%m-%d') AS desembolso
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id=c.id AND p.deleted_at IS NULL
     WHERE c.id IN (${CODES.map(() => '?').join(',')}) AND c.deleted_at IS NULL
     ORDER BY FIELD(p.estado,'Activo','Pagado'), p.fecha_desembolso DESC`,
    CODES
  );
  const byNube = new Map();
  for (const r of nubeRows) {
    if (!byNube.has(r.codigo)) byNube.set(r.codigo, r);
  }

  const meta = {};
  for (const [k, f] of Object.entries(files)) {
    meta[k] = { file: f.file, sheet: f.sheet, codes: f.by.size, cols: f.cols.slice(0, 20) };
  }

  const rows = [];
  for (const code of CODES) {
    const n = byNube.get(code);
    const form = (formBy.get(code) || []).sort((a, b) => a.fecha.localeCompare(b.fecha));
    const form27 = form.filter((x) => x.fecha === '2026-07-27').pop();
    const formLast = form[form.length - 1];
    const formPrev = [...form].filter((x) => x.fecha < '2026-07-27').pop();

    const orig = files.original.by.get(code);
    const c16 = files.carga16.by.get(code);
    const n27 = files.nuevos2027.by.get(code);
    const n26 = files.nuevos2026.by.get(code);
    const s26 = files.saldos26.by.get(code);
    const corte = files.corte27.by.get(code);

    const saldo_nube = n ? Number(n.saldo_pendiente) : null;
    const saldo_form_27 = form27?.saldo ?? null;
    const saldo_orig = saldoFrom(orig);
    const saldo_carga16 = saldoFrom(c16);
    const saldo_nuevos = saldoFrom(n27) ?? saldoFrom(n26);
    const saldo_archivo26 = saldoFrom(s26);
    const saldo_corte27 = saldoFrom(corte);

    const en_nuevos = !!(n27 || n26);

    rows.push({
      codigo: code,
      nombre: n?.nombre_completo || '',
      saldo_nube,
      estado_nube: n?.estado,
      desembolso_nube: n?.desembolso,
      // fuentes
      en_cartera_original: !!orig,
      saldo_cartera_original: saldo_orig,
      en_carga_16: !!c16,
      saldo_carga_16: saldo_carga16,
      en_nuevos_creditos: en_nuevos,
      saldo_nuevos_creditos: saldo_nuevos,
      archivo_nuevos: n27 ? '2027(1)' : n26 ? '2026 new' : '',
      saldo_saldos_al_26: saldo_archivo26,
      saldo_corte_27: saldo_corte27,
      // form
      form_prev_antes_27: formPrev ? `${formPrev.fecha}:${formPrev.saldo}` : '',
      form_pago_27: form27?.pago ?? null,
      form_saldo_27: saldo_form_27,
      form_cadena_ok:
        formPrev && form27 && form27.pago != null && form27.saldo != null
          ? Math.abs(formPrev.saldo - form27.pago - form27.saldo) <= TOL
          : null,
      // matches vs nube
      nube_vs_form27: eq(saldo_nube, saldo_form_27),
      nube_vs_original: eq(saldo_nube, saldo_orig),
      nube_vs_carga16: eq(saldo_nube, saldo_carga16),
      nube_vs_nuevos: eq(saldo_nube, saldo_nuevos),
      nube_vs_saldos26: eq(saldo_nube, saldo_archivo26),
      // form vs sources (saldo final form 27)
      form27_vs_original: eq(saldo_form_27, saldo_orig),
      form27_vs_carga16: eq(saldo_form_27, saldo_carga16),
      form27_vs_nuevos: eq(saldo_form_27, saldo_nuevos),
      form27_vs_saldos26: eq(saldo_form_27, saldo_archivo26),
      // conclusión
      cuadra_con_alguna_fuente:
        eq(saldo_nube, saldo_form_27) ||
        eq(saldo_nube, saldo_orig) ||
        eq(saldo_nube, saldo_carga16) ||
        eq(saldo_nube, saldo_nuevos) ||
        eq(saldo_nube, saldo_archivo26),
    });
  }

  const outPath = path.join(ROOT, 'Cruce_8_fuentes_saldos.xlsx');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Cruce');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      Object.entries(meta).map(([k, v]) => ({ fuente: k, ...v, cols: (v.cols || []).join(' | ') }))
    ),
    'Meta_archivos'
  );
  XLSX.writeFile(wb, outPath);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(outPath)));
  } catch (_) {}

  console.log(JSON.stringify({ meta, rows, outPath }, null, 2));
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});

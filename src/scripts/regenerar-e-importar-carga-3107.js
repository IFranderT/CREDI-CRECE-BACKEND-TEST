/**
 * Regenera Saldos de Cartera 31072026_carga.xlsx y lo importa a TiDB.
 * - Semanas justas + semanas_prorroga
 * - Nombres separados
 * - pagado = total_producto − min(saldo, total)  (+ arrastre si saldo > total)
 * - Luis: mon 20000, total/saldo 26500, pagado 0 (vencido)
 *
 * node src/scripts/regenerar-e-importar-carga-3107.js              # solo excel
 * CONFIRM_LIMPIAR_CARTERA=yes node src/scripts/regenerar-e-importar-carga-3107.js --apply
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const { query, getConnection, pool } = require('../config/db');
const { normalizarCedula } = require('../utils/cedulaNic');
const { splitNombreCompleto } = require('../utils/cliente');
const { parseTasaMensualInput } = require('../utils/finanzasNube');
const {
  plazoBasePorTasa,
  normalizarFila,
  validarFilas,
  importarFilas,
  calcularPreview,
} = require('../utils/cargaMasivaPrestamos');
const { v4: uuidv4 } = require('uuid');

const ROOT = path.join(__dirname, '../../..');
const ORIG = path.join(ROOT, 'Saldos de Cartera 31072026.xlsx');
const OUT = path.join(ROOT, 'Saldos de Cartera 31072026_carga.xlsx');

/** Luis: desembolso 20k, debe pagar 26500 (todo vencido / sin abono). */
const LUIS_CED_BASE = '1610302930006V';
const LUIS_TOTAL = 26500;
const LUIS_MON = 20000;

function money(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const n = Number(String(v).replace(/C\$/gi, '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function num(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const n = Number(String(v).replace(/[%\s,]/g, ''));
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

function cleanNombre(nombre) {
  return String(nombre || '')
    .replace(/\s*\(\s*HNO\s*\)/gi, '')
    .replace(/\s*\(\s*HNA\s*\)/gi, '')
    .replace(/\s+HNO\b/gi, '')
    .replace(/\s+HNA\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function fechaISO(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Managua',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(v);
    } catch {
      return v.toISOString().slice(0, 10);
    }
  }
  const s = String(v || '').trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s.slice(0, 10);
}

function mapCobrador(raw) {
  const s = String(raw || '').trim();
  if (/cobrador\s*1/i.test(s) || s === '1' || /vielka/i.test(s) || s === 'cobrador1') {
    return 'cobrador1';
  }
  if (/cobrador\s*2/i.test(s) || s === '2' || s === 'cobrador2') return 'cobrador2';
  return s;
}

function construirExcel() {
  if (!fs.existsSync(ORIG)) throw new Error(`No existe ${ORIG}`);
  const wb = XLSX.readFile(ORIG, { cellDates: true, raw: true });
  const orows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {
    defval: null,
    raw: true,
  });

  const seen = new Map();
  const exportRows = [];

  for (const row of orows) {
    const code = get(row, 'no') ?? row.No ?? get(row, 'codigo_cliente');
    const cob = mapCobrador(get(row, 'cobrador_email'));

    let base = normalizarCedula(get(row, 'cedula'));
    base = String(base || '').replace(/\/\d+$/, '');
    if (!base || base === '0') base = '0';
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    const cedula = n === 1 ? (base === '0' ? '0' : base) : `${base}/${n}`;

    let nom = cleanNombre(get(row, 'nombre_completo') || '');
    if (n > 1) nom = `${nom} /${n}`.replace(/\s{2,}/g, ' ').trim();
    const parts = splitNombreCompleto(nom);

    const tasaPaquete = parseTasaMensualInput(get(row, 'tasa_mensual') ?? '10');
    const ideal = plazoBasePorTasa(tasaPaquete) || 4;
    const tot = Math.max(1, Math.floor(num(get(row, 'plazo_semanas')) || ideal));
    let plazo_semanas;
    let semanas_prorroga;
    if (tot > ideal) {
      plazo_semanas = ideal;
      semanas_prorroga = tot - ideal;
    } else {
      plazo_semanas = tot;
      semanas_prorroga = 0;
    }

    let monto = money(get(row, 'monto_desembolsado'));
    let saldo = money(get(row, 'saldo_pendiente'));

    // total producto con motor 10% mensual × (plazo_base/4)
    let totalProducto =
      monto != null && plazo_semanas > 0
        ? Number((monto * (1 + (0.1 * plazo_semanas) / 4)).toFixed(2))
        : null;

    // Luis: desembolso 20k, obligación 26500, pagado 0, vencido
    const esLuis =
      String(base).toUpperCase().startsWith(LUIS_CED_BASE) ||
      /LUIS\s+ENRIQUE\s+GONZALEZ\s+MENDOZA/i.test(nom);
    if (esLuis) {
      monto = LUIS_MON;
      saldo = LUIS_TOTAL;
      // plazo producto 6 (paquete 15%), prórroga 0; total se amplia al importar por saldo
      plazo_semanas = 6;
      semanas_prorroga = 0;
      totalProducto = Number((LUIS_MON * 1.15).toFixed(2)); // 23000 — arrastre en import
    }

    let pagado = '';
    if (totalProducto != null && saldo != null) {
      // si saldo > total producto, pagado 0 y el import sube el total (arrastre)
      if (saldo > totalProducto + 0.02) {
        pagado = 0;
      } else {
        pagado = Number(Math.max(0, totalProducto - saldo).toFixed(2));
      }
    }

    exportRows.push({
      codigo_cliente: code,
      cedula,
      documento_tipo: 'nacional',
      primer_nombre: parts.primer_nombre || '',
      segundo_nombre: parts.segundo_nombre || '',
      primer_apellido: parts.primer_apellido || '',
      segundo_apellido: parts.segundo_apellido || '',
      nombre_completo: parts.nombre_completo || nom,
      telefono: get(row, 'telefono') || '',
      direccion: get(row, 'direccion') || '',
      actividad_economica: get(row, 'actividad_economica') || '',
      cobrador_email: cob || '',
      monto_desembolsado: monto,
      plazo_semanas,
      semanas_prorroga,
      tasa_mensual: 10,
      dias_cobro: get(row, 'dias_cobro') || '',
      fecha_desembolso: fechaISO(get(row, 'fecha_desembolso')),
      saldo_pendiente: saldo,
      monto_pagado_historico: pagado,
      fecha_ultimo_abono: fechaISO(get(row, 'fecha_ultimo_abono')) || '',
      semanas_pagadas: '',
      latitud: '',
      longitud: '',
      orden_visita: get(row, 'orden_visita') || '',
    });
  }

  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(exportRows), 'carga');
  XLSX.writeFile(outWb, OUT);

  const withPr = exportRows.filter((r) => Number(r.semanas_prorroga) > 0).length;
  const luis = exportRows.find((r) => /LUIS ENRIQUE GONZALEZ MENDOZA/i.test(r.nombre_completo));
  console.log(`Excel: ${OUT}`);
  console.log(`  filas=${exportRows.length} con_prorroga=${withPr}`);
  if (luis) {
    console.log(
      `  Luis: mon=${luis.monto_desembolsado} saldo=${luis.saldo_pendiente} pagado=${luis.monto_pagado_historico} plazo=${luis.plazo_semanas}+${luis.semanas_prorroga}`
    );
  }
  return exportRows;
}

async function tablaExiste(nombre) {
  const rows = await query(
    `SELECT 1 FROM information_schema.tables
     WHERE table_schema = DATABASE() AND table_name = ? LIMIT 1`,
    [nombre]
  );
  return rows.length > 0;
}

async function limpiarCartera() {
  const TABLAS = [
    'Solicitudes_Correccion_Cobro',
    'Castigos_Perdida',
    'Pagos',
    'Gestiones_No_Pago',
    'Historial_Prorrogas',
    'Renovaciones_Log',
    'Cuotas_Calendario',
    'Prestamo_Garantias',
    'Prestamos',
    'Garantias',
    'Fiadores',
    'Ruta_Clientes',
    'Cierre_Caja',
    'Clientes',
  ];
  const conn = await getConnection();
  try {
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    const resumen = {};
    for (const t of TABLAS) {
      if (!(await tablaExiste(t))) continue;
      const [res] = await conn.execute(`DELETE FROM \`${t}\``);
      resumen[t] = res.affectedRows ?? 0;
    }
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
    console.log('Limpieza:', resumen);
  } finally {
    conn.release();
  }
}

async function bumpCarteraVersion() {
  const version = new Date().toISOString();
  const ex = await query(
    `SELECT id FROM Parametros_Globales WHERE clave = 'CARTERA_DEMO_VERSION' LIMIT 1`
  );
  if (ex.length) {
    await query(
      `UPDATE Parametros_Globales SET valor = ?, updated_at = NOW() WHERE clave = 'CARTERA_DEMO_VERSION'`,
      [version]
    );
  } else {
    await query(
      `INSERT INTO Parametros_Globales (id, clave, valor, descripcion, is_synced)
       VALUES (?, 'CARTERA_DEMO_VERSION', ?, 'Versión cartera para forzar sync app', 1)`,
      [uuidv4(), version]
    );
  }
  return version;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const rows = construirExcel();

  // Preview Luis + prórrogas
  let prevOk = 0;
  let prevErr = 0;
  let sumPr = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const f = normalizarFila(rows[i], i);
    sumPr += Number(f.semanas_prorroga || 0);
    const p = calcularPreview(f);
    if (p.error) {
      prevErr += 1;
      if (prevErr <= 5) console.log('preview err', rows[i].codigo_cliente, p.error);
    } else prevOk += 1;
  }
  console.log(`Preview local: ok=${prevOk} err=${prevErr} sum_semanas_prorroga=${sumPr}`);

  if (!apply) {
    console.log('\nSin --apply: solo regeneró Excel. Para limpiar+importar:');
    console.log(
      '  $env:CONFIRM_LIMPIAR_CARTERA="yes"; node src/scripts/regenerar-e-importar-carga-3107.js --apply\n'
    );
    await pool.end();
    return;
  }

  if (process.env.CONFIRM_LIMPIAR_CARTERA !== 'yes') {
    console.error('Falta CONFIRM_LIMPIAR_CARTERA=yes');
    process.exit(1);
  }

  await limpiarCartera();

  const validacion = await validarFilas(rows, query);
  console.log(`Validación: validas=${validacion.validas} errores=${validacion.errores}`);
  if (validacion.errores > 0) {
    for (const e of (validacion.detalle_errores || []).slice(0, 15)) {
      console.log(' ·', e.fila, e.cedula, (e.errores || [e.error]).join('; '));
    }
    await pool.end();
    process.exit(1);
  }

  console.log('Importando…');
  const resultado = await importarFilas(rows, query, getConnection, { optimizar_rutas: true });
  console.log(`Importados=${resultado.importados} fallidos=${resultado.fallidos}`);
  if (resultado.fallidos > 0) {
    for (const f of (resultado.detalle_fallos || []).slice(0, 15)) {
      console.log(' ·', f.fila, f.cedula, f.error);
    }
  }

  const ver = await bumpCarteraVersion();
  console.log('CARTERA_DEMO_VERSION', ver);

  // Auditoría rápida
  const [pr] = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(semanas_extra),0) AS sem
     FROM Historial_Prorrogas WHERE deleted_at IS NULL`
  );
  const luis = await query(
    `SELECT c.nombre_completo, p.monto_desembolsado, p.monto_total_pagar, p.saldo_pendiente,
            p.plazo_semanas, p.fecha_desembolso,
            (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos g WHERE g.prestamo_id=p.id AND g.deleted_at IS NULL) AS pagado
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id=c.id AND p.deleted_at IS NULL
     WHERE c.nombre_completo LIKE '%LUIS ENRIQUE GONZALEZ MENDOZA%'`
  );
  const [tot] = await query(
    `SELECT COUNT(*) AS prestamos,
            (SELECT COUNT(*) FROM Historial_Prorrogas WHERE deleted_at IS NULL) AS prorrogas_rows,
            (SELECT COUNT(*) FROM Cuotas_Calendario WHERE deleted_at IS NULL) AS cuotas
     FROM Prestamos WHERE deleted_at IS NULL`
  );

  console.log('\n=== POST-IMPORT ===');
  console.log('resumen', tot);
  console.log('prorrogas', pr);
  console.log('luis', luis[0] || null);

  const okLuis =
    luis[0] &&
    Number(luis[0].monto_desembolsado) === 20000 &&
    Number(luis[0].monto_total_pagar) === 26500 &&
    Number(luis[0].saldo_pendiente) === 26500;

  if (!okLuis || Number(pr.n || 0) < 1) {
    console.error('\n⚠️  Revisar: Luis o prórrogas no quedaron como se esperaba.');
    process.exitCode = 2;
  } else {
    console.log('\n✅ Listo: prórrogas aplicadas y Luis total/saldo 26500 (desembolso 20000).');
  }

  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {
    /* */
  }
  process.exit(1);
});

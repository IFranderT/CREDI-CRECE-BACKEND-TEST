/**
 * Justifica cronológicamente diferencias de saldo usando "Cobros formulario.xlsx"
 * Corte al 2026-07-26 (NO incluye cobros del 27).
 * CC-123,143,172,199 confirmados: no deben estar en nube.
 *
 * Uso: node src/scripts/justificar-saldos-cobros-formulario-new.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');

const ROOT = path.join(__dirname, '../../..');
const COBROS = path.join(ROOT, 'Cobros formulario.xlsx');
const SALDOS_NEW = path.join(ROOT, 'Saldos Credicrece al 26072026 new.xlsx');
const CARGA16 = path.join(ROOT, 'CrediCrece_carga_masiva_desde_cartera_16072026.xlsx');
const CARGA27 = path.join(ROOT, 'CrediCrece_carga_masiva_corte_27072026.xlsx');
const NUEVOS_NEW = path.join(ROOT, 'Nuevos Creditos Julio 2026 new.xlsx');
const OUT = path.join(ROOT, 'new_Inconsistencias_justificadas_cobros_formulario.xlsx');

const DESDE = '2026-07-17';
const HASTA = '2026-07-26'; // no incluir 27
const TOL = 2;
const CONFIRMADOS_NO_EN_NUBE = new Set(['CC-123', 'CC-143', 'CC-172', 'CC-199']);

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,%]/gi, '').trim());
  return Number.isFinite(n) ? n : null;
}
function r2(v) {
  return Number(Number(v || 0).toFixed(2));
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
function serialToISO(n) {
  if (typeof n !== 'number') return null;
  const d = XLSX.SSF.parse_date_code(n);
  if (!d) return null;
  return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
}
function fechaISO(v) {
  if (v == null || v === '') return '';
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
  if (typeof v === 'number') return serialToISO(v) || '';
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return '';
}

(async () => {
  if (!fs.existsSync(COBROS)) throw new Error('Falta ' + COBROS);

  const saldosWb = XLSX.readFile(SALDOS_NEW);
  const saldosRows = XLSX.utils.sheet_to_json(saldosWb.Sheets[saldosWb.SheetNames[0]], {
    defval: '',
    raw: false,
  });

  const c16 = XLSX.utils.sheet_to_json(XLSX.readFile(CARGA16).Sheets.Cartera, { defval: '' });
  const by16 = new Map(c16.map((r) => [String(r.codigo_cliente).toUpperCase(), r]));
  const c27 = fs.existsSync(CARGA27)
    ? XLSX.utils.sheet_to_json(XLSX.readFile(CARGA27).Sheets.Cartera, { defval: '' })
    : [];
  const by27 = new Map(c27.map((r) => [String(r.codigo_cliente).toUpperCase(), r]));
  const excl27 = fs.existsSync(CARGA27)
    ? XLSX.utils.sheet_to_json(XLSX.readFile(CARGA27).Sheets.Excluidos || {}, { defval: '' })
    : [];
  const exclByCode = new Map(
    excl27.map((r) => [String(r.codigo_cliente || '').toUpperCase(), r])
  );

  let nuevosNew = [];
  if (fs.existsSync(NUEVOS_NEW)) {
    const nwb = XLSX.readFile(NUEVOS_NEW, { cellDates: true, raw: true });
    nuevosNew = XLSX.utils.sheet_to_json(nwb.Sheets[nwb.SheetNames[0]], { defval: '', raw: true });
  }
  const nuevosByCode = new Map();
  for (const r of nuevosNew) {
    const code = codigoDe(pick(r, 'No'));
    if (code) {
      nuevosByCode.set(code, {
        saldo: num(pick(r, 'saldo_pendiente', ' saldo_pendiente ')),
        monto: num(pick(r, 'monto_desembolsado', ' monto_desembolsado ')),
        fecha: fechaISO(pick(r, 'fecha_desembolso')) || '',
        nombre: txt(pick(r, 'nombre_completo')),
      });
    }
  }

  // Cobros formulario hasta 26 inclusive
  const cobWb = XLSX.readFile(COBROS, { cellDates: true });
  const cobRaw = XLSX.utils.sheet_to_json(cobWb.Sheets['Respuestas de formulario 1'], {
    defval: '',
    raw: true,
  });
  /** @type {Map<string, any[]>} */
  const cobrosByCode = new Map();
  let nCobros = 0;
  let montoCobros = 0;
  let nExcluidos27 = 0;
  for (const r of cobRaw) {
    const fecha = fechaISO(r.Timestamp);
    if (!fecha) continue;
    if (fecha > HASTA) {
      if (fecha >= '2026-07-27') nExcluidos27 += 1;
      continue;
    }
    if (fecha < DESDE) continue;
    const code = codigoDe(r['ID del Cliente']);
    if (!code) continue;
    const pago = num(r['Pago: '] ?? r['Pago:']) || 0;
    if (pago <= 0) continue;
    nCobros += 1;
    montoCobros = r2(montoCobros + pago);
    if (!cobrosByCode.has(code)) cobrosByCode.set(code, []);
    cobrosByCode.get(code).push({
      fecha,
      pago: r2(pago),
      saldo_form: num(r['Saldo: '] ?? r['Saldo:']),
      usuario: txt(r.Usuario),
      nombre: txt(r['Nombre del Cliente']),
      obs: txt(r.Observaciones),
    });
  }
  for (const [, list] of cobrosByCode) {
    list.sort((a, b) => a.fecha.localeCompare(b.fecha));
  }

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });
  const [nube] = await conn.query(
    `SELECT c.id AS codigo, c.cedula, c.nombre_completo, u.email AS cobrador_email,
            p.saldo_pendiente, p.monto_desembolsado, p.fecha_desembolso, p.monto_total_pagar,
            (SELECT ROUND(COALESCE(SUM(monto_pagado),0),2) FROM Pagos pg
             WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL) AS pagado_hist
     FROM Clientes c
     LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.deleted_at IS NULL`
  );
  await conn.end();
  const byNube = new Map(nube.map((r) => [String(r.codigo).toUpperCase(), r]));

  const justificaciones = [];
  const cronologia = [];
  const confirmadosOk = [];
  const noEnNubePendientes = [];
  const diferencias = [];
  let ok = 0;

  for (const s of saldosRows) {
    const code = codigoDe(pick(s, 'No'));
    if (!code) continue;
    const nombre = txt(pick(s, 'nombre_completo'));
    const cedula = txt(pick(s, 'cedula'));
    const saldoArch = num(pick(s, 'saldo_pendiente', ' saldo_pendiente '));
    const n = byNube.get(code);
    const saldoNube = n && n.saldo_pendiente != null ? Number(n.saldo_pendiente) : null;
    const c16row = by16.get(code);
    const c27row = by27.get(code);
    const excl = exclByCode.get(code);
    const nuevo = nuevosByCode.get(code);
    const cobros = cobrosByCode.get(code) || [];

    const saldo16 = c16row ? num(c16row.saldo_pendiente) : null;

    // Cadena cronológica
    let saldoRun = saldo16;
    let origenRun = saldo16 != null ? 'carga_16' : 'sin_base_16';
    const pasos = [];
    if (saldo16 != null) {
      pasos.push({
        orden: 0,
        fecha: '2026-07-16',
        evento: 'SALDO_CARGA_16',
        pago: '',
        saldo_antes: '',
        saldo_despues: saldo16,
        saldo_form: '',
        usuario: '',
        nota: 'Saldo según carga masiva al 16/7',
      });
    }

    // Si hay crédito nuevo documentado (archivo nuevos o renovación en corte)
    if (nuevo && nuevo.fecha && nuevo.fecha <= HASTA) {
      // Aplicar cobros previos al desembolso nuevo sobre saldo viejo primero
      // (ya se aplican en el loop general; al llegar a fecha desembolso reiniciamos)
    }

    let sumCobros = 0;
    let renovadoEn = null;
    for (let i = 0; i < cobros.length; i++) {
      const c = cobros[i];
      // Si hay nuevo crédito y este cobro es en/después del desembolso y el viejo ya iba en 0 o
      // el archivo nuevos aplica: al primer cobro >= fecha nuevo, si saldoRun~0 o hay nuevo doc, reset
      if (
        nuevo &&
        nuevo.fecha &&
        c.fecha >= nuevo.fecha &&
        renovadoEn == null &&
        (saldoRun == null || saldoRun <= TOL || (saldo16 != null && sumCobros + 0.01 >= saldo16))
      ) {
        renovadoEn = nuevo.fecha;
        pasos.push({
          orden: pasos.length,
          fecha: nuevo.fecha,
          evento: 'DESEMBOLSO_CREDITO_NUEVO',
          pago: '',
          saldo_antes: saldoRun,
          saldo_despues: nuevo.saldo,
          saldo_form: '',
          usuario: '',
          nota: `Nuevo crédito (archivo new): monto ${nuevo.monto}, saldo inicial ${nuevo.saldo}`,
        });
        saldoRun = nuevo.saldo;
        origenRun = 'credito_nuevo';
      } else if (
        !nuevo &&
        c27row &&
        saldoRun != null &&
        saldoRun <= TOL &&
        num(c27row.saldo_pendiente) != null &&
        num(c27row.fecha_desembolso) // won't work
      ) {
        /* skip */
      }

      // Heurística renovación sin archivo nuevos: si tras liquidar aparece saldo_form alto
      if (
        renovadoEn == null &&
        saldoRun != null &&
        saldoRun <= TOL &&
        c.saldo_form != null &&
        c.saldo_form > TOL &&
        c.pago > 0
      ) {
        // cobro post-liquidación con saldo form > 0 → posible nuevo crédito no documentado en new
        const saldoIni = r2(c.saldo_form + c.pago);
        pasos.push({
          orden: pasos.length,
          fecha: c.fecha,
          evento: 'POSIBLE_RENOVACION_IMPLICITA',
          pago: '',
          saldo_antes: 0,
          saldo_despues: saldoIni,
          saldo_form: c.saldo_form,
          usuario: '',
          nota: `Saldo form tras liquidar sugiere crédito nuevo ~C$ ${saldoIni} (no está en Nuevos *new*)`,
        });
        saldoRun = saldoIni;
        origenRun = 'renovacion_implicita';
        renovadoEn = c.fecha;
      }

      const antes = saldoRun;
      let despues = antes;
      if (antes == null) {
        despues = c.saldo_form != null ? c.saldo_form : null;
      } else {
        despues = r2(Math.max(0, antes - c.pago));
      }
      sumCobros = r2(sumCobros + c.pago);
      pasos.push({
        orden: pasos.length,
        fecha: c.fecha,
        evento: 'COBRO_FORMULARIO',
        pago: c.pago,
        saldo_antes: antes,
        saldo_despues: despues,
        saldo_form: c.saldo_form,
        usuario: c.usuario,
        nota:
          c.saldo_form != null && despues != null && Math.abs(c.saldo_form - despues) > TOL
            ? `Form reportó saldo C$ ${c.saldo_form}; cadena calcula C$ ${despues}`
            : '',
      });
      saldoRun = despues;
      cronologia.push({
        codigo_cliente: code,
        nombre_completo: nombre,
        ...pasos[pasos.length - 1],
      });
    }

    // Si hay nuevo crédito y nunca se disparó en el loop (sin cobros después)
    if (nuevo && renovadoEn == null && (!cobros.length || cobros.every((c) => c.fecha < nuevo.fecha))) {
      pasos.push({
        orden: pasos.length,
        fecha: nuevo.fecha || HASTA,
        evento: 'DESEMBOLSO_CREDITO_NUEVO',
        pago: '',
        saldo_antes: saldoRun,
        saldo_despues: nuevo.saldo,
        saldo_form: '',
        usuario: '',
        nota: `Nuevo crédito documentado; saldo inicial C$ ${nuevo.saldo}`,
      });
      saldoRun = nuevo.saldo;
      origenRun = 'credito_nuevo';
    }

    // Si estaba en carga 27 con saldo distinto al 16 y es renovación típica
    if (
      renovadoEn == null &&
      c27row &&
      saldo16 != null &&
      num(c27row.saldo_pendiente) != null &&
      num(c27row.monto_desembolsado) != null &&
      Math.abs(num(c27row.saldo_pendiente) - (saldo16 - sumCobros > 0 ? saldo16 - sumCobros : 0)) >
        TOL &&
      String(c27row.fecha_desembolso || '') > '2026-07-16'
    ) {
      // already handled via cobros usually
    }

    const saldoEsperado26 = saldoRun;
    const diffArchEsperado =
      saldoArch != null && saldoEsperado26 != null ? r2(saldoEsperado26 - saldoArch) : null;
    const diffNubeArch =
      saldoArch != null && saldoNube != null ? r2(saldoNube - saldoArch) : null;
    const diffNubeEsperado =
      saldoNube != null && saldoEsperado26 != null ? r2(saldoNube - saldoEsperado26) : null;

    // Clasificación
    let tipo = 'OK';
    let justificacion = '';
    let revisar = 'NO';

    if (CONFIRMADOS_NO_EN_NUBE.has(code)) {
      tipo = 'CONFIRMADO_NO_DEBE_ESTAR_EN_NUBE';
      justificacion = `Confirmado por operación: no debe estar en nube (corte 26). ${
        excl ? `Excluido carga 27: ${excl.motivo || excl.estado}` : 'Liquidado / ficha hermana.'
      }`;
      revisar = 'NO';
      confirmadosOk.push({
        codigo_cliente: code,
        nombre_completo: nombre,
        cedula,
        saldo_archivo_new: saldoArch,
        en_nube: saldoNube != null ? 'SI' : 'NO',
        saldo_nube: saldoNube,
        motivo_excluido_carga27: excl?.motivo || '',
        justificacion,
      });
    } else if (!n || n.saldo_pendiente == null) {
      tipo = 'NO_EN_NUBE';
      justificacion = excl
        ? `No está en nube. Excluido en carga 27 por: ${excl.motivo}. Saldo esperado cadena al 26: ${saldoEsperado26}`
        : `No está en nube y no está en lista confirmada. Revisar si debió cargarse.`;
      revisar = 'SI';
      noEnNubePendientes.push({
        codigo_cliente: code,
        nombre_completo: nombre,
        cedula,
        saldo_archivo_new: saldoArch,
        saldo_16: saldo16,
        cobros_17_26: sumCobros,
        saldo_esperado_cadena_26: saldoEsperado26,
        motivo_excluido: excl?.motivo || '',
        justificacion,
        cronologia: pasos
          .map(
            (p) =>
              `${p.fecha} ${p.evento}${p.pago ? ` pago ${p.pago}` : ''} → ${p.saldo_despues}`
          )
          .join(' | '),
      });
    } else if (diffNubeArch != null && Math.abs(diffNubeArch) > TOL) {
      tipo = 'DIFERENCIA_SALDO';
      revisar = 'SI';
      const cuadraEsperadoArch =
        diffArchEsperado != null && Math.abs(diffArchEsperado) <= TOL;
      const cuadraEsperadoNube =
        diffNubeEsperado != null && Math.abs(diffNubeEsperado) <= TOL;
      if (cuadraEsperadoNube && !cuadraEsperadoArch) {
        justificacion = `Nube cuadra con cadena cronológica (16 − cobros form hasta 26). El archivo Saldos *new* NO cuadra (trae C$ ${saldoArch}; esperado C$ ${saldoEsperado26}). Probable saldo inicial de renovación sin descontar cobros posteriores.`;
      } else if (cuadraEsperadoArch && !cuadraEsperadoNube) {
        justificacion = `Archivo Saldos *new* cuadra con cadena. Nube difiere (posible cobro del 27 en nube u otro ajuste). Corte solicitado: solo hasta 26.`;
      } else if (cuadraEsperadoNube && cuadraEsperadoArch) {
        tipo = 'OK_JUSTIFICADO';
        justificacion = 'Cadena, archivo y nube alineados tras cobros form ≤26.';
        revisar = 'NO';
      } else {
        justificacion = `Discrepancia: archivo C$ ${saldoArch}, nube C$ ${saldoNube}, cadena≤26 C$ ${saldoEsperado26}. Ver hoja Cronologia.`;
      }
      diferencias.push({
        codigo_cliente: code,
        nombre_completo: nombre,
        cedula,
        saldo_archivo_new: saldoArch,
        saldo_nube: saldoNube,
        diff_nube_vs_archivo: diffNubeArch,
        saldo_al_16: saldo16,
        cobros_form_17_a_26: sumCobros,
        num_cobros: cobros.length,
        saldo_esperado_cadena_26: saldoEsperado26,
        diff_esperado_vs_archivo: diffArchEsperado,
        diff_nube_vs_esperado: diffNubeEsperado,
        origen_cadena: origenRun,
        renovacion_en: renovadoEn || '',
        justificacion,
        revisar,
        cronologia_resumen: pasos
          .map(
            (p) =>
              `${p.fecha}:${p.evento}${p.pago !== '' ? `(${p.pago})` : ''}→${p.saldo_despues}`
          )
          .join(' | '),
      });
    } else {
      tipo = 'OK';
      justificacion = 'Saldo archivo new ≈ nube (±2).';
      ok += 1;
    }

    // Guardar pasos restantes de saldo_16 / desembolso en cronologia si no hubo cobros
    for (const p of pasos) {
      if (p.evento !== 'COBRO_FORMULARIO') {
        cronologia.push({
          codigo_cliente: code,
          nombre_completo: nombre,
          ...p,
        });
      }
    }

    justificaciones.push({
      tipo,
      codigo_cliente: code,
      cedula,
      nombre_completo: nombre,
      saldo_archivo_new: saldoArch,
      saldo_nube: saldoNube,
      diff_nube_vs_archivo: diffNubeArch,
      saldo_al_16: saldo16,
      cobros_form_17_a_26: sumCobros,
      saldo_esperado_cadena_26: saldoEsperado26,
      diff_esperado_vs_archivo: diffArchEsperado,
      diff_nube_vs_esperado: diffNubeEsperado,
      justificacion,
      revisar,
      cobrador_nube: n?.cobrador_email || '',
    });
  }

  // Deduplicate cronologia (we may have pushed desembolsos twice)
  const cronoKey = new Set();
  const cronologiaUniq = [];
  for (const row of cronologia) {
    const k = `${row.codigo_cliente}|${row.orden}|${row.fecha}|${row.evento}|${row.pago}`;
    if (cronoKey.has(k)) continue;
    cronoKey.add(k);
    cronologiaUniq.push(row);
  }
  cronologiaUniq.sort(
    (a, b) =>
      String(a.codigo_cliente).localeCompare(String(b.codigo_cliente)) ||
      Number(a.orden) - Number(b.orden)
  );

  const aRevisar = justificaciones.filter((j) => j.revisar === 'SI');

  const resumen = [
    { metric: 'corte', valor: `Cobros ${DESDE} a ${HASTA} (excluye 27)` },
    { metric: 'fuente_cobros', valor: path.basename(COBROS) },
    { metric: 'fuente_saldos', valor: path.basename(SALDOS_NEW) },
    { metric: 'cobros_aplicados_count', valor: nCobros },
    { metric: 'cobros_aplicados_monto', valor: montoCobros },
    { metric: 'cobros_excluidos_del_27_plus', valor: nExcluidos27 },
    { metric: 'ok_saldo', valor: ok },
    { metric: 'diferencias_saldo', valor: diferencias.length },
    { metric: 'confirmados_no_en_nube', valor: confirmadosOk.length },
    { metric: 'no_en_nube_pendientes_revision', valor: noEnNubePendientes.length },
    { metric: 'total_a_revisar', valor: aRevisar.length },
    {
      metric: 'confirmados_lista',
      valor: [...CONFIRMADOS_NO_EN_NUBE].join(', '),
    },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(aRevisar), 'Inconsistencias');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(diferencias), 'Diff_saldos_justificadas');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cronologiaUniq), 'Cronologia');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(confirmadosOk), 'Confirmados_no_en_nube');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(noEnNubePendientes),
    'No_en_nube_pendientes'
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(justificaciones), 'Todos');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumen), 'Resumen');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      {
        nota: 'Prefijo new_ = reporte para revisión. Corte cobros al 26/7; NO se usaron cobros del 27.',
      },
      {
        nota: 'Justificación: saldo_al_16 − cobros de Cobros formulario.xlsx (cronológico) = saldo_esperado_cadena_26.',
      },
      {
        nota: 'CC-123, CC-143, CC-172, CC-199: confirmados OK que no estén en nube (hoja Confirmados_no_en_nube).',
      },
      {
        nota: 'Si nube cuadra con cadena pero archivo Saldos *new* no: el archivo suele traer saldo inicial de renovación sin abonos posteriores.',
      },
    ]),
    'Instrucciones'
  );

  XLSX.writeFile(wb, OUT);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(OUT)));
  } catch (e) {
    console.warn(e.message);
  }

  console.log(
    JSON.stringify(
      {
        resumen,
        sample_diff: diferencias.slice(0, 8),
        confirmados: confirmadosOk,
        pendientes_no_nube: noEnNubePendientes,
        out: OUT,
      },
      null,
      2
    )
  );
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

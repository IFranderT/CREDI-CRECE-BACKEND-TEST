/**
 * Diff de saldos en UNA hoja: fechas como encabezado (sin repetir)
 * codigo | nombre | saldo_inicial | 17 | 18 | ... | 26 | debía | archivo_new | carga_ayer | nube
 *
 * Saldo inicial:
 *  1) Si está en "Nuevos Creditos Julio 2027 (1).xlsx" → NUEVO préstamo (ignora carga 16)
 *  2) CrediCrece_carga_masiva_desde_cartera_16072026 (carga inicial)
 *  3) si no está: Nuevos_creditos / Renovaciones de la carga de ayer (corte 27)
 * Cadena = cobros solo hasta 26.
 * Comparación principal: nube vs Saldos Credicrece al 26072026 new.xlsx
 *
 * Uso: node src/scripts/justificar-saldos-columnas-cronologicas.js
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
const NUEVOS_JULIO = path.join(ROOT, 'Nuevos Creditos Julio 2027 (1).xlsx');
const OUT = path.join(ROOT, 'new_Inconsistencias_justificadas_cobros_formulario_v4.xlsx');

const DESDE = '2026-07-17';
const HASTA = '2026-07-26';
const TOL = 2;
const CONFIRMADOS_NO_EN_NUBE = new Set(['CC-123', 'CC-143', 'CC-172', 'CC-199']);
/** Encabezados de cobro por día (solo el número del día) */
const DIAS = ['17', '18', '19', '20', '21', '22', '23', '24', '25', '26'];
const FECHAS_DIA = Object.fromEntries(
  DIAS.map((d) => [d, `2026-07-${String(d).padStart(2, '0')}`])
);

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
  // DD-MM-YYYY o DD/MM/YYYY (archivo Nuevos Créditos)
  const m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
  if (m) {
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    return `${y}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
  }
  return '';
}

(async () => {
  const swb = XLSX.readFile(SALDOS_NEW);
  const saldos = XLSX.utils.sheet_to_json(swb.Sheets[swb.SheetNames[0]], { defval: '', raw: false });

  const wb16 = XLSX.readFile(CARGA16);
  const c16 = XLSX.utils.sheet_to_json(wb16.Sheets.Cartera, { defval: '' });
  const by16 = new Map(c16.map((r) => [String(r.codigo_cliente).toUpperCase(), r]));

  /** Prioridad: si aparece aquí = préstamo NUEVO (ignorar carga del 16) */
  const byNuevosJulio = new Map();
  if (fs.existsSync(NUEVOS_JULIO)) {
    const nwb = XLSX.readFile(NUEVOS_JULIO, { cellDates: true });
    const nrows = XLSX.utils.sheet_to_json(nwb.Sheets[nwb.SheetNames[0]], {
      defval: '',
      raw: false,
    });
    for (const r of nrows) {
      const code = codigoDe(pick(r, 'No', 'codigo_cliente'));
      if (!code) continue;
      byNuevosJulio.set(code, {
        codigo_cliente: code,
        nombre_completo: txt(pick(r, 'nombre_completo')),
        monto_desembolsado: num(pick(r, 'monto_desembolsado')),
        saldo_pendiente: num(pick(r, 'saldo_pendiente')),
        fecha_desembolso: fechaISO(pick(r, 'fecha_desembolso')),
        monto_pagado_historico: num(pick(r, 'monto_pagado_historico')),
      });
    }
  }

  const wb27 = fs.existsSync(CARGA27) ? XLSX.readFile(CARGA27) : null;
  const c27 = wb27 ? XLSX.utils.sheet_to_json(wb27.Sheets.Cartera, { defval: '' }) : [];
  const by27 = new Map(c27.map((r) => [String(r.codigo_cliente).toUpperCase(), r]));
  const excl27 = wb27
    ? XLSX.utils.sheet_to_json(wb27.Sheets.Excluidos || {}, { defval: '' })
    : [];
  const exclByCode = new Map(
    excl27.map((r) => [String(r.codigo_cliente || '').toUpperCase(), r])
  );
  const nuevos27 = wb27
    ? XLSX.utils.sheet_to_json(wb27.Sheets.Nuevos_creditos || {}, { defval: '' })
    : [];
  const byNuevo = new Map(
    nuevos27.map((r) => [String(r.codigo_cliente || '').toUpperCase(), r])
  );
  const reno27 = wb27
    ? XLSX.utils.sheet_to_json(wb27.Sheets.Renovaciones || {}, { defval: '' })
    : [];
  const byReno = new Map(
    reno27.map((r) => [String(r.codigo_cliente || '').toUpperCase(), r])
  );

  const cobRaw = XLSX.utils.sheet_to_json(
    XLSX.readFile(COBROS, { cellDates: true }).Sheets['Respuestas de formulario 1'],
    { defval: '', raw: true }
  );
  /** @type {Map<string, any[]>} */
  const cobrosByCode = new Map();
  let nExcl27 = 0;
  for (const r of cobRaw) {
    const fecha = fechaISO(r.Timestamp);
    if (!fecha || fecha < DESDE) continue;
    if (fecha > HASTA) {
      nExcl27 += 1;
      continue;
    }
    const code = codigoDe(r['ID del Cliente']);
    if (!code) continue;
    const pago = num(r['Pago: '] ?? r['Pago:']) || 0;
    if (pago <= 0) continue;
    if (!cobrosByCode.has(code)) cobrosByCode.set(code, []);
    cobrosByCode.get(code).push({
      fecha,
      pago: r2(pago),
      saldo_form: num(r['Saldo: '] ?? r['Saldo:']),
      usuario: txt(r.Usuario),
    });
  }
  for (const [, list] of cobrosByCode) list.sort((a, b) => a.fecha.localeCompare(b.fecha));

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
            p.saldo_pendiente, p.monto_desembolsado, p.monto_total_pagar
     FROM Clientes c
     LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.deleted_at IS NULL`
  );
  await conn.end();
  const byNube = new Map(nube.map((r) => [String(r.codigo).toUpperCase(), r]));

  function resolverSaldoInicial(code) {
    // 1) Archivo Nuevos Creditos Julio → siempre como préstamo nuevo (ignora el 16)
    const nj = byNuevosJulio.get(code);
    if (nj && nj.saldo_pendiente != null) {
      return {
        saldo_inicial: nj.saldo_pendiente,
        saldo_carga_inicial_16: null,
        origen_saldo_inicial: 'nuevos_creditos_julio',
        fecha_inicio_cadena: nj.fecha_desembolso || DESDE,
        monto_desembolsado_nuevo: nj.monto_desembolsado,
        ignora_carga_16: true,
      };
    }

    const c16row = by16.get(code);
    const saldo16 = c16row ? num(c16row.saldo_pendiente) : null;
    if (saldo16 != null) {
      return {
        saldo_inicial: saldo16,
        saldo_carga_inicial_16: saldo16,
        origen_saldo_inicial: 'carga_inicial_16',
        fecha_inicio_cadena: DESDE,
        monto_desembolsado_nuevo: null,
        ignora_carga_16: false,
      };
    }
    const reno = byReno.get(code);
    if (reno && num(reno.saldo_nuevo_inicial) != null) {
      return {
        saldo_inicial: num(reno.saldo_nuevo_inicial),
        saldo_carga_inicial_16: null,
        origen_saldo_inicial: 'renovacion_carga_ayer',
        fecha_inicio_cadena: fechaISO(reno.fecha_nuevo) || DESDE,
        monto_desembolsado_nuevo: num(reno.monto_nuevo),
        ignora_carga_16: false,
      };
    }
    const neu = byNuevo.get(code);
    if (neu && num(neu.saldo_inicial) != null) {
      return {
        saldo_inicial: num(neu.saldo_inicial),
        saldo_carga_inicial_16: null,
        origen_saldo_inicial: 'nuevo_credito_carga_ayer',
        fecha_inicio_cadena: fechaISO(neu.fecha_desembolso) || DESDE,
        monto_desembolsado_nuevo: num(neu.monto),
        ignora_carga_16: false,
      };
    }
    return {
      saldo_inicial: null,
      saldo_carga_inicial_16: null,
      origen_saldo_inicial: 'sin_dato',
      fecha_inicio_cadena: DESDE,
      monto_desembolsado_nuevo: null,
      ignora_carga_16: false,
    };
  }

  function buildRow(code, nombre, cedula, saldoArch) {
    const n = byNube.get(code);
    const saldoNube = n && n.saldo_pendiente != null ? Number(n.saldo_pendiente) : null;
    const c27row = by27.get(code);
    const saldoCargaAyer = c27row ? num(c27row.saldo_pendiente) : null;
    const init = resolverSaldoInicial(code);
    const cobros = cobrosByCode.get(code) || [];
    const excl = exclByCode.get(code);
    const reno = byReno.get(code);
    const neu = byNuevo.get(code);
    const nj = byNuevosJulio.get(code);
    const c16row = by16.get(code);

    const fechaInicio = init.fecha_inicio_cadena || DESDE;
    /** Montos por día: en Nuevos Julio solo cuentan cobros DESPUÉS del desembolso */
    const esNuevoJulio = init.origen_saldo_inicial === 'nuevos_creditos_julio';
    const montoPorDia = Object.fromEntries(DIAS.map((d) => [d, 0]));
    const cobrosPorFecha = new Map();
    let cobrosIgnoradosAntes = 0;
    let numCobrosAplicados = 0;
    for (const c of cobros) {
      const dia = String(Number(c.fecha.slice(8, 10)));
      if (!(dia in montoPorDia)) continue;
      // Nuevo crédito: pagos en la fecha de desembolso o antes = liquidación del viejo (no cuentan)
      if (esNuevoJulio && c.fecha <= fechaInicio) {
        cobrosIgnoradosAntes = r2(cobrosIgnoradosAntes + c.pago);
        continue;
      }
      montoPorDia[dia] = r2(montoPorDia[dia] + c.pago);
      if (!cobrosPorFecha.has(c.fecha)) cobrosPorFecha.set(c.fecha, []);
      cobrosPorFecha.get(c.fecha).push(c);
    }

    let saldoRun = init.saldo_inicial;
    let sumCobros = 0;

    // Renovación de carga ayer solo si NO viene del archivo Nuevos Julio
    const fechaReno =
      !init.ignora_carga_16 && reno ? fechaISO(reno.fecha_nuevo) : '';
    const saldoReno =
      !init.ignora_carga_16 && reno ? num(reno.saldo_nuevo_inicial) : null;

    for (const dia of DIAS) {
      const fecha = FECHAS_DIA[dia];
      if (fechaReno && saldoReno != null && fecha === fechaReno) {
        saldoRun = saldoReno;
      }
      // Otros créditos nuevos (no Julio): no aplicar cobros antes del desembolso
      if (
        !esNuevoJulio &&
        fecha < fechaInicio &&
        init.origen_saldo_inicial !== 'carga_inicial_16'
      ) {
        continue;
      }
      const delDia = cobrosPorFecha.get(fecha) || [];
      for (const c of delDia) {
        if (
          !esNuevoJulio &&
          c.fecha < fechaInicio &&
          init.origen_saldo_inicial !== 'carga_inicial_16'
        ) {
          continue;
        }
        // Reinicio implícito solo si partimos de carga 16 (no Nuevos Julio)
        if (
          init.origen_saldo_inicial === 'carga_inicial_16' &&
          saldoRun != null &&
          saldoRun <= TOL &&
          c.saldo_form != null &&
          c.saldo_form > TOL &&
          c.pago > 0 &&
          !(fechaReno && fecha === fechaReno)
        ) {
          saldoRun = r2(c.saldo_form + c.pago);
        }
        if (saldoRun == null) {
          if (c.saldo_form != null) saldoRun = r2(c.saldo_form + c.pago);
          else continue;
        }
        saldoRun = r2(Math.max(0, Number(saldoRun) - c.pago));
        sumCobros = r2(sumCobros + c.pago);
        numCobrosAplicados += 1;
      }
    }

    const col = {
      codigo_cliente: code,
      cedula,
      nombre_completo: nombre,
      cobrador_nube: n?.cobrador_email || '',
      estado: '',
      revisar: '',
      origen_saldo_inicial: init.origen_saldo_inicial,
      saldo_carga_inicial_16: c16row ? num(c16row.saldo_pendiente) : null,
      ignora_carga_16: init.ignora_carga_16 ? 'SI' : 'NO',
      monto_desembolsado_nuevo: init.monto_desembolsado_nuevo,
      saldo_inicial: init.saldo_inicial,
      fecha_inicio_cadena: fechaInicio,
      cobros_ignorados_hasta_desembolso: esNuevoJulio ? cobrosIgnoradosAntes : '',
    };
    for (const dia of DIAS) {
      col[dia] = montoPorDia[dia] > 0 ? montoPorDia[dia] : '';
    }

    const saldoEsperado = saldoRun;
    const diffNubeArch =
      saldoArch != null && saldoNube != null ? r2(saldoNube - saldoArch) : null;
    const diffEspArch =
      saldoArch != null && saldoEsperado != null ? r2(saldoEsperado - saldoArch) : null;
    const diffNubeEsp =
      saldoNube != null && saldoEsperado != null ? r2(saldoNube - saldoEsperado) : null;
    const diffNubeCargaAyer =
      saldoNube != null && saldoCargaAyer != null ? r2(saldoNube - saldoCargaAyer) : null;
    const diffEspCargaAyer =
      saldoEsperado != null && saldoCargaAyer != null
        ? r2(saldoEsperado - saldoCargaAyer)
        : null;

    col.total_cobros_17_a_26 = sumCobros;
    col.num_cobros = numCobrosAplicados;
    col.saldo_que_debia_ser_al_26 = saldoEsperado;
    col.saldo_archivo_new = saldoArch;
    col.saldo_carga_ayer_27 = saldoCargaAyer;
    col.saldo_que_tienen_nube = saldoNube;
    col.diff_nube_vs_archivo = diffNubeArch;
    col.diff_esperado_vs_archivo = diffEspArch;
    col.diff_nube_vs_esperado = diffNubeEsp;
    col.diff_nube_vs_carga_ayer = diffNubeCargaAyer;
    col.diff_esperado_vs_carga_ayer = diffEspCargaAyer;

    let estado = 'OK';
    let justificacion = '';
    let revisar = 'NO';

    if (CONFIRMADOS_NO_EN_NUBE.has(code)) {
      estado = 'CONFIRMADO_NO_DEBE_ESTAR';
      justificacion = `Confirmado: no debe estar en nube. ${excl?.motivo || ''}`.trim();
    } else if (init.origen_saldo_inicial === 'sin_dato') {
      estado = 'SIN_SALDO_INICIAL';
      revisar = 'SI';
      justificacion =
        'No aparece en carga inicial 16 ni en Nuevos/Renovaciones de la carga de ayer.';
    } else if (saldoNube == null) {
      estado = 'NO_EN_NUBE';
      revisar = 'SI';
      justificacion = excl
        ? `Excluido carga 27 (${excl.motivo}). Cadena al 26 = C$ ${saldoEsperado}`
        : `Sin activo en nube. Cadena al 26 = C$ ${saldoEsperado}`;
    } else if (diffNubeArch != null && Math.abs(diffNubeArch) > TOL) {
      estado = 'DIFERENCIA_SALDO';
      revisar = 'SI';
      if (
        esNuevoJulio &&
        cobrosIgnoradosAntes > 0 &&
        diffNubeEsp != null &&
        Math.abs(r2(Number(diffNubeEsp) + cobrosIgnoradosAntes)) <= TOL
      ) {
        justificacion = `Nube restó C$ ${cobrosIgnoradosAntes} del día de desembolso o antes (liquidación del crédito viejo). Ese cobro no debe aplicar al préstamo nuevo. Debía quedar C$ ${saldoEsperado}.`;
      } else if (diffNubeEsp != null && Math.abs(diffNubeEsp) <= TOL) {
        justificacion =
          'Nube = análisis (carga inicial/nuevo − cobros≤26). Archivo Saldos *new* no cuadra (a menudo trae saldo de renovación sin restar cobros).';
      } else if (diffEspArch != null && Math.abs(diffEspArch) <= TOL) {
        justificacion =
          'Archivo = saldo que debía al 26. Nube difiere (posible liquidación del viejo aplicada al nuevo, cobro del 27 u otro ajuste).';
      } else if (diffNubeCargaAyer != null && Math.abs(diffNubeCargaAyer) <= TOL) {
        justificacion =
          'Nube = carga de ayer. El análisis al 26 difiere (la carga de ayer pudo incluir cobros del 27 o liquidación del viejo).';
      } else {
        justificacion = `Archivo C$ ${saldoArch} | debía C$ ${saldoEsperado} | carga_ayer C$ ${saldoCargaAyer} | nube C$ ${saldoNube}`;
      }
    } else {
      justificacion = 'Archivo ≈ nube (±2)';
    }

    col.estado = estado;
    col.justificacion = justificacion;
    col.revisar = revisar;
    col.motivo_excluido_carga27 = excl?.motivo || '';
    col.fecha_desembolso_nuevo =
      (nj && nj.fecha_desembolso) ||
      (neu ? fechaISO(neu.fecha_desembolso) || neu.fecha_desembolso : '') ||
      '';
    return col;
  }

  const headers = [
    'codigo_cliente',
    'cedula',
    'nombre_completo',
    'cobrador_nube',
    'estado',
    'revisar',
    'origen_saldo_inicial',
    'ignora_carga_16',
    'saldo_carga_inicial_16',
    'monto_desembolsado_nuevo',
    'saldo_inicial',
    'fecha_inicio_cadena',
    'cobros_ignorados_hasta_desembolso',
    ...DIAS,
    'total_cobros_17_a_26',
    'num_cobros',
    'saldo_que_debia_ser_al_26',
    'saldo_archivo_new',
    'saldo_carga_ayer_27',
    'saldo_que_tienen_nube',
    'diff_nube_vs_archivo',
    'diff_esperado_vs_archivo',
    'diff_nube_vs_esperado',
    'diff_nube_vs_carga_ayer',
    'diff_esperado_vs_carga_ayer',
    'justificacion',
    'motivo_excluido_carga27',
    'fecha_desembolso_nuevo',
  ];

  const todas = [];
  const aRevisar = [];
  const confirmados = [];

  for (const s of saldos) {
    const code = codigoDe(pick(s, 'No'));
    if (!code) continue;
    const row = buildRow(
      code,
      txt(pick(s, 'nombre_completo')),
      txt(pick(s, 'cedula')),
      num(pick(s, 'saldo_pendiente', ' saldo_pendiente '))
    );
    for (const h of headers) if (row[h] === undefined) row[h] = '';
    todas.push(row);
    if (row.revisar === 'SI') aRevisar.push(row);
    if (CONFIRMADOS_NO_EN_NUBE.has(code)) confirmados.push(row);
  }

  const inconsistencias = aRevisar;
  const okNubeVsArch = todas.filter(
    (r) =>
      r.saldo_que_tienen_nube !== '' &&
      r.saldo_archivo_new !== '' &&
      r.diff_nube_vs_archivo !== '' &&
      Math.abs(Number(r.diff_nube_vs_archivo)) <= TOL
  ).length;
  const okNubeVsEsp = todas.filter(
    (r) =>
      r.diff_nube_vs_esperado !== '' && Math.abs(Number(r.diff_nube_vs_esperado)) <= TOL
  ).length;
  const okEspVsCargaAyer = todas.filter(
    (r) =>
      r.diff_esperado_vs_carga_ayer !== '' &&
      Math.abs(Number(r.diff_esperado_vs_carga_ayer)) <= TOL
  ).length;

  const resumen = [
    { metric: 'corte_cobros', valor: `${DESDE} a ${HASTA} (sin 27)` },
    { metric: 'fuente_cobros', valor: path.basename(COBROS) },
    { metric: 'saldo_inicial_prioridad', valor: '1) Nuevos Creditos Julio 2027 (1)  2) carga 16  3) Nuevos/Renovaciones carga ayer' },
    { metric: 'nuevos_julio_archivo', valor: path.basename(NUEVOS_JULIO) },
    { metric: 'nuevos_julio_filas', valor: byNuevosJulio.size },
    { metric: 'comparacion_principal', valor: 'nube vs Saldos Credicrece al 26072026 new.xlsx' },
    { metric: 'filas_total', valor: todas.length },
    { metric: 'filas_inconsistencias_nube_vs_archivo', valor: inconsistencias.length },
    { metric: 'ok_nube_vs_archivo', valor: okNubeVsArch },
    { metric: 'ok_nube_vs_esperado_26', valor: okNubeVsEsp },
    { metric: 'ok_esperado_26_vs_carga_ayer', valor: okEspVsCargaAyer },
    { metric: 'confirmados_no_en_nube', valor: confirmados.length },
    { metric: 'cobros_excluidos_27_plus', valor: nExcl27 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(inconsistencias, { header: headers }),
    'Inconsistencias'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(todas, { header: headers }),
    'Todos_con_columnas'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(confirmados, { header: headers }),
    'Confirmados_no_en_nube'
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumen), 'Resumen');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      {
        nota: 'Si el código está en "Nuevos Creditos Julio 2027 (1).xlsx", se IGNORA la carga del 16 y se toma ese saldo/fecha_desembolso como préstamo NUEVO.',
      },
      {
        nota: 'En esos nuevos: NO se restan cobros del día de desembolso ni anteriores (liquidación del crédito viejo). Solo cobros POSTERIORES al desembolso.',
      },
      {
        nota: 'Si no está en Nuevos Julio: saldo_inicial de la carga del 16; si tampoco, de Nuevos/Renovaciones de la carga masiva de ayer.',
      },
      {
        nota: 'Columnas 17…26 = solo montos que sí aplican al crédito vigente. cobros_ignorados_hasta_desembolso = liquidación previa.',
      },
      {
        nota: 'Comparar: saldo_que_tienen_nube vs saldo_archivo_new. También vs saldo_carga_ayer_27.',
      },
      {
        nota: 'CC-123,143,172,199 confirmados: no deben estar en nube.',
      },
    ]),
    'Instrucciones'
  );

  const outAlt = path.join(ROOT, 'new_Inconsistencias_justificadas_cobros_formulario_v4b.xlsx');
  try {
    XLSX.writeFile(wb, OUT);
  } catch (e) {
    console.warn('No se pudo sobrescribir (¿Excel abierto?):', e.message);
    XLSX.writeFile(wb, outAlt);
    console.warn('Escrito en', outAlt);
  }
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(OUT)));
  } catch (e) {
    try {
      XLSX.writeFile(
        wb,
        path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(outAlt))
      );
    } catch (e2) {
      console.warn(e2.message);
    }
  }

  const sinIni = inconsistencias.filter((r) => r.origen_saldo_inicial === 'sin_dato');
  const sample24 = todas.find((r) => r.codigo_cliente === 'CC-24');
  const sample118 = todas.find((r) => r.codigo_cliente === 'CC-118');
  const deNuevosJulio = todas.filter((r) => r.origen_saldo_inicial === 'nuevos_creditos_julio');
  console.log(
    JSON.stringify(
      {
        inconsistencias: inconsistencias.length,
        nuevos_julio: byNuevosJulio.size,
        de_nuevos_julio_en_saldos: deNuevosJulio.length,
        ok_nube_vs_esperado: okNubeVsEsp,
        ok_esperado_vs_carga_ayer: okEspVsCargaAyer,
        sin_saldo_inicial: sinIni.length,
        sample_CC118_Sayra: sample118,
        sample_CC24: sample24,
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

/**
 * Genera carga masiva corte 2026-07-27 (empezar de 0 hoy) a partir de:
 * - CrediCrece_carga_masiva_desde_cartera_16072026.xlsx (corte 16/7)
 * - Todoslospagosal26-7-26.xlsx (cobros 17–26 jul)
 * - Nuevos Creditos Julio 2026.xlsx (créditos no incluidos / renovaciones)
 *
 * Uso: node src/scripts/generar-carga-corte-2707.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const { PLANTILLA_COLUMNAS } = require('../utils/cargaMasivaPrestamos');
const { parseTasaMensualInput, calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { normalizarCedula } = require('../utils/cedulaNic');

const ROOT = path.join(__dirname, '../../..');
const CARGA_INICIAL = path.join(ROOT, 'CrediCrece_carga_masiva_desde_cartera_16072026.xlsx');
const FUENTE = path.join(ROOT, 'Cartera_cedicrece_16072026_DIAS_Y_REVISION_TASA.xlsx');
const COBROS = path.join(ROOT, 'Todoslospagosal26-7-26.xlsx');
const NUEVOS = path.join(ROOT, 'Nuevos Creditos Julio 2026.xlsx');
const OUT_XLSX = path.join(ROOT, 'CrediCrece_carga_masiva_corte_27072026.xlsx');
const OUT_CSV = path.join(ROOT, 'CrediCrece_carga_masiva_corte_27072026.csv');
const OUT_DL = path.join(
  process.env.USERPROFILE || '',
  'Downloads',
  'CrediCrece_carga_masiva_corte_27072026.xlsx'
);
const OUT_INCONS = path.join(ROOT, 'Inconsistencias_completas_corte_27072026.xlsx');

const CORTE_CARGA = '2026-07-16';
/** Snapshot listo para empezar a operar este día (solo Cartera; sin cobros individuales del form). */
const FECHA_INICIO_APP = '2026-07-27';
/** Incluye cobros del form hasta esta fecha para ajustar saldo/histórico en la fila. */
const COBROS_HASTA = '2026-07-27';
const TOL = 2;

const COLUMNAS = PLANTILLA_COLUMNAS;

const DIAS_ALIASES = {
  L: 'LUNES',
  LU: 'LUNES',
  LUN: 'LUNES',
  LUNES: 'LUNES',
  M: 'MARTES',
  MA: 'MARTES',
  MAR: 'MARTES',
  MARTES: 'MARTES',
  X: 'MIERCOLES',
  MI: 'MIERCOLES',
  MIE: 'MIERCOLES',
  MIERCOLES: 'MIERCOLES',
  J: 'JUEVES',
  JU: 'JUEVES',
  JUE: 'JUEVES',
  JUEVES: 'JUEVES',
  V: 'VIERNES',
  VI: 'VIERNES',
  VIE: 'VIERNES',
  VIERNES: 'VIERNES',
  S: 'SABADO',
  SA: 'SABADO',
  SAB: 'SABADO',
  SABADO: 'SABADO',
  D: 'DOMINGO',
  DO: 'DOMINGO',
  DOM: 'DOMINGO',
  DOMINGO: 'DOMINGO',
};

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
  const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
  if (m) {
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    // Formulario USA: M/D/Y
    return `${y}-${String(m[1]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
  }
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return fechaISO(d);
  return '';
}

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,]/gi, '').trim());
  return Number.isFinite(n) ? n : null;
}

function r2(v) {
  return Number(Number(v || 0).toFixed(2));
}

function txt(v) {
  return String(v ?? '').trim();
}

function codigoDe(id) {
  const n = parseInt(String(id).replace(/^CC-/i, ''), 10);
  return Number.isFinite(n) && n >= 1 ? `CC-${n}` : '';
}

function pick(row, ...keys) {
  for (const k of keys) {
    if (row[k] != null && row[k] !== '') return row[k];
  }
  // headers con espacios
  for (const [k, v] of Object.entries(row)) {
    const nk = String(k).trim().toLowerCase();
    for (const want of keys) {
      if (nk === String(want).trim().toLowerCase()) return v;
    }
  }
  return '';
}

function mapCobradorEmail(raw) {
  const s = String(raw || '')
    .trim()
    .toLowerCase();
  if (!s) return '';
  if (s.includes('1') || s.includes('vielka')) return 'cobrador1';
  if (s.includes('2')) return 'cobrador2';
  if (s.includes('@')) return s;
  return s;
}

function normalizarDiasCobro(raw) {
  const s0 = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
  if (!s0) return { dias: '', esMes: false };

  // "15 y 30 de cada mes" / "15,30"
  const numsMes = [...s0.matchAll(/\b([1-9]|[12]\d|3[01])\b/g)].map((m) => Number(m[1]));
  if (/MES|QUINCEN|15.*30|30.*15/.test(s0) && numsMes.length) {
    const uniq = [...new Set(numsMes)].filter((n) => n >= 1 && n <= 31);
    if (uniq.length) return { dias: uniq.join(','), esMes: true };
  }

  const s = s0
    .replace(/\s+Y\s+/g, ',')
    .replace(/[;/|]/g, ',')
    .replace(/\s+/g, ' ')
    .trim();

  if (/^[\d,\s]+$/.test(s)) {
    return {
      dias: s
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
        .join(','),
      esMes: true,
    };
  }
  const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const tok = p.replace(/\s+/g, '');
    const alias = DIAS_ALIASES[tok] || DIAS_ALIASES[p.split(/\s+/)[0]];
    if (alias && !out.includes(alias)) out.push(alias);
  }
  return { dias: out.join(','), esMes: false };
}

function detectarTipoFrecuencia(diasRaw) {
  const norm = normalizarDiasCobro(diasRaw);
  if (norm.esMes && norm.dias) {
    return { tipo: 'DIAS_MES', dias_cobro: '', dias_mes: norm.dias };
  }
  return { tipo: 'SEMANAL', dias_cobro: norm.dias, dias_mes: '' };
}

function totalContrato(fila) {
  const monto = Number(fila.monto_desembolsado) || 0;
  const plazo = Math.floor(Number(fila.plazo_semanas) || 0);
  if (monto <= 0 || plazo <= 0) return null;
  try {
    const tipo = String(fila.tipo_frecuencia || 'SEMANAL').toUpperCase();
    const diasArr = String(tipo === 'DIAS_MES' ? fila.dias_mes || fila.dias_cobro : fila.dias_cobro || '')
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const fin = calcularCuotaYDistribucion(
      monto,
      plazo,
      tipo === 'DIAS_MES' ? [1] : diasArr.length ? diasArr : ['LUNES'],
      parseTasaMensualInput(fila.tasa_mensual),
      {
        tipo_frecuencia: tipo,
        dias_mes:
          tipo === 'DIAS_MES'
            ? diasArr.map((d) => Number(d)).filter((n) => n >= 1 && n <= 31)
            : undefined,
      }
    );
    return r2(fin.montoTotalPagar);
  } catch {
    return null;
  }
}

function splitNombre(nombre) {
  const parts = txt(nombre)
    .replace(/\s+/g, ' ')
    .split(' ')
    .filter(Boolean);
  if (parts.length <= 1) return { primer_nombre: parts[0] || '', primer_apellido: '' };
  if (parts.length === 2) return { primer_nombre: parts[0], primer_apellido: parts[1] };
  if (parts.length === 3) {
    return { primer_nombre: parts[0], segundo_nombre: parts[1], primer_apellido: parts[2] };
  }
  return {
    primer_nombre: parts[0],
    segundo_nombre: parts[1],
    primer_apellido: parts[2],
    segundo_apellido: parts.slice(3).join(' '),
  };
}

function tasaParaCarga(raw, plazo) {
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0 && n <= 1) return Number((n * 100).toFixed(2)); // 0.15 → 15
  if (Number.isFinite(n) && n > 1 && n <= 100) return n;
  const parsed = parseTasaMensualInput(raw);
  if (parsed > 0 && parsed <= 1) return Number((parsed * 100).toFixed(2));
  return 10;
}

function main() {
  const cargaWb = XLSX.readFile(CARGA_INICIAL);
  const carteraCarga = XLSX.utils.sheet_to_json(cargaWb.Sheets.Cartera, { defval: '' });
  const excluidosPrev = XLSX.utils.sheet_to_json(cargaWb.Sheets.Excluidos || {}, { defval: '' });
  const revisarPrev = XLSX.utils.sheet_to_json(cargaWb.Sheets.Revisar_cobrador || {}, {
    defval: '',
  });
  const cedAdjPrev = XLSX.utils.sheet_to_json(cargaWb.Sheets.Cedulas_ajustadas || {}, {
    defval: '',
  });

  const fuenteWb = XLSX.readFile(FUENTE);
  const fuenteCartera = XLSX.utils.sheet_to_json(fuenteWb.Sheets.Cartera, { defval: '' });
  const canceladosFuente = XLSX.utils.sheet_to_json(fuenteWb.Sheets.Cancelados || {}, {
    defval: '',
  });
  const pagos1718 = XLSX.utils.sheet_to_json(fuenteWb.Sheets.Pagos_aplicados_17_18 || {}, {
    defval: '',
  });

  const cobrosWb = XLSX.readFile(COBROS, { cellDates: true });
  const cobrosRaw = XLSX.utils.sheet_to_json(cobrosWb.Sheets['Respuestas de formulario 1'], {
    defval: '',
    raw: true,
  });

  const nuevosWb = XLSX.readFile(NUEVOS, { cellDates: true });
  const nuevosRaw = XLSX.utils.sheet_to_json(nuevosWb.Sheets[nuevosWb.SheetNames[0]], {
    defval: '',
    raw: true,
  });

  const fuenteByNo = new Map();
  for (const r of fuenteCartera) {
    const no = Number(r.No);
    if (Number.isFinite(no)) fuenteByNo.set(no, r);
  }
  const pagos1718ByNo = new Map();
  for (const r of pagos1718) {
    const no = Number(r.No);
    if (Number.isFinite(no)) pagos1718ByNo.set(no, r);
  }

  /** @type {Map<string, any>} */
  const estado = new Map();

  function seedFromCarga(row) {
    const code = txt(row.codigo_cliente).toUpperCase();
    const no = parseInt(code.replace(/^CC-/, ''), 10);
    const f = fuenteByNo.get(no);
    const p1718 = pagos1718ByNo.get(no);
    let saldoBase = num(row.saldo_pendiente) ?? 0;
    let fechaUltBase = txt(row.fecha_ultimo_abono) || '';
    if (p1718 && num(p1718.saldo_antes) != null) {
      saldoBase = num(p1718.saldo_antes);
      const origen = txt(f?.fecha_ultimo_abono_origen || '');
      if (origen === 'pagos_17_18_julio') {
        const prev = txt(f?.fecha_desembolso || '');
        fechaUltBase = prev && prev <= CORTE_CARGA ? prev : '';
      } else if (fechaUltBase > CORTE_CARGA) {
        fechaUltBase = txt(f?.fecha_desembolso || '') || '';
      }
    }

    const total = totalContrato(row);
    estado.set(code, {
      ...row,
      codigo_cliente: code,
      _no: no,
      saldo_base: r2(saldoBase),
      saldo: r2(saldoBase),
      fecha_ultimo_base: fechaUltBase,
      fecha_ultimo: fechaUltBase,
      total_contrato: total,
      pagos: [],
      sum_pagos: 0,
      liquidado: false,
      origen: 'carga',
    });
  }

  for (const row of carteraCarga) seedFromCarga(row);

  for (const r of canceladosFuente) {
    const code = codigoDe(r.No);
    if (!code || estado.has(code)) continue;
    const saldoAntes =
      num(r.saldo_pendiente) === 0 ? num(r.monto_pagado_17_18) : num(r.saldo_pendiente);
    estado.set(code, {
      codigo_cliente: code,
      nombre_completo: txt(r.nombre_completo),
      cedula: txt(r.cedula),
      cobrador_email: /2/i.test(txt(r.cobrador)) ? 'cobrador2' : 'cobrador1',
      monto_desembolsado: num(r.monto_desembolsado) || 0,
      plazo_semanas: '',
      tasa_mensual: 10,
      tipo_frecuencia: 'SEMANAL',
      dias_cobro: '',
      dias_mes: '',
      fecha_desembolso: '',
      saldo_pendiente: 0,
      monto_pagado_historico: num(r.monto_pagado_historico) || 0,
      fecha_ultimo_abono: txt(r.fecha_cancelacion),
      semanas_pagadas: '',
      latitud: '',
      longitud: '',
      orden_visita: '',
      documento_tipo: 'nacional',
      primer_nombre: '',
      primer_apellido: '',
      segundo_nombre: '',
      segundo_apellido: '',
      telefono: '',
      direccion: '',
      actividad_economica: '',
      _no: Number(r.No),
      saldo_base: r2(saldoAntes || 0),
      saldo: r2(saldoAntes || 0),
      fecha_ultimo_base: '',
      fecha_ultimo: '',
      total_contrato: null,
      pagos: [],
      sum_pagos: 0,
      liquidado: false,
      origen: 'cancelado_previo',
      _solo_validacion: true,
    });
  }

  const canc1718 = XLSX.utils.sheet_to_json(fuenteWb.Sheets.Cancelados_17_18 || {}, {
    defval: '',
  });
  for (const r of canc1718) {
    const code = codigoDe(r.No);
    const st = estado.get(code);
    if (!st) continue;
    if (num(r.saldo_antes) != null) {
      st.saldo_base = r2(num(r.saldo_antes));
      st.saldo = st.saldo_base;
    }
  }

  // --- Nuevos créditos normalizados ---
  const nuevosNorm = [];
  for (const r of nuevosRaw) {
    const no = Number(pick(r, 'No', 'no', 'codigo_cliente'));
    if (!Number.isFinite(no) || no < 1) continue;
    const code = `CC-${no}`;
    const diasRaw = pick(r, 'dias_cobro', 'dias_mes');
    const freq = detectarTipoFrecuencia(diasRaw);
    const nombre = txt(pick(r, 'nombre_completo'));
    const parts = {
      primer_nombre: txt(pick(r, 'primer_nombre')),
      primer_apellido: txt(pick(r, 'primer_apellido')),
      segundo_nombre: txt(pick(r, 'segundo_nombre')),
      segundo_apellido: txt(pick(r, 'segundo_apellido')),
    };
    if (!parts.primer_nombre && nombre) Object.assign(parts, splitNombre(nombre));
    const monto = num(pick(r, 'monto_desembolsado')) || 0;
    const saldo = num(pick(r, 'saldo_pendiente'));
    const plazo = Math.floor(num(pick(r, 'plazo_semanas')) || 0);
    const tasa = tasaParaCarga(pick(r, 'tasa_mensual'), plazo);
    const fd = fechaISO(pick(r, 'fecha_desembolso')) || CORTE_CARGA;
    const fila = {
      codigo_cliente: code,
      cedula: normalizarCedula(txt(pick(r, 'cedula'))) || txt(pick(r, 'cedula')),
      documento_tipo: 'nacional',
      ...parts,
      nombre_completo: nombre || [parts.primer_nombre, parts.segundo_nombre, parts.primer_apellido, parts.segundo_apellido].filter(Boolean).join(' '),
      telefono: txt(pick(r, 'telefono')),
      direccion: txt(pick(r, 'direccion')),
      actividad_economica: txt(pick(r, 'actividad_economica')),
      cobrador_email: mapCobradorEmail(pick(r, 'cobrador_email', 'cobrador')),
      monto_desembolsado: monto,
      plazo_semanas: plazo || '',
      tasa_mensual: tasa,
      tipo_frecuencia: freq.tipo,
      dias_cobro: freq.dias_cobro,
      dias_mes: freq.dias_mes,
      fecha_desembolso: fd,
      saldo_pendiente: saldo != null ? r2(saldo) : null,
      monto_pagado_historico: num(pick(r, 'monto_pagado_historico')),
      fecha_ultimo_abono: fechaISO(pick(r, 'fecha_ultimo_abono')) || '',
      semanas_pagadas: pick(r, 'semanas_pagadas') || '',
      latitud: pick(r, 'latitud') || '',
      longitud: pick(r, 'longitud') || '',
      orden_visita: pick(r, 'orden_visita') || '',
    };
    if (fila.saldo_pendiente == null) {
      const tot = totalContrato(fila);
      fila.saldo_pendiente = tot != null ? tot : monto;
    }
    nuevosNorm.push({ ...fila, _no: no, _fecha: fd });
  }

  // --- Parse cobros ---
  const cobros = [];
  const cobrosHoy = [];
  for (const r of cobrosRaw) {
    const fecha = fechaISO(r.Timestamp);
    if (!fecha || fecha <= CORTE_CARGA) continue;
    const code = codigoDe(r['ID del Cliente']);
    const pago = num(r['Pago: '] ?? r['Pago:']) || 0;
    const saldoForm = num(r['Saldo: '] ?? r['Saldo:']);
    const item = {
      fecha,
      codigo: code,
      id_raw: r['ID del Cliente'],
      nombre: txt(r['Nombre del Cliente']),
      pago: r2(pago),
      saldo_form: saldoForm == null ? null : r2(saldoForm),
      usuario: txt(r.Usuario),
      obs: txt(r.Observaciones),
    };
    if (fecha > COBROS_HASTA) {
      cobrosHoy.push(item);
      continue;
    }
    cobros.push(item);
  }
  cobros.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.codigo.localeCompare(b.codigo));

  const inconsistencias = [];
  let seq = 0;
  const push = (row) => {
    seq += 1;
    inconsistencias.push({
      n: seq,
      tipo: row.tipo,
      codigo_cliente: row.codigo_cliente || '',
      nombre: row.nombre || '',
      campo: row.campo || '',
      valor_esperado: row.valor_esperado ?? '',
      valor_formulario: row.valor_formulario ?? '',
      diferencia: row.diferencia ?? '',
      fecha: row.fecha || '',
      pago: row.pago ?? '',
      detalle: row.detalle || '',
    });
  };

  push({
    tipo: 'RESUMEN',
    detalle: `Carga inicial ${path.basename(CARGA_INICIAL)} (${CORTE_CARGA}). Cobros ${path.basename(COBROS)} hasta ${COBROS_HASTA}. Nuevos: ${path.basename(NUEVOS)}. Arranque app ${FECHA_INICIO_APP}.`,
  });

  // Eventos: desembolsos nuevos + cobros (mismo día: desembolso primero)
  const eventos = [
    ...nuevosNorm.map((n) => ({ tipo: 'desembolso', fecha: n._fecha, code: n.codigo_cliente, data: n })),
    ...cobros.map((c) => ({ tipo: 'cobro', fecha: c.fecha, code: c.codigo, data: c })),
  ].sort((a, b) => {
    const df = a.fecha.localeCompare(b.fecha);
    if (df) return df;
    if (a.tipo === b.tipo) return String(a.code).localeCompare(String(b.code));
    return a.tipo === 'desembolso' ? -1 : 1;
  });

  const porDia = {};
  const renovados = [];

  function aplicarCobro(c) {
    porDia[c.fecha] = porDia[c.fecha] || { n: 0, monto: 0 };
    porDia[c.fecha].n += 1;
    porDia[c.fecha].monto = r2(porDia[c.fecha].monto + c.pago);

    if (!c.codigo) {
      push({
        tipo: 'SIN_CODIGO',
        nombre: c.nombre,
        fecha: c.fecha,
        pago: c.pago,
        detalle: `ID formulario: ${c.id_raw}`,
      });
      return;
    }

    let st = estado.get(c.codigo);
    if (!st) {
      push({
        tipo: 'CLIENTE_NO_EN_CARGA',
        codigo_cliente: c.codigo,
        nombre: c.nombre,
        fecha: c.fecha,
        pago: c.pago,
        valor_formulario: c.saldo_form,
        detalle: 'Aparece en formulario pero no está en carga ni en nuevos créditos aún',
      });
      st = {
        codigo_cliente: c.codigo,
        nombre_completo: c.nombre,
        saldo_base: null,
        saldo: c.saldo_form != null ? r2(c.saldo_form + c.pago) : null,
        fecha_ultimo: '',
        pagos: [],
        sum_pagos: 0,
        liquidado: false,
        origen: 'solo_formulario',
        _solo_validacion: true,
        total_contrato: null,
      };
      estado.set(c.codigo, st);
    }

    const saldoAntes = st.saldo;
    if (saldoAntes == null) {
      push({
        tipo: 'SIN_SALDO_BASE',
        codigo_cliente: c.codigo,
        nombre: c.nombre || st.nombre_completo,
        fecha: c.fecha,
        pago: c.pago,
        valor_formulario: c.saldo_form,
        detalle: 'No hay saldo base para validar',
      });
      st.pagos.push(c);
      st.sum_pagos = r2(st.sum_pagos + c.pago);
      if (c.saldo_form != null) st.saldo = c.saldo_form;
      st.fecha_ultimo = c.fecha;
      return;
    }

    const esperadoDespues = r2(Math.max(0, saldoAntes - c.pago));
    const diffForm = c.saldo_form != null ? r2(c.saldo_form - esperadoDespues) : null;
    if (c.saldo_form != null) {
      if (Math.abs(diffForm) > TOL) {
        const pareceSaldoAntes =
          Math.abs(c.saldo_form - saldoAntes) <= TOL || Math.abs(diffForm - c.pago) <= TOL;
        if (!(saldoAntes <= TOL && c.pago > TOL)) {
          push({
            tipo: pareceSaldoAntes ? 'SALDO_FORM_ANTES_DE_PAGO' : 'SALDO_NO_CUADRA',
            codigo_cliente: c.codigo,
            nombre: c.nombre || st.nombre_completo,
            campo: 'saldo_despues_pago',
            valor_esperado: esperadoDespues,
            valor_formulario: c.saldo_form,
            diferencia: diffForm,
            fecha: c.fecha,
            pago: c.pago,
            detalle: pareceSaldoAntes
              ? `El saldo del form parece ser ANTES del cobro (C$ ${c.saldo_form}); tras pago debería ser C$ ${esperadoDespues}`
              : `Antes sistema C$ ${saldoAntes}; pago C$ ${c.pago} → debería quedar C$ ${esperadoDespues}`,
          });
        }
      }
    } else if (!(saldoAntes <= TOL && c.pago > TOL)) {
      push({
        tipo: 'SIN_SALDO_FORM',
        codigo_cliente: c.codigo,
        nombre: c.nombre || st.nombre_completo,
        fecha: c.fecha,
        pago: c.pago,
        valor_esperado: esperadoDespues,
        detalle: 'Formulario sin saldo; se aplica pago igual',
      });
    }

    if (saldoAntes <= TOL && c.pago > TOL) {
      push({
        tipo: 'COBRO_POST_LIQUIDACION',
        codigo_cliente: c.codigo,
        nombre: c.nombre || st.nombre_completo,
        campo: 'pago',
        valor_esperado: 0,
        valor_formulario: c.pago,
        diferencia: c.pago,
        fecha: c.fecha,
        pago: c.pago,
        detalle: `Cliente ya liquidado (saldo 0) y aparece cobro posterior. Saldo form: ${c.saldo_form}`,
      });
    } else if (c.pago > saldoAntes + TOL) {
      push({
        tipo: 'PAGO_MAYOR_QUE_SALDO',
        codigo_cliente: c.codigo,
        nombre: c.nombre || st.nombre_completo,
        campo: 'pago',
        valor_esperado: saldoAntes,
        valor_formulario: c.pago,
        diferencia: r2(c.pago - saldoAntes),
        fecha: c.fecha,
        pago: c.pago,
        detalle: 'Pago supera el saldo pendiente antes del cobro',
      });
    }

    st.saldo = esperadoDespues;
    st.pagos.push(c);
    st.sum_pagos = r2(st.sum_pagos + c.pago);
    st.fecha_ultimo = c.fecha;
    st.saldo_form_ultimo = c.saldo_form;
    if (st.saldo <= TOL) {
      st.saldo = 0;
      st.liquidado = true;
    }
  }

  function aplicarDesembolso(n) {
    const code = n.codigo_cliente;
    const prev = estado.get(code);
    const saldoPrev = prev && prev.saldo != null ? Number(prev.saldo) : null;

    if (prev && saldoPrev != null && saldoPrev > TOL && !prev._solo_validacion) {
      push({
        tipo: 'RENOVACION_CON_SALDO_VIEJO',
        codigo_cliente: code,
        nombre: n.nombre_completo,
        campo: 'saldo_pendiente',
        valor_esperado: 0,
        valor_formulario: saldoPrev,
        diferencia: saldoPrev,
        fecha: n._fecha,
        detalle: `Había saldo C$ ${saldoPrev} del crédito anterior al desembolsar el nuevo (C$ ${n.saldo_pendiente}). Se cierra el viejo y entra el nuevo.`,
      });
      renovados.push({
        codigo_cliente: code,
        nombre: prev.nombre_completo || n.nombre_completo,
        saldo_viejo_al_renovar: saldoPrev,
        fecha_nuevo: n._fecha,
        monto_nuevo: n.monto_desembolsado,
        saldo_nuevo_inicial: n.saldo_pendiente,
      });
    } else if (prev && (prev.liquidado || (saldoPrev != null && saldoPrev <= TOL))) {
      renovados.push({
        codigo_cliente: code,
        nombre: n.nombre_completo,
        saldo_viejo_al_renovar: 0,
        fecha_nuevo: n._fecha,
        monto_nuevo: n.monto_desembolsado,
        saldo_nuevo_inicial: n.saldo_pendiente,
      });
    }

    const total = totalContrato(n);
    let montoPagadoHist = num(n.monto_pagado_historico);
    if (montoPagadoHist == null && total != null) {
      montoPagadoHist = r2(Math.max(0, total - Number(n.saldo_pendiente || 0)));
    }

    estado.set(code, {
      ...n,
      codigo_cliente: code,
      _no: n._no,
      saldo_base: r2(n.saldo_pendiente),
      saldo: r2(n.saldo_pendiente),
      fecha_ultimo_base: n.fecha_ultimo_abono || n._fecha,
      fecha_ultimo: n.fecha_ultimo_abono || n._fecha,
      total_contrato: total,
      monto_pagado_historico: montoPagadoHist != null ? montoPagadoHist : '',
      pagos: [],
      sum_pagos: 0,
      liquidado: false,
      origen: 'nuevo_credito',
      _renovo_de: prev && !prev._solo_validacion ? prev.origen : null,
    });
  }

  for (const ev of eventos) {
    if (ev.tipo === 'desembolso') aplicarDesembolso(ev.data);
    else aplicarCobro(ev.data);
  }

  for (const c of cobrosHoy) {
    push({
      tipo: 'COBRO_FUERA_DE_CORTE',
      codigo_cliente: c.codigo,
      nombre: c.nombre,
      fecha: c.fecha,
      pago: c.pago,
      valor_formulario: c.saldo_form,
      detalle: `Cobro con fecha ${c.fecha} fuera del corte ${COBROS_HASTA}; no ajustó saldo.`,
    });
  }

  for (const st of estado.values()) {
    if (st.liquidado || (st.saldo != null && st.saldo <= TOL)) {
      if (st.origen === 'carga' || st.origen === 'cancelado_previo' || st.origen === 'nuevo_credito') {
        st.liquidado = true;
        st.saldo = 0;
      }
    }
    if (
      st.pagos &&
      st.pagos.length &&
      st.saldo_form_ultimo != null &&
      st.saldo != null &&
      Math.abs(st.saldo - st.saldo_form_ultimo) > TOL &&
      !(st.liquidado && st.saldo_form_ultimo > TOL)
    ) {
      push({
        tipo: 'SALDO_FINAL_VS_FORM',
        codigo_cliente: st.codigo_cliente,
        nombre: st.nombre_completo || '',
        campo: 'saldo_pendiente',
        valor_esperado: st.saldo,
        valor_formulario: st.saldo_form_ultimo,
        diferencia: r2(st.saldo_form_ultimo - st.saldo),
        fecha: st.fecha_ultimo,
        pago: st.sum_pagos,
        detalle: `Tras cobros: calculado C$ ${st.saldo} vs último saldo form C$ ${st.saldo_form_ultimo}`,
      });
    }
  }

  const activos = [];
  const excluidos = [];
  const cobrosAplicados = [];

  for (const st of estado.values()) {
    if (st._solo_validacion && st.origen !== 'cancelado_previo') continue;

    const total = st.total_contrato ?? totalContrato(st);
    let montoPagadoHist = '';
    let semanasPag = '';
    if (total != null && st.saldo != null) {
      const saldoCap = Math.min(Math.max(0, st.saldo), total);
      montoPagadoHist = r2(total - saldoCap);
      const plazo = Math.max(1, Math.floor(Number(st.plazo_semanas) || 0));
      if (plazo > 0 && total > 0) {
        // Estimación coherente con el avance (la verdad al importar sigue siendo saldo + pagado).
        semanasPag = Math.min(plazo, Math.max(0, Math.floor((montoPagadoHist / total) * plazo)));
      }
    }

    const filaBase = {};
    for (const col of COLUMNAS) {
      filaBase[col] = st[col] != null ? st[col] : '';
    }
    filaBase.codigo_cliente = st.codigo_cliente;
    filaBase.saldo_pendiente = st.saldo;
    filaBase.monto_pagado_historico = montoPagadoHist;
    filaBase.fecha_ultimo_abono = st.fecha_ultimo || st.fecha_ultimo_base || '';
    filaBase.semanas_pagadas = semanasPag === '' ? st.semanas_pagadas || '' : semanasPag;

    if (st.pagos.length) {
      cobrosAplicados.push({
        codigo_cliente: st.codigo_cliente,
        nombre: st.nombre_completo || (st.pagos[0] && st.pagos[0].nombre) || '',
        origen_credito: st.origen,
        num_pagos: st.pagos.length,
        monto_pagado: st.sum_pagos,
        saldo_base: st.saldo_base,
        saldo_nuevo: st.saldo,
        saldo_form_ultimo:
          st.pagos.length && st.pagos[st.pagos.length - 1].saldo_form != null
            ? st.pagos[st.pagos.length - 1].saldo_form
            : '',
        fecha_ultimo_abono: st.fecha_ultimo,
        liquidado: st.liquidado ? 'SI' : 'NO',
        detalle: st.pagos.map((p) => `${p.fecha}: C$${p.pago} (${p.usuario})`).join(' | '),
      });
    }

    if (st.origen === 'cancelado_previo' || st.liquidado || (st.saldo != null && st.saldo <= TOL)) {
      excluidos.push({
        codigo_cliente: st.codigo_cliente,
        nombre: st.nombre_completo,
        marca: 'CANCELADO',
        estado: 'PAGADO',
        saldo: 0,
        monto_pagado_periodo: st.sum_pagos,
        fecha_cancelacion: st.fecha_ultimo || '',
        motivo:
          st.origen === 'cancelado_previo' && !st.pagos.length
            ? 'cancelado_en_carga_previa'
            : st.origen === 'nuevo_credito'
              ? 'liquidado_credito_nuevo'
              : 'liquidado_con_cobros_17_a_26',
      });
      continue;
    }

    if (st.origen !== 'carga' && st.origen !== 'nuevo_credito') continue;
    if (!txt(filaBase.cobrador_email)) {
      push({
        tipo: 'FALTA_COBRADOR',
        codigo_cliente: st.codigo_cliente,
        nombre: st.nombre_completo || '',
        campo: 'cobrador_email',
        detalle: 'Completar cobrador1 o cobrador2 antes de importar',
      });
    }
    if (!txt(filaBase.dias_cobro) && !txt(filaBase.dias_mes)) {
      push({
        tipo: 'FALTA_DIAS_COBRO',
        codigo_cliente: st.codigo_cliente,
        nombre: st.nombre_completo || '',
        campo: 'dias_cobro',
        detalle: 'Sin días de cobro en el archivo de nuevos créditos',
      });
    }
    activos.push(filaBase);
  }

  const revisarExtra = activos
    .filter((a) => !txt(a.cobrador_email) || (!txt(a.dias_cobro) && !txt(a.dias_mes)))
    .map((a) => ({
      codigo_cliente: a.codigo_cliente,
      nombre: a.nombre_completo,
      cobrador_email: a.cobrador_email || '',
      dias_cobro: a.dias_cobro || a.dias_mes || '',
      motivo: !txt(a.cobrador_email)
        ? 'falta_cobrador_en_nuevos_creditos'
        : 'falta_dias_cobro',
    }));
  const revisarAll = [...revisarPrev];
  for (const r of revisarExtra) {
    if (!revisarAll.some((x) => txt(x.codigo_cliente) === r.codigo_cliente)) revisarAll.push(r);
  }

  for (const e of excluidosPrev) {
    const name = txt(e.nombre || e.nombre_completo).toUpperCase();
    const already = excluidos.some(
      (x) => txt(x.nombre).toUpperCase() === name || txt(x.codigo_cliente) === txt(e.codigo_cliente)
    );
    if (!already) {
      excluidos.push({
        codigo_cliente: e.codigo_cliente || '',
        nombre: e.nombre || e.nombre_completo || '',
        marca: e.marca || 'CANCELADO',
        estado: e.estado || 'CANCELADO',
        saldo: e.saldo ?? 0,
        monto_pagado_periodo: '',
        fecha_cancelacion: e.fecha_cancelacion || '',
        motivo: e.motivo || 'excluido_carga_previa',
      });
    }
  }

  const tipoCount = {};
  for (const i of inconsistencias) {
    if (i.tipo === 'RESUMEN') continue;
    tipoCount[i.tipo] = (tipoCount[i.tipo] || 0) + 1;
  }
  push({
    tipo: 'RESUMEN',
    detalle: `Cobros aplicados: ${cobros.length}. Cobros hoy omitidos: ${cobrosHoy.length}. Nuevos créditos: ${nuevosNorm.length}. Activos: ${activos.length}. Excluidos: ${excluidos.length}.`,
  });
  push({
    tipo: 'RESUMEN',
    detalle: `Inconsistencias: ${JSON.stringify(tipoCount)}`,
  });
  push({
    tipo: 'RESUMEN',
    detalle: `Por día: ${JSON.stringify(porDia)}`,
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(activos, { header: COLUMNAS }),
    'Cartera'
  );

  const instrucciones = [
    {
      campo: 'IMPORTANTE',
      nota: 'Solo importar la hoja Cartera. NO se cargan cobros del formulario uno a uno. Es una carga inicial (snapshot) como si empezaran hoy.',
    },
    {
      campo: 'como_funciona',
      nota: `Los cobros del Excel de pagos solo sirven para CALCULAR saldo_pendiente, monto_pagado_historico, semanas_pagadas y fecha_ultimo_abono al ${FECHA_INICIO_APP}. Al importar, el sistema crea 1 abono histórico consolidado por crédito (no 273 cobros).`,
    },
    { campo: 'origen_carga', nota: path.basename(CARGA_INICIAL) },
    { campo: 'origen_cobros_para_ajuste', nota: path.basename(COBROS) },
    { campo: 'origen_nuevos', nota: path.basename(NUEVOS) },
    {
      campo: 'corte',
      nota: `Saldos ajustados con cobros hasta ${COBROS_HASTA}. Operación arranca ${FECHA_INICIO_APP}.`,
    },
    { campo: 'filas_carga', nota: String(activos.length) },
    { campo: 'excluidos_liquidados', nota: String(excluidos.length) },
    { campo: 'nuevos_creditos', nota: String(nuevosNorm.length) },
    {
      campo: 'saldo_pendiente',
      nota: 'VERDAD: lo que debe HOY tras aplicar (en cálculo) los cobros del periodo.',
    },
    {
      campo: 'monto_pagado_historico',
      nota: 'Recalculado = total_contrato − saldo_pendiente. Al importar → 1 pago histórico.',
    },
    {
      campo: 'semanas_pagadas',
      nota: 'Estimada por avance (pagado/total × plazo). La verdad sigue siendo saldo + pagado.',
    },
    {
      campo: 'fecha_ultimo_abono',
      nota: 'Último cobro del periodo usado en el ajuste, o desembolso si no hubo.',
    },
    {
      campo: 'uso',
      nota: 'Admin → Carga masiva → importar SOLO hoja Cartera (empezar de 0 / reemplazar cartera).',
    },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(instrucciones), 'Instrucciones');

  if (cargaWb.Sheets.Cobradores) {
    XLSX.utils.book_append_sheet(wb, cargaWb.Sheets.Cobradores, 'Cobradores');
  }
  if (excluidos.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(excluidos), 'Excluidos');
  }
  if (revisarAll.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(revisarAll), 'Revisar_cobrador');
  }
  if (cedAdjPrev.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cedAdjPrev), 'Cedulas_ajustadas');
  }
  if (cobrosAplicados.length) {
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(cobrosAplicados),
      'Ref_ajustes_saldo'
    );
  }
  if (nuevosNorm.length) {
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        nuevosNorm.map((n) => ({
          codigo_cliente: n.codigo_cliente,
          nombre: n.nombre_completo,
          fecha_desembolso: n._fecha,
          monto: n.monto_desembolsado,
          saldo_inicial: n.saldo_pendiente,
          cobrador_email: n.cobrador_email,
          dias_cobro: n.dias_cobro || n.dias_mes,
          tipo_frecuencia: n.tipo_frecuencia,
        }))
      ),
      'Nuevos_creditos'
    );
  }
  if (renovados.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(renovados), 'Renovaciones');
  }
  if (cobrosHoy.length) {
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        cobrosHoy.map((c) => ({
          fecha: c.fecha,
          codigo_cliente: c.codigo,
          nombre: c.nombre,
          pago: c.pago,
          saldo_form: c.saldo_form,
          usuario: c.usuario,
        }))
      ),
      'Cobros_fuera_corte'
    );
  }

  const cobCount = {};
  let sumaSaldos = 0;
  let nuevosEnCartera = 0;
  for (const a of activos) {
    cobCount[a.cobrador_email] = (cobCount[a.cobrador_email] || 0) + 1;
    sumaSaldos = r2(sumaSaldos + Number(a.saldo_pendiente || 0));
    const st = estado.get(a.codigo_cliente);
    if (st?.origen === 'nuevo_credito') nuevosEnCartera += 1;
  }

  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { tipo: 'activos', valor: activos.length, cantidad: activos.length },
      { tipo: 'suma_saldos', valor: sumaSaldos, cantidad: activos.length },
      { tipo: 'cobros_form', valor: cobros.length, cantidad: cobros.length },
      {
        tipo: 'monto_cobros_form',
        valor: r2(cobros.reduce((s, c) => s + c.pago, 0)),
        cantidad: cobros.length,
      },
      { tipo: 'cobros_hoy_omitidos', valor: cobrosHoy.length, cantidad: cobrosHoy.length },
      { tipo: 'nuevos_creditos_archivo', valor: nuevosNorm.length, cantidad: nuevosNorm.length },
      { tipo: 'nuevos_en_cartera', valor: nuevosEnCartera, cantidad: nuevosEnCartera },
      { tipo: 'renovaciones', valor: renovados.length, cantidad: renovados.length },
      {
        tipo: 'liquidados',
        valor: excluidos.filter((e) => /liquidado/i.test(e.motivo || '')).length,
        cantidad: 0,
      },
      ...Object.entries(cobCount).map(([k, v]) => ({ tipo: 'cobrador', valor: k, cantidad: v })),
      ...Object.entries(tipoCount).map(([k, v]) => ({ tipo: 'inconsistencia', valor: k, cantidad: v })),
      ...Object.entries(porDia).map(([k, v]) => ({
        tipo: 'cobros_dia',
        valor: k,
        cantidad: v.n,
        monto: v.monto,
      })),
    ]),
    'Resumen'
  );

  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(inconsistencias, {
      header: [
        'n',
        'tipo',
        'codigo_cliente',
        'nombre',
        'campo',
        'valor_esperado',
        'valor_formulario',
        'diferencia',
        'fecha',
        'pago',
        'detalle',
      ],
    }),
    'Inconsistencias'
  );

  XLSX.writeFile(wb, OUT_XLSX);
  fs.writeFileSync(OUT_CSV, XLSX.utils.sheet_to_csv(wb.Sheets.Cartera), 'utf8');
  try {
    XLSX.writeFile(wb, OUT_DL);
  } catch (e) {
    console.warn('No se pudo copiar a Descargas:', e.message);
  }

  // Excel aparte de inconsistencias (como el de 24/7)
  const wbI = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wbI, XLSX.utils.json_to_sheet(inconsistencias), 'Inconsistencias');
  XLSX.utils.book_append_sheet(
    wbI,
    XLSX.utils.json_to_sheet(
      Object.entries(tipoCount).map(([tipo, cantidad]) => ({ tipo, cantidad }))
    ),
    'Resumen_tipos'
  );
  XLSX.writeFile(wbI, OUT_INCONS);

  const resumen = {
    activos: activos.length,
    excluidos: excluidos.length,
    liquidados_periodo: excluidos.filter((e) => /liquidado/i.test(e.motivo || '')).length,
    cobros: cobros.length,
    monto_cobros: r2(cobros.reduce((s, c) => s + c.pago, 0)),
    cobros_hoy_omitidos: cobrosHoy.length,
    nuevos_creditos: nuevosNorm.length,
    nuevos_en_cartera: nuevosEnCartera,
    renovaciones: renovados.length,
    suma_saldos: sumaSaldos,
    por_dia: porDia,
    tipo_count: tipoCount,
    out: OUT_XLSX,
    out_incons: OUT_INCONS,
  };
  fs.writeFileSync(
    path.join(__dirname, '_carga-corte-2707-resumen.json'),
    JSON.stringify(resumen, null, 2)
  );

  console.log(JSON.stringify(resumen, null, 2));
  console.log('OK →', OUT_XLSX);
  console.log('CSV →', OUT_CSV);
  console.log('Incons →', OUT_INCONS);
}

main();

/**
 * Genera carga masiva corte 2026-07-24 a partir de la carga inicial (16/7)
 * y "todos los cobros.xlsx" (cobros del 17 al 23 inclusive).
 *
 * - Reconstruye saldo base (revierte abonos 17-18 ya metidos en la cartera fuente).
 * - Aplica todos los cobros del formulario hasta 23/7.
 * - Valida cadena de saldos (antes − pago ≈ saldo form).
 * - Emite Excel de carga + hoja Inconsistencias + CSV.
 *
 * Uso: node src/scripts/generar-carga-corte-2407.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const {
  PLANTILLA_COLUMNAS,
} = require('../utils/cargaMasivaPrestamos');
const { parseTasaMensualInput, calcularCuotaYDistribucion } = require('../utils/finanzasNube');

const ROOT = path.join(__dirname, '../../..');
const CARGA_INICIAL = path.join(ROOT, 'CrediCrece_carga_masiva_desde_cartera_16072026.xlsx');
const FUENTE = path.join(ROOT, 'Cartera_cedicrece_16072026_DIAS_Y_REVISION_TASA.xlsx');
const COBROS = path.join(ROOT, 'todos los cobros.xlsx');
const OUT_XLSX = path.join(ROOT, 'CrediCrece_carga_masiva_corte_24072026.xlsx');
const OUT_CSV = path.join(ROOT, 'CrediCrece_carga_masiva_corte_24072026.csv');
const OUT_DL = path.join(
  process.env.USERPROFILE || '',
  'Downloads',
  'CrediCrece_carga_masiva_corte_24072026.xlsx'
);

const CORTE_CARGA = '2026-07-16'; // carga inicial
const FECHA_INICIO_APP = '2026-07-24'; // nueva carga parte de aquí
const COBROS_HASTA = '2026-07-23'; // incluir cobros hasta esta fecha
const TOL = 2; // C$ tolerancia saldo

const COLUMNAS = PLANTILLA_COLUMNAS;

function serialToISO(n) {
  if (typeof n !== 'number') return null;
  const d = XLSX.SSF.parse_date_code(n);
  if (!d) return null;
  return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
}

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/,/g, '').trim());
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

  const cobrosWb = XLSX.readFile(COBROS);
  const cobrosRaw = XLSX.utils.sheet_to_json(cobrosWb.Sheets['Respuestas de formulario 1'], {
    defval: '',
    raw: true,
  });

  // --- Index fuente por No ---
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
  const cancelByNo = new Map();
  for (const r of canceladosFuente) {
    const no = Number(r.No);
    if (Number.isFinite(no)) cancelByNo.set(no, r);
  }

  // --- Estado base por cliente ---
  /** @type {Map<string, any>} */
  const estado = new Map();

  function seedFromCarga(row) {
    const code = txt(row.codigo_cliente).toUpperCase();
    const no = parseInt(code.replace(/^CC-/, ''), 10);
    const f = fuenteByNo.get(no);
    const p1718 = pagos1718ByNo.get(no);
    // Si la fuente ya aplicó 17-18, el saldo verdadero pre-cobros es saldo_antes
    let saldoBase = num(row.saldo_pendiente) ?? 0;
    let fechaUltBase = txt(row.fecha_ultimo_abono) || '';
    if (p1718 && num(p1718.saldo_antes) != null) {
      saldoBase = num(p1718.saldo_antes);
      // fecha_ultimo previa: usar origen de fuente si no es de pagos 17-18
      const origen = txt(f?.fecha_ultimo_abono_origen || '');
      if (origen === 'pagos_17_18_julio') {
        fechaUltBase = txt(f?.fecha_ultimo_abono_origen) ? '' : fechaUltBase;
        // Preferir fecha previa al 17 si está en Observaciones; si no, dejar vacío → se setea con cobros
        const prev = txt(f?.fecha_desembolso || '');
        fechaUltBase = prev && prev <= CORTE_CARGA ? prev : '';
      } else if (fechaUltBase > CORTE_CARGA) {
        // fecha_ultimo de carga ya es post-16 → no usar como base
        fechaUltBase = txt(f?.fecha_desembolso || '') || '';
      }
    } else if (fechaUltBase > CORTE_CARGA) {
      // sin pago 17-18 documentado pero fecha posterior: posible ruido, conservar saldo actual
      // (saldo no fue tocado)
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

  // Sembrar cancelados 17-18 (no están en Cartera de carga) para poder validar sus cobros
  for (const r of canceladosFuente) {
    const code = codigoDe(r.No);
    if (!code || estado.has(code)) continue;
    const saldoAntes = num(r.saldo_pendiente) === 0 ? num(r.monto_pagado_17_18) : num(r.saldo_pendiente);
    // Mejor: Cancelados_17_18 tiene saldo_antes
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
  // Fix saldo_antes from Cancelados_17_18 sheet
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

  // --- Parse cobros ---
  const cobros = [];
  for (const r of cobrosRaw) {
    const fecha = serialToISO(r.Timestamp);
    if (!fecha || fecha <= CORTE_CARGA || fecha > COBROS_HASTA) continue;
    const code = codigoDe(r['ID del Cliente']);
    const pago = num(r['Pago: '] ?? r['Pago:']) || 0;
    const saldoForm = num(r['Saldo: '] ?? r['Saldo:']);
    cobros.push({
      fecha,
      codigo: code,
      id_raw: r['ID del Cliente'],
      nombre: txt(r['Nombre del Cliente']),
      pago: r2(pago),
      saldo_form: saldoForm == null ? null : r2(saldoForm),
      usuario: txt(r.Usuario),
      obs: txt(r.Observaciones),
    });
  }
  cobros.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.codigo.localeCompare(b.codigo));

  // --- Inconsistencias ---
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
    detalle: `Carga inicial: ${path.basename(CARGA_INICIAL)} (corte ${CORTE_CARGA}). Cobros: ${path.basename(COBROS)} hasta ${COBROS_HASTA}. Nueva carga desde ${FECHA_INICIO_APP}.`,
  });

  // --- Aplicar cobros ---
  const cobrosSinCliente = [];
  const porDia = {};
  for (const c of cobros) {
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
      cobrosSinCliente.push(c);
      continue;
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
        detalle: 'Aparece en formulario pero no está en la carga inicial ni en cancelados 17-18',
      });
      // Crear ghost solo para tracking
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
      continue;
    }

    const esperadoDespues = r2(Math.max(0, saldoAntes - c.pago));
    const diffForm =
      c.saldo_form != null ? r2(c.saldo_form - esperadoDespues) : null;
    if (c.saldo_form != null) {
      if (Math.abs(diffForm) > TOL) {
        const pareceSaldoAntes =
          Math.abs(c.saldo_form - saldoAntes) <= TOL ||
          Math.abs(diffForm - c.pago) <= TOL;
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

    // Aplicar en cadena calculada (verdad de la nueva carga).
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

  // Clientes liquidados + contraste saldo final vs último saldo del form
  for (const st of estado.values()) {
    if (st.liquidado || (st.saldo != null && st.saldo <= TOL)) {
      if (st.origen === 'carga' || st.origen === 'cancelado_previo') {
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
        detalle: `Tras todos los cobros: calculado C$ ${st.saldo} vs último saldo form C$ ${st.saldo_form_ultimo}`,
      });
    }
    if (st.liquidado && st.saldo_form_ultimo != null && st.saldo_form_ultimo > TOL) {
      push({
        tipo: 'LIQUIDADO_PERO_FORM_CON_SALDO',
        codigo_cliente: st.codigo_cliente,
        nombre: st.nombre_completo || '',
        campo: 'saldo_pendiente',
        valor_esperado: 0,
        valor_formulario: st.saldo_form_ultimo,
        diferencia: st.saldo_form_ultimo,
        fecha: st.fecha_ultimo,
        pago: st.sum_pagos,
        detalle:
          'Quedó liquidado según pagos/carga previa, pero el formulario sigue reportando saldo (¿crédito nuevo?). NO entra en Cartera.',
      });
    }
  }

  // --- Armar filas de carga (solo activos con saldo > 0, origen carga) ---
  const activos = [];
  const excluidos = [];
  const cobrosAplicados = [];

  for (const st of estado.values()) {
    if (st._solo_validacion && st.origen !== 'cancelado_previo') {
      continue;
    }

    const total = st.total_contrato ?? totalContrato(st);
    let montoPagadoHist = '';
    if (total != null && st.saldo != null) {
      const saldoCap = Math.min(Math.max(0, st.saldo), total);
      montoPagadoHist = r2(total - saldoCap);
    }

    const filaBase = {};
    for (const col of COLUMNAS) {
      filaBase[col] = st[col] != null ? st[col] : '';
    }
    filaBase.codigo_cliente = st.codigo_cliente;
    filaBase.saldo_pendiente = st.saldo;
    filaBase.monto_pagado_historico = montoPagadoHist;
    filaBase.fecha_ultimo_abono = st.fecha_ultimo || st.fecha_ultimo_base || '';

    if (st.pagos.length) {
      cobrosAplicados.push({
        codigo_cliente: st.codigo_cliente,
        nombre: st.nombre_completo || (st.pagos[0] && st.pagos[0].nombre) || '',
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
        motivo: st.origen === 'cancelado_previo' && !st.pagos.length
          ? 'cancelado_en_carga_previa'
          : 'liquidado_con_cobros_17_a_23',
      });
      continue;
    }

    if (st.origen !== 'carga') continue;
    activos.push(filaBase);
  }

  // Preservar excluidos previos que no reaparecieron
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

  // Clientes de carga sin movimiento: ok, ya están en activos con saldo base
  // (seedFromCarga ya los dejó)

  // Resumen inconsistencias
  const tipoCount = {};
  for (const i of inconsistencias) {
    if (i.tipo === 'RESUMEN') continue;
    tipoCount[i.tipo] = (tipoCount[i.tipo] || 0) + 1;
  }
  push({
    tipo: 'RESUMEN',
    detalle: `Cobros aplicados: ${cobros.length}. Clientes con cobro: ${cobrosAplicados.length}. Activos nueva carga: ${activos.length}. Liquidados/excluidos: ${excluidos.length}.`,
  });
  push({
    tipo: 'RESUMEN',
    detalle: `Inconsistencias: ${JSON.stringify(tipoCount)}`,
  });
  push({
    tipo: 'RESUMEN',
    detalle: `Por día: ${JSON.stringify(porDia)}`,
  });

  // Ajuste histórico CC-38 si sigue activo
  const cc38 = activos.find((a) => a.codigo_cliente === 'CC-38');
  if (cc38) {
    const total38 = totalContrato(cc38);
    if (total38 != null && Number(cc38.saldo_pendiente) > total38 + TOL) {
      push({
        tipo: 'SALDO_AJUSTADO',
        codigo_cliente: 'CC-38',
        nombre: cc38.nombre_completo,
        campo: 'saldo_pendiente',
        valor_esperado: total38,
        valor_formulario: cc38.saldo_pendiente,
        diferencia: r2(cc38.saldo_pendiente - total38),
        detalle: `Saldo > total contrato (${total38}). Se ajusta a total.`,
      });
      cc38.saldo_pendiente = total38;
      cc38.monto_pagado_historico = 0;
    }
  }

  // --- Excel ---
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(activos, { header: COLUMNAS }),
    'Cartera'
  );

  const instrucciones = [
    {
      campo: 'origen_carga',
      nota: path.basename(CARGA_INICIAL),
    },
    { campo: 'origen_cobros', nota: path.basename(COBROS) },
    {
      campo: 'corte',
      nota: `Cobros incluidos hasta ${COBROS_HASTA}. App arranca ${FECHA_INICIO_APP}.`,
    },
    { campo: 'filas_carga', nota: String(activos.length) },
    { campo: 'excluidos_liquidados', nota: String(excluidos.length) },
    { campo: 'cobros_aplicados', nota: String(cobros.length) },
    {
      campo: 'saldo_pendiente',
      nota: 'VERDAD: saldo tras aplicar cobros del formulario (17–23 jul).',
    },
    {
      campo: 'monto_pagado_historico',
      nota: 'Recalculado = total_contrato − saldo_pendiente.',
    },
    {
      campo: 'fecha_ultimo_abono',
      nota: 'Último cobro del formulario en el periodo, o fecha previa si no hubo cobro.',
    },
    {
      campo: 'inconsistencias',
      nota: 'Hoja Inconsistencias: NO importar. Revisa SALDO_NO_CUADRA y CLIENTE_NO_EN_CARGA.',
    },
    {
      campo: 'uso',
      nota: 'Importar solo hoja Cartera en Admin → Carga masiva.',
    },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(instrucciones), 'Instrucciones');

  // Cobradores (copiar si existe)
  if (cargaWb.Sheets.Cobradores) {
    XLSX.utils.book_append_sheet(
      wb,
      cargaWb.Sheets.Cobradores,
      'Cobradores'
    );
  } else {
    try {
      const mysql = require('mysql2/promise');
      // async not available here — skip, sync copy preferred
    } catch {
      /* ignore */
    }
  }

  if (excluidos.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(excluidos), 'Excluidos');
  }
  if (revisarPrev.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(revisarPrev), 'Revisar_cobrador');
  }
  if (cedAdjPrev.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cedAdjPrev), 'Cedulas_ajustadas');
  }
  if (cobrosAplicados.length) {
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(cobrosAplicados),
      'Cobros_aplicados_17_23'
    );
  }

  const cobCount = {};
  let sumaSaldos = 0;
  for (const a of activos) {
    cobCount[a.cobrador_email] = (cobCount[a.cobrador_email] || 0) + 1;
    sumaSaldos = r2(sumaSaldos + Number(a.saldo_pendiente || 0));
  }
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { tipo: 'activos', valor: activos.length, cantidad: activos.length },
      { tipo: 'suma_saldos', valor: sumaSaldos, cantidad: activos.length },
      { tipo: 'cobros_form', valor: cobros.length, cantidad: cobros.length },
      { tipo: 'monto_cobros_form', valor: r2(cobros.reduce((s, c) => s + c.pago, 0)), cantidad: cobros.length },
      { tipo: 'clientes_con_cobro', valor: cobrosAplicados.length, cantidad: cobrosAplicados.length },
      { tipo: 'liquidados', valor: excluidos.filter((e) => /liquidado/i.test(e.motivo || '')).length, cantidad: 0 },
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

  // JSON resumen para canvas
  const saldoNoCuadra = inconsistencias.filter((i) => i.tipo === 'SALDO_NO_CUADRA');
  const noEnCarga = inconsistencias.filter((i) => i.tipo === 'CLIENTE_NO_EN_CARGA');
  const pagoMayor = inconsistencias.filter((i) => i.tipo === 'PAGO_MAYOR_QUE_SALDO');

  const resumen = {
    activos: activos.length,
    excluidos: excluidos.length,
    liquidados_periodo: excluidos.filter((e) => /liquidado/i.test(e.motivo || '')).length,
    cobros: cobros.length,
    monto_cobros: r2(cobros.reduce((s, c) => s + c.pago, 0)),
    suma_saldos: sumaSaldos,
    por_dia: porDia,
    tipo_count: tipoCount,
    saldo_no_cuadra: saldoNoCuadra.length,
    saldo_no_cuadra_top: saldoNoCuadra
      .slice()
      .sort((a, b) => Math.abs(Number(b.diferencia) || 0) - Math.abs(Number(a.diferencia) || 0))
      .slice(0, 15),
    cliente_no_en_carga: noEnCarga,
    pago_mayor: pagoMayor.slice(0, 10),
    liquidados_detalle: excluidos.filter((e) => /liquidado/i.test(e.motivo || '')).slice(0, 20),
    out: OUT_XLSX,
  };
  fs.writeFileSync(
    path.join(__dirname, '_carga-corte-2407-resumen.json'),
    JSON.stringify(resumen, null, 2)
  );

  console.log(JSON.stringify(resumen, null, 2));
  console.log('OK →', OUT_XLSX);
  console.log('CSV →', OUT_CSV);
}

main();

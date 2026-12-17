/**
 * Exporta un libro Excel (.xlsx) con todo el negocio al cierre del día de ayer
 * (zona América/Managua), en hojas separadas.
 *
 * Uso: node src/scripts/exportar-libro-corte-ayer.js
 * Opcional: CORTE=2026-11-23 node src/scripts/exportar-libro-corte-ayer.js
 */
const path = require('path');
const fs = require('fs');
const envFile = process.env.DOTENV_FILE
  ? path.resolve(process.cwd(), process.env.DOTENV_FILE)
  : path.resolve(__dirname, '../../.env');
require('dotenv').config({ path: envFile, override: true });
console.log('Usando env:', envFile);

const XLSX = require('xlsx');
const { query, getConnection } = require('../config/db');
const { hoyISO, rangoPeriodoNicaragua, rangoDiaNicaragua } = require('../utils/zonaHoraria');

function ayerISO(hoy = hoyISO()) {
  const [y, m, d] = hoy.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}

function sheet(wb, name, rows) {
  const safe = String(name).slice(0, 31);
  const data = Array.isArray(rows) && rows.length ? rows : [{ info: 'Sin registros al corte' }];
  const ws = XLSX.utils.json_to_sheet(data);
  // anchos básicos
  const keys = Object.keys(data[0] || {});
  ws['!cols'] = keys.map((k) => ({ wch: Math.min(40, Math.max(12, String(k).length + 2)) }));
  XLSX.utils.book_append_sheet(wb, ws, safe);
  return data.length;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

function isoDate(v) {
  if (v == null) return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  const s = String(v);
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s;
}

function isoDateTime(v) {
  if (v == null) return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return v.toISOString().replace('T', ' ').slice(0, 19);
  }
  return String(v).replace('T', ' ').slice(0, 19);
}

async function main() {
  const hoy = hoyISO();
  const corte = process.env.CORTE ? String(process.env.CORTE).slice(0, 10) : ayerISO(hoy);
  const { inicio: desdeSiempre, fin: finCorteExcl } = rangoPeriodoNicaragua('2000-01-01', corte);
  const { inicio: iniCorte, fin: finCorte } = rangoDiaNicaragua(corte);

  console.log('Hoy Nicaragua:', hoy);
  console.log('Corte (cierre de):', corte);
  console.log('Rango pagos/gestiones inclusive hasta corte:', desdeSiempre, '→', finCorteExcl, '(fin exclusivo)');

  const wb = XLSX.utils.book_new();
  const conteos = {};

  // --- 00 Resumen ---
  const kpiCarteraRows = await query(
    `SELECT
       COUNT(*) AS prestamos_activos,
       COALESCE(SUM(saldo_pendiente),0) AS saldo_cartera_actual
     FROM Prestamos
     WHERE deleted_at IS NULL AND estado = 'Activo'
       AND DATE(fecha_desembolso) <= ?`,
    [corte]
  );
  const kpiCartera = kpiCarteraRows[0] || {};

  const pagosHasta = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado),0) AS total
     FROM Pagos
     WHERE deleted_at IS NULL
       AND fecha_pago >= ? AND fecha_pago < ?`,
    [desdeSiempre, finCorteExcl]
  );
  const pagosDiaCorte = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado),0) AS total
     FROM Pagos
     WHERE deleted_at IS NULL
       AND fecha_pago >= ? AND fecha_pago < ?`,
    [iniCorte, finCorte]
  );
  const cierresHasta = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto_efectivo),0) AS total
     FROM Cierre_Caja
     WHERE deleted_at IS NULL AND DATE(fecha_cierre) <= ?`,
    [corte]
  );
  const cierresDia = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto_efectivo),0) AS total
     FROM Cierre_Caja
     WHERE deleted_at IS NULL AND DATE(fecha_cierre) = ?`,
    [corte]
  );
  const clientesN = await query(
    `SELECT COUNT(*) AS n FROM Clientes WHERE deleted_at IS NULL AND DATE(COALESCE(created_at, updated_at)) <= ?`,
    [corte]
  );

  const resumen = [
    { concepto: 'Fecha de corte (cierre del día)', valor: corte },
    { concepto: 'Zona horaria', valor: 'America/Managua' },
    { concepto: 'Generado el (hoy Nicaragua)', valor: hoy },
    { concepto: 'Clientes (no eliminados, creados hasta corte)', valor: Number(clientesN[0]?.n || 0) },
    {
      concepto: 'Préstamos Activos con desembolso <= corte (saldo actual en BD)',
      valor: Number(kpiCartera.prestamos_activos || 0),
    },
    {
      concepto: 'Saldo cartera activa actual en BD (referencia)',
      valor: num(kpiCartera.saldo_cartera_actual),
    },
    { concepto: 'Pagos acumulados hasta cierre del corte (cantidad)', valor: Number(pagosHasta[0]?.n || 0) },
    { concepto: 'Pagos acumulados hasta cierre del corte (monto C$)', valor: num(pagosHasta[0]?.total) },
    { concepto: 'Pagos del día de corte (cantidad)', valor: Number(pagosDiaCorte[0]?.n || 0) },
    { concepto: 'Pagos del día de corte (monto C$)', valor: num(pagosDiaCorte[0]?.total) },
    { concepto: 'Cierres de caja hasta el corte (cantidad)', valor: Number(cierresHasta[0]?.n || 0) },
    { concepto: 'Cierres de caja hasta el corte (monto C$)', valor: num(cierresHasta[0]?.total) },
    { concepto: 'Cierres de caja del día de corte (cantidad)', valor: Number(cierresDia[0]?.n || 0) },
    { concepto: 'Cierres de caja del día de corte (monto C$)', valor: num(cierresDia[0]?.total) },
    {
      concepto: 'Nota',
      valor:
        'Hojas de movimientos (pagos, no-pagos, renovaciones, prórrogas, pérdidas, cierres) filtradas hasta el cierre del día de corte. Maestros (clientes, rutas, garantías) al estado actual no eliminado. Cartera incluye saldo_al_corte recalculado con pagos hasta el corte.',
    },
  ];
  conteos['00_Resumen'] = sheet(wb, '00_Resumen', resumen);

  // --- 01 Clientes ---
  const clientes = await query(
    `SELECT c.id AS cliente_id, c.cedula,
            c.primer_nombre, c.segundo_nombre, c.primer_apellido, c.segundo_apellido,
            c.nombre_completo, c.telefono, c.direccion, c.actividad_economica,
            c.cobrador_id, u.nombre_completo AS cobrador_nombre, u.email AS cobrador_email,
            c.latitud, c.longitud, c.latitud_cobro, c.longitud_cobro,
            DATE_FORMAT(c.created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
            DATE_FORMAT(c.updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.deleted_at IS NULL
     ORDER BY c.nombre_completo`
  );
  conteos['01_Clientes'] = sheet(
    wb,
    '01_Clientes',
    clientes.map((r) => ({
      ...r,
      created_at: isoDateTime(r.created_at),
      updated_at: isoDateTime(r.updated_at),
    }))
  );

  // --- 02 Cobradores / usuarios operativos ---
  const usuarios = await query(
    `SELECT u.id AS usuario_id, u.nombre_completo, u.email, u.activo,
            r.nombre AS rol,
            DATE_FORMAT(u.updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
     FROM Usuarios u
     LEFT JOIN Roles r ON r.id = u.rol_id
     WHERE u.deleted_at IS NULL
     ORDER BY r.nombre, u.nombre_completo`
  );
  conteos['02_Usuarios'] = sheet(wb, '02_Usuarios', usuarios);

  // --- 03 Rutas ---
  const rutas = await query(
    `SELECT r.id AS ruta_id, r.nombre, r.descripcion, r.activa,
            r.cobrador_id, u.nombre_completo AS cobrador_nombre, u.email AS cobrador_email
     FROM Rutas r
     LEFT JOIN Usuarios u ON u.id = r.cobrador_id
     WHERE r.deleted_at IS NULL
     ORDER BY u.nombre_completo, r.nombre`
  );
  conteos['03_Rutas'] = sheet(wb, '03_Rutas', rutas);

  const rutaClientes = await query(
    `SELECT rc.ruta_id, r.nombre AS ruta_nombre, rc.cliente_id, c.cedula, c.nombre_completo,
            rc.orden_visita, rc.dias_cobro,
            u.nombre_completo AS cobrador_ruta, c.cobrador_id AS cobrador_cliente_id
     FROM Ruta_Clientes rc
     JOIN Rutas r ON r.id = rc.ruta_id AND r.deleted_at IS NULL
     JOIN Clientes c ON c.id = rc.cliente_id AND c.deleted_at IS NULL
     LEFT JOIN Usuarios u ON u.id = r.cobrador_id
     ORDER BY r.nombre, rc.orden_visita, c.nombre_completo`
  );
  conteos['04_Ruta_Clientes'] = sheet(wb, '04_Ruta_Clientes', rutaClientes);

  // Pagos agregados por préstamo hasta corte (para saldo_al_corte)
  const pagosAgg = await query(
    `SELECT prestamo_id,
            COALESCE(SUM(monto_pagado),0) AS pagado_hasta_corte,
            COUNT(*) AS num_pagos_hasta_corte,
            MAX(fecha_pago) AS fecha_ultimo_pago_corte
     FROM Pagos
     WHERE deleted_at IS NULL
       AND fecha_pago >= ? AND fecha_pago < ?
     GROUP BY prestamo_id`,
    [desdeSiempre, finCorteExcl]
  );
  const mapPagos = Object.fromEntries(pagosAgg.map((p) => [p.prestamo_id, p]));

  // --- 05 Prestamos todos + saldo al corte ---
  const prestamos = await query(
    `SELECT p.id AS prestamo_id, p.cliente_id, c.cedula, c.nombre_completo,
            c.cobrador_id, u.nombre_completo AS cobrador_nombre, u.email AS cobrador_email,
            p.fiador_id, p.monto_desembolsado, p.plazo_semanas, p.tasa_interes_aplicada,
            p.monto_total_pagar, p.saldo_pendiente AS saldo_actual_bd,
            p.cuota_semanal_base, p.frecuencia_semana, p.dias_de_cobro, p.periodicidad,
            p.estado, DATE_FORMAT(p.fecha_desembolso, '%Y-%m-%d') AS fecha_desembolso,
            p.renovacion_previa_id, p.numero_recibo_fisico,
            p.cobrador_registro_id, p.cobrador_entrega_id,
            DATE_FORMAT(p.updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE p.deleted_at IS NULL
       AND DATE(p.fecha_desembolso) <= ?
     ORDER BY c.nombre_completo, p.fecha_desembolso`,
    [corte]
  );

  const prestamosRows = prestamos.map((p) => {
    const agg = mapPagos[p.prestamo_id] || {};
    const pagado = num(agg.pagado_hasta_corte);
    const total = num(p.monto_total_pagar);
    const saldoCorte = Math.max(0, Number((total - pagado).toFixed(2)));
    const tasaMensual =
      Number(p.plazo_semanas) > 0
        ? Number(((Number(p.tasa_interes_aplicada) / (Number(p.plazo_semanas) / 4)) * 100).toFixed(4))
        : null;
    return {
      prestamo_id: p.prestamo_id,
      cliente_id: p.cliente_id,
      cedula: p.cedula,
      nombre_completo: p.nombre_completo,
      cobrador_nombre: p.cobrador_nombre,
      cobrador_email: p.cobrador_email,
      fiador_id: p.fiador_id,
      monto_desembolsado: num(p.monto_desembolsado),
      plazo_semanas: p.plazo_semanas,
      tasa_interes_aplicada: p.tasa_interes_aplicada,
      tasa_mensual_pct: tasaMensual,
      monto_total_pagar: total,
      pagado_hasta_corte: pagado,
      num_pagos_hasta_corte: Number(agg.num_pagos_hasta_corte || 0),
      fecha_ultimo_pago_corte: isoDateTime(agg.fecha_ultimo_pago_corte),
      saldo_al_corte: saldoCorte,
      saldo_actual_bd: num(p.saldo_actual_bd),
      cuota_semanal_base: num(p.cuota_semanal_base),
      frecuencia_semana: p.frecuencia_semana,
      dias_de_cobro: p.dias_de_cobro,
      periodicidad: p.periodicidad,
      estado: p.estado,
      fecha_desembolso: isoDate(p.fecha_desembolso),
      renovacion_previa_id: p.renovacion_previa_id,
      numero_recibo_fisico: p.numero_recibo_fisico,
      updated_at: isoDateTime(p.updated_at),
    };
  });
  conteos['05_Prestamos'] = sheet(wb, '05_Prestamos', prestamosRows);

  const carteraActiva = prestamosRows.filter(
    (p) => p.estado === 'Activo' && p.saldo_al_corte > 0.01
  );
  conteos['06_Cartera_activa_corte'] = sheet(wb, '06_Cartera_activa_corte', carteraActiva);

  // --- 07 Pagos hasta corte ---
  const pagos = await query(
    `SELECT pg.id AS pago_id, pg.prestamo_id, p.cliente_id, c.cedula, c.nombre_completo,
            pg.cobrador_id, u.nombre_completo AS cobrador_nombre,
            pg.monto_pagado,
            DATE_FORMAT(pg.fecha_pago, '%Y-%m-%d %H:%i:%s') AS fecha_pago,
            DATE(pg.fecha_pago) AS fecha_pago_dia,
            pg.latitud, pg.longitud,
            pg.registrado_por_admin, pg.operador_id
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago, c.nombre_completo`,
    [desdeSiempre, finCorteExcl]
  );
  conteos['07_Pagos'] = sheet(
    wb,
    '07_Pagos',
    pagos.map((r) => ({
      ...r,
      monto_pagado: num(r.monto_pagado),
      fecha_pago: isoDateTime(r.fecha_pago),
      fecha_pago_dia: isoDate(r.fecha_pago_dia),
    }))
  );

  // --- 08 No pagos ---
  const gestiones = await query(
    `SELECT g.id AS gestion_id, g.prestamo_id, p.cliente_id, c.cedula, c.nombre_completo,
            g.cobrador_id, u.nombre_completo AS cobrador_nombre,
            g.motivo,
            DATE_FORMAT(g.fecha_gestion, '%Y-%m-%d %H:%i:%s') AS fecha_gestion,
            DATE(g.fecha_gestion) AS fecha_gestion_dia,
            g.latitud, g.longitud, g.registrado_por_admin, g.operador_id
     FROM Gestiones_No_Pago g
     JOIN Prestamos p ON p.id = g.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = g.cobrador_id
     WHERE g.deleted_at IS NULL
       AND g.fecha_gestion >= ? AND g.fecha_gestion < ?
     ORDER BY g.fecha_gestion`,
    [desdeSiempre, finCorteExcl]
  );
  conteos['08_No_pagos'] = sheet(
    wb,
    '08_No_pagos',
    gestiones.map((r) => ({
      ...r,
      fecha_gestion: isoDateTime(r.fecha_gestion),
      fecha_gestion_dia: isoDate(r.fecha_gestion_dia),
    }))
  );

  // --- 09 Renovaciones ---
  const renov = await query(
    `SELECT r.id AS renovacion_id, r.prestamo_anterior_id, r.prestamo_nuevo_id,
            pa.cliente_id, c.cedula, c.nombre_completo,
            r.saldo_pendiente_anterior, r.nuevo_desembolso, r.base_nominal,
            r.tasa_aplicada, r.monto_total_a_pagar, r.cuota_semanal, r.plazo_semanas,
            r.efectivo_entregar,
            DATE_FORMAT(r.fecha_renovacion, '%Y-%m-%d %H:%i:%s') AS fecha_renovacion,
            r.cobrador_opero_id, r.cobrador_entrega_id
     FROM Renovaciones_Log r
     LEFT JOIN Prestamos pa ON pa.id = r.prestamo_anterior_id
     LEFT JOIN Clientes c ON c.id = pa.cliente_id
     WHERE r.deleted_at IS NULL
       AND r.fecha_renovacion < ?
     ORDER BY r.fecha_renovacion`,
    [finCorteExcl]
  );
  conteos['09_Renovaciones'] = sheet(
    wb,
    '09_Renovaciones',
    renov.map((r) => ({
      ...r,
      saldo_pendiente_anterior: num(r.saldo_pendiente_anterior),
      nuevo_desembolso: num(r.nuevo_desembolso),
      base_nominal: num(r.base_nominal),
      monto_total_a_pagar: num(r.monto_total_a_pagar),
      cuota_semanal: num(r.cuota_semanal),
      efectivo_entregar: num(r.efectivo_entregar),
      fecha_renovacion: isoDateTime(r.fecha_renovacion),
    }))
  );

  // --- 10 Prorrogas ---
  const prorrogas = await query(
    `SELECT h.id AS prorroga_id, h.prestamo_id, p.cliente_id, c.cedula, c.nombre_completo,
            h.semanas_extra, h.saldo_anterior, h.nueva_cuota_semanal, h.comentario,
            DATE_FORMAT(h.fecha_prorroga, '%Y-%m-%d %H:%i:%s') AS fecha_prorroga
     FROM Historial_Prorrogas h
     JOIN Prestamos p ON p.id = h.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE h.deleted_at IS NULL
       AND h.fecha_prorroga < ?
     ORDER BY h.fecha_prorroga`,
    [finCorteExcl]
  );
  conteos['10_Prorrogas'] = sheet(
    wb,
    '10_Prorrogas',
    prorrogas.map((r) => ({
      ...r,
      saldo_anterior: num(r.saldo_anterior),
      nueva_cuota_semanal: num(r.nueva_cuota_semanal),
      fecha_prorroga: isoDateTime(r.fecha_prorroga),
    }))
  );

  // --- 11 Perdidas / castigos ---
  const perdidas = await query(
    `SELECT cp.id AS castigo_id, cp.prestamo_id, cp.cliente_id, c.cedula, c.nombre_completo,
            cp.admin_id, cp.motivo, cp.monto_perdida, cp.monto_desembolsado,
            cp.monto_pagado_acumulado, cp.saldo_anterior, cp.dias_vencido,
            DATE_FORMAT(cp.fecha_vencimiento, '%Y-%m-%d') AS fecha_vencimiento,
            DATE_FORMAT(cp.fecha_castigo, '%Y-%m-%d %H:%i:%s') AS fecha_castigo
     FROM Castigos_Perdida cp
     JOIN Clientes c ON c.id = cp.cliente_id
     WHERE cp.deleted_at IS NULL
       AND cp.fecha_castigo < ?
     ORDER BY cp.fecha_castigo`,
    [finCorteExcl]
  );
  conteos['11_Perdidas'] = sheet(
    wb,
    '11_Perdidas',
    perdidas.map((r) => ({
      ...r,
      monto_perdida: num(r.monto_perdida),
      monto_desembolsado: num(r.monto_desembolsado),
      monto_pagado_acumulado: num(r.monto_pagado_acumulado),
      saldo_anterior: num(r.saldo_anterior),
      fecha_vencimiento: isoDate(r.fecha_vencimiento),
      fecha_castigo: isoDateTime(r.fecha_castigo),
    }))
  );

  // --- 12 Fiadores ---
  const fiadores = await query(
    `SELECT f.id AS fiador_id, f.cliente_id, c.cedula AS cliente_cedula, c.nombre_completo AS cliente_nombre,
            f.cedula AS fiador_cedula, f.nombre_completo AS fiador_nombre, f.telefono, f.direccion
     FROM Fiadores f
     JOIN Clientes c ON c.id = f.cliente_id AND c.deleted_at IS NULL
     WHERE f.deleted_at IS NULL
     ORDER BY c.nombre_completo`
  );
  conteos['12_Fiadores'] = sheet(wb, '12_Fiadores', fiadores);

  // --- 13 Garantias ---
  const garantias = await query(
    `SELECT g.id AS garantia_id, g.cliente_id, c.cedula, c.nombre_completo,
            g.tipo_articulo, g.marca, g.numero_serie, g.valor_estimado, g.estado
     FROM Garantias g
     JOIN Clientes c ON c.id = g.cliente_id AND c.deleted_at IS NULL
     WHERE g.deleted_at IS NULL
     ORDER BY c.nombre_completo, g.tipo_articulo`
  );
  conteos['13_Garantias'] = sheet(
    wb,
    '13_Garantias',
    garantias.map((r) => ({ ...r, valor_estimado: num(r.valor_estimado) }))
  );

  const prestamoGar = await query(
    `SELECT pg.prestamo_id, pg.garantia_id, c.cedula, c.nombre_completo,
            g.tipo_articulo, g.valor_estimado, p.estado AS estado_prestamo
     FROM Prestamo_Garantias pg
     JOIN Garantias g ON g.id = pg.garantia_id AND g.deleted_at IS NULL
     JOIN Prestamos p ON p.id = pg.prestamo_id AND p.deleted_at IS NULL
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE (pg.deleted_at IS NULL OR pg.deleted_at = '0000-00-00 00:00:00' OR pg.deleted_at IS NOT NULL)
     ORDER BY c.nombre_completo`
  ).catch(async () =>
    query(
      `SELECT pg.prestamo_id, pg.garantia_id, c.cedula, c.nombre_completo,
              g.tipo_articulo, g.valor_estimado, p.estado AS estado_prestamo
       FROM Prestamo_Garantias pg
       JOIN Garantias g ON g.id = pg.garantia_id AND g.deleted_at IS NULL
       JOIN Prestamos p ON p.id = pg.prestamo_id AND p.deleted_at IS NULL
       JOIN Clientes c ON c.id = p.cliente_id
       ORDER BY c.nombre_completo`
    )
  );
  conteos['14_Prestamo_Garantias'] = sheet(
    wb,
    '14_Prestamo_Garantias',
    (prestamoGar || []).map((r) => ({ ...r, valor_estimado: num(r.valor_estimado) }))
  );

  // --- 15 Cierres de caja hasta corte ---
  const cierres = await query(
    `SELECT cc.id AS cierre_id, cc.cobrador_id, u.nombre_completo AS cobrador_nombre, u.email AS cobrador_email,
            DATE_FORMAT(cc.fecha_cierre, '%Y-%m-%d') AS fecha_cierre,
            cc.monto_efectivo, cc.transacciones, cc.observaciones,
            cc.latitud, cc.longitud,
            DATE_FORMAT(cc.updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
     FROM Cierre_Caja cc
     LEFT JOIN Usuarios u ON u.id = cc.cobrador_id
     WHERE cc.deleted_at IS NULL
       AND DATE(cc.fecha_cierre) <= ?
     ORDER BY cc.fecha_cierre, u.nombre_completo`,
    [corte]
  );
  conteos['15_Cierres_caja'] = sheet(
    wb,
    '15_Cierres_caja',
    cierres.map((r) => ({
      ...r,
      fecha_cierre: isoDate(r.fecha_cierre),
      monto_efectivo: num(r.monto_efectivo),
      updated_at: isoDateTime(r.updated_at),
    }))
  );

  const cierresSoloDia = cierres.filter((c) => isoDate(c.fecha_cierre) === corte);
  conteos['16_Cierres_caja_dia_corte'] = sheet(
    wb,
    '16_Cierres_caja_dia_corte',
    cierresSoloDia.map((r) => ({
      ...r,
      fecha_cierre: isoDate(r.fecha_cierre),
      monto_efectivo: num(r.monto_efectivo),
      updated_at: isoDateTime(r.updated_at),
    }))
  );

  // --- 17 Parametros ---
  const params = await query(
    `SELECT clave, valor, descripcion,
            DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
     FROM Parametros_Globales
     WHERE deleted_at IS NULL
     ORDER BY clave`
  );
  conteos['17_Parametros'] = sheet(wb, '17_Parametros', params);

  // Totales cartera al corte en resumen (actualizar hoja 0)
  const saldoCorteTotal = Number(
    carteraActiva.reduce((s, p) => s + Number(p.saldo_al_corte || 0), 0).toFixed(2)
  );
  resumen.splice(6, 0, {
    concepto: 'Saldo cartera activa AL CORTE (recalculado con pagos)',
    valor: saldoCorteTotal,
  });
  resumen.splice(7, 0, {
    concepto: 'Préstamos con saldo_al_corte > 0 (cartera activa al corte)',
    valor: carteraActiva.length,
  });
  // reescribir resumen
  wb.Sheets['00_Resumen'] = XLSX.utils.json_to_sheet(resumen);

  const outDir = path.join(__dirname, '..', '..', 'exports');
  fs.mkdirSync(outDir, { recursive: true });
  const outName = `CrediCrece_libro_corte_${corte}.xlsx`;
  const outPath = path.join(outDir, outName);
  XLSX.writeFile(wb, outPath);

  // copia también a la raíz del respaldo
  const copyPath = path.join(__dirname, '..', '..', '..', outName);
  try {
    fs.copyFileSync(outPath, copyPath);
  } catch {
    /* ignore */
  }

  console.log('\nHojas exportadas:');
  for (const [k, v] of Object.entries(conteos)) console.log(`  ${k}: ${v} filas`);
  console.log('\nSaldo cartera al corte:', saldoCorteTotal);
  console.log('Archivo:', outPath);
  if (fs.existsSync(copyPath)) console.log('Copia:', copyPath);

  try {
    const conn = await getConnection();
    conn.release();
  } catch {
    /* */
  }
  process.exit(0);
}

main().catch(async (e) => {
  console.error('ERROR:', e.message);
  process.exit(1);
});

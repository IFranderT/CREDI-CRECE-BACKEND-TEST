require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { resolverCuotaPorVisitaDiasMes } = require('../utils/diasMesCuota');

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });

  const [[pr]] = await p.query(
    `SELECT pr.*, c.nombre_completo, c.cedula, c.telefono,
            uc.nombre_completo AS cobrador,
            ureg.nombre_completo AS registrado_por,
            uent.nombre_completo AS entrega_por
     FROM Prestamos pr
     JOIN Clientes c ON c.id = pr.cliente_id
     LEFT JOIN Usuarios uc ON uc.id = c.cobrador_id
     LEFT JOIN Usuarios ureg ON ureg.id = pr.cobrador_registro_id
     LEFT JOIN Usuarios uent ON uent.id = pr.cobrador_entrega_id
     WHERE pr.cliente_id = 'CC-217' AND pr.estado = 'Activo' AND pr.deleted_at IS NULL
     LIMIT 1`
  );
  if (!pr) {
    console.log('No hay activo');
    await p.end();
    return;
  }

  const [hist] = await p.query(
    `SELECT semanas_extra, comentario, fecha_prorroga, deleted_at
     FROM Historial_Prorrogas WHERE prestamo_id = ? ORDER BY fecha_prorroga`,
    [pr.id]
  );
  const prorroga = hist
    .filter((h) => !h.deleted_at)
    .reduce((s, h) => s + Math.max(0, Number(h.semanas_extra) || 0), 0);

  const [[log]] = await p.query(
    `SELECT * FROM Renovaciones_Log
     WHERE prestamo_nuevo_id = ? AND deleted_at IS NULL
     ORDER BY fecha_renovacion DESC LIMIT 1`,
    [pr.id]
  );

  const desembolso = Number(pr.monto_desembolsado);
  const total = Number(pr.monto_total_pagar);
  const interes = Number((total - desembolso).toFixed(2));
  const tasa = Number(pr.tasa_interes_aplicada);
  const plazo = Number(pr.plazo_semanas);
  const dias =
    typeof pr.dias_de_cobro === 'string' ? JSON.parse(pr.dias_de_cobro) : pr.dias_de_cobro;

  let cuotaVisita = null;
  let visitas = null;
  if (String(pr.periodicidad).toUpperCase() === 'DIAS_MES') {
    const r = resolverCuotaPorVisitaDiasMes(total, plazo, dias, {
      fecha_desembolso: pr.fecha_desembolso,
    });
    cuotaVisita = r.cuotaPorDiaDeCobro;
    visitas = r.visitas;
  }

  console.log(
    JSON.stringify(
      {
        cliente: {
          id: 'CC-217',
          nombre: pr.nombre_completo,
          cedula: pr.cedula,
          telefono: pr.telefono,
          cobrador: pr.cobrador,
        },
        credito: {
          id: pr.id,
          recibo: pr.numero_recibo_fisico,
          estado: pr.estado,
          fecha_desembolso: pr.fecha_desembolso,
          monto_desembolsado: desembolso,
          interes,
          tasa_global_pct: Number((tasa * 100).toFixed(2)),
          monto_total_pagar: total,
          saldo_pendiente: Number(pr.saldo_pendiente),
          plazo_semanas: plazo,
          plazo_base: plazo - prorroga,
          semanas_prorroga: prorroga,
          cuota_semanal_base_campo: Number(pr.cuota_semanal_base),
          periodicidad: pr.periodicidad,
          dias_de_cobro: dias,
          cuota_por_visita_calculada: cuotaVisita,
          visitas_programadas: visitas,
          registrado_por: pr.registrado_por,
          entrega_por: pr.entrega_por,
        },
        renovacion: log
          ? {
              saldo_anterior_cobrado: Number(log.saldo_pendiente_anterior),
              efectivo_entregar: Number(log.efectivo_entregar),
              fecha: log.fecha_renovacion,
            }
          : null,
        historial_prorroga: hist,
      },
      null,
      2
    )
  );
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

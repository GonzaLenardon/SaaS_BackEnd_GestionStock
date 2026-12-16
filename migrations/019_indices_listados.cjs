'use strict';

// Migracion: indices para los listados de ventas.
//
// Se ejecuta con `npm run db:migrate` (sequelize-cli). El control de
// archivos aplicados queda en la tabla SequelizeMeta.
//
// Motivo: los reportes de ventas (/listado/venta y /listado/ventas/sucursales)
// filtran siempre por RANGO DE FECHA y por TENANT. Sin indice, cada consulta
// recorria la tabla `ventas` completa (que es de TODOS los tenants, porque la
// base es compartida): con ~4.000 ventas eso ya son cientos de ms por
// consulta, y el agregado se multiplicaba por cada tenant y por cada pedido
// de la pantalla.
//
// Ademas faltaba indice en `cambios.id_venta_diferencia`, que es la columna
// que se usa para saber que venta genero cada cambio: sin indice esa
// consulta era un recorrido completo de la tabla `cambios`.
//
// Indices que se crean:
//   ventas (id_cliente, fecha)         -> reporte por tenant y rango
//   ventas (fecha)                     -> superadmin (sin id_cliente)
//   cambios (id_cliente, fecha)        -> ajustes por cambios del tenant
//   cambios (id_venta_diferencia)      -> venta generada por un cambio
//   detalleventas (id_cliente, es_cambio) -> desglose por clasificacion
//
// Idempotente: cada indice se crea solo si no existe.
// Respaldo previo obligatorio: dump de la base antes de aplicar.

const INDICES = [
  { tabla: 'ventas', nombre: 'idx_ventas_cliente_fecha', columnas: ['id_cliente', 'fecha'] },
  { tabla: 'ventas', nombre: 'idx_ventas_fecha', columnas: ['fecha'] },
  { tabla: 'cambios', nombre: 'idx_cambios_cliente_fecha', columnas: ['id_cliente', 'fecha'] },
  { tabla: 'cambios', nombre: 'idx_cambios_venta_diferencia', columnas: ['id_venta_diferencia'] },
  {
    tabla: 'detalleventas',
    nombre: 'idx_detalleventas_cliente_es_cambio',
    columnas: ['id_cliente', 'es_cambio'],
  },
];

/**
 * Devuelve el nombre real de la tabla en la base, sin distinguir mayusculas
 * de minusculas. null si no existe.
 */
const resolverTabla = async (q, nombre) => {
  const [filas] = await q(`
    SELECT TABLE_NAME AS nombre
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE()
      AND LOWER(TABLE_NAME) = LOWER('${nombre}')
    LIMIT 1
  `);
  return filas && filas.length > 0 ? filas[0].nombre : null;
};

/** Devuelve true si el indice ya existe en la tabla. */
const existeIndice = async (q, tabla, indice) => {
  const [filas] = await q(`
    SELECT INDEX_NAME AS nombre
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = '${tabla}'
      AND INDEX_NAME = '${indice}'
    LIMIT 1
  `);
  return filas && filas.length > 0;
};

module.exports = {
  up: async (queryInterface) => {
    const sequelize = queryInterface.sequelize;
    const q = (sql) => sequelize.query(sql);

    for (const def of INDICES) {
      const tablaReal = await resolverTabla(q, def.tabla);

      if (!tablaReal) {
        console.log(`  [019] La tabla ${def.tabla} no existe: se omite.`);
        continue;
      }

      if (await existeIndice(q, tablaReal, def.nombre)) {
        console.log(`  [019] ${tablaReal}.${def.nombre} ya existe: se omite.`);
        continue;
      }

      const columnas = def.columnas.map((c) => `\`${c}\``).join(', ');

      try {
        await q(
          `CREATE INDEX \`${def.nombre}\` ON \`${tablaReal}\` (${columnas});`,
        );
        console.log(`  [019] ${tablaReal}.${def.nombre} creado.`);
      } catch (err) {
        // CREATE INDEX no tiene IF NOT EXISTS: si se creo entre la consulta
        // y el CREATE, se ignora el "duplicate key".
        if (!/duplicate key/i.test(err.message || '')) throw err;
        console.log(`  [019] ${tablaReal}.${def.nombre} ya existia: se omite.`);
      }
    }
  },

  down: async (queryInterface) => {
    const sequelize = queryInterface.sequelize;
    const q = (sql) => sequelize.query(sql);

    for (const def of INDICES) {
      const tablaReal = await resolverTabla(q, def.tabla);
      if (!tablaReal) continue;

      try {
        await q(`DROP INDEX \`${def.nombre}\` ON \`${tablaReal}\`;`);
        console.log(`  [019] ${tablaReal}.${def.nombre} eliminado.`);
      } catch (err) {
        if (!/check that column/i.test(err.message || '')) throw err;
      }
    }
  },
};

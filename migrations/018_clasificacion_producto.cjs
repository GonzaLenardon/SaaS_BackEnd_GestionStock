'use strict';

// Migracion: clasificacion de producto (publico objetivo + rubro).
//
// Se ejecuta con `npm run db:migrate` (sequelize-cli). El control de
// archivos aplicados queda en la tabla SequelizeMeta.
//
// Objetivo: que cada tenant pueda activar la clasificacion de sus productos
// en dos ejes independientes:
//   - publico: 'Hombre' | 'Mujer' | 'Infantil' | 'Unisex' (NULL = sin clasificar)
//   - rubro:   texto libre definido por el tenant (NULL = sin rubro)
//
// Se guardan en TRES tablas:
//   - productos:          la ficha actual del producto (se puede reclasificar).
//   - detalleventas:      copia al momento de VENDER, para que el historial no
//                         cambie si despues se reclasifica el producto.
//   - detallecambios:     copia al momento del CAMBIO (devuelve / recibe).
//
// Todas las columnas quedan NULL por defecto: los productos y las lineas
// existentes nacen "sin clasificar" y se completan de a poco desde la
// pantalla de productos. Ningun reporte actual se toca.
//
// Idempotente: agrega cada columna solo si no existe.
// Respaldo previo obligatorio: dump de la base antes de aplicar.

// Tablas reales a tocar, con la columna que llevan. El nombre real se
// resuelve contra information_schema (en Linux las mayusculas importan).
const TABLAS = [
  { tabla: 'productos', columnas: ['publico', 'rubro'] },
  { tabla: 'detalleventas', columnas: ['publico', 'rubro'] },
  { tabla: 'detallecambios', columnas: ['publico', 'rubro'] },
];

const DEFINICIONES = {
  publico:
    "VARCHAR(20) NULL COMMENT 'Publico objetivo al momento del registro: Hombre/Mujer/Infantil/Unisex. NULL = sin clasificar'",
  rubro:
    "VARCHAR(60) NULL COMMENT 'Rubro/linea del producto definido por el tenant. NULL = sin rubro'",
};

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

/** Devuelve true si la columna ya existe en la tabla. */
const existeColumna = async (q, tabla, columna) => {
  const [filas] = await q(`
    SELECT COLUMN_NAME AS nombre
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = '${tabla}'
      AND LOWER(COLUMN_NAME) = LOWER('${columna}')
    LIMIT 1
  `);
  return filas && filas.length > 0;
};

module.exports = {
  up: async (queryInterface) => {
    const sequelize = queryInterface.sequelize;
    const q = (sql) => sequelize.query(sql);

    for (const def of TABLAS) {
      const tablaReal = await resolverTabla(q, def.tabla);

      if (!tablaReal) {
        console.log(`  [018] La tabla ${def.tabla} no existe: se omite.`);
        continue;
      }

      for (const columna of def.columnas) {
        if (await existeColumna(q, tablaReal, columna)) {
          console.log(`  [018] ${tablaReal}.${columna} ya existe: se omite.`);
          continue;
        }

        await q(`ALTER TABLE \`${tablaReal}\` ADD COLUMN \`${columna}\` ${DEFINICIONES[columna]}`);
        console.log(`  [018] ${tablaReal}.${columna} agregada.`);
      }
    }
  },

  down: async () => {
    // No reversible sin respaldo: las columnas guardan la clasificacion
    // historica de ventas y cambios y no se pueden recomponer.
  },
};

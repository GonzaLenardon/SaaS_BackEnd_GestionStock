'use strict';

// Migracion: descuento personalizado por venta.
//
// Se ejecuta con `npm run db:migrate` (sequelize-cli). El control de
// archivos aplicados queda en la tabla SequelizeMeta.
//
// Agrega a `ventas` el porcentaje de descuento personalizado que un
// administrador puede aplicar al registrar una venta (reemplaza al % del tipo
// de venta). NULL = la venta uso el % del tipo de venta (comportamiento
// previo); 0..100 = descuento diferenciado aplicado (0 = sin descuento).
// `porcentaje_aplicado` sigue siendo el % efectivo congelado en la venta y
// `monto_descuento` el monto con signo (total = bruto - monto_descuento).
//
// Ninguna venta historica cambia: todas nacen con NULL.
//
// Idempotente: agrega la columna solo si no existe.
// Respaldo previo obligatorio: dump de la base antes de aplicar.

const COLUMNA = 'porcentaje_descuento_personalizado';

const DEFINICION =
  "FLOAT NULL DEFAULT NULL COMMENT 'Porcentaje de descuento personalizado aplicado por un admin. NULL = se uso el % del tipo de venta'";

/** Devuelve true si la columna ya existe en la tabla. */
const existeColumna = async (q, tabla, columna) => {
  const [filas] = await q(`
    SELECT COLUMN_NAME AS nombre
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND LOWER(TABLE_NAME) = LOWER('${tabla}')
      AND LOWER(COLUMN_NAME) = LOWER('${columna}')
    LIMIT 1
  `);
  return filas && filas.length > 0;
};

/** Nombre real de la tabla en la base (en Linux importan mayusculas). */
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

module.exports = {
  up: async (queryInterface) => {
    const sequelize = queryInterface.sequelize;
    const q = (sql) => sequelize.query(sql);

    const tablaReal = await resolverTabla(q, 'ventas');

    if (!tablaReal) {
      console.log('  [020] La tabla ventas no existe: se omite.');
      return;
    }

    if (await existeColumna(q, tablaReal, COLUMNA)) {
      console.log(`  [020] ${tablaReal}.${COLUMNA} ya existe: se omite.`);
      return;
    }

    await q(`ALTER TABLE \`${tablaReal}\` ADD COLUMN \`${COLUMNA}\` ${DEFINICION}`);
    console.log(`  [020] ${tablaReal}.${COLUMNA} agregada.`);
  },

  down: async () => {
    // No reversible sin respaldo: la columna marca las ventas con descuento
    // personalizado aplicado y no se puede recomponer.
  },
};

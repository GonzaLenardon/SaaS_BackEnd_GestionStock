'use strict';

// Clasifica los productos del cliente 4 en publico objetivo y rubro.
//
// Lo uso para el pase a produccion de la clasificacion de producto:
//   - nombre que COMIENZA con "FEM" (sin importar mayusculas) -> Mujer
//   - el resto                                               -> Hombre
//   - TODOS con rubro "Urbano"
//
// Limitado a id_cliente = 4: no toca a otros tenants, no toca ventas ni
// compras (los snapshots historicos quedan como estan) y no modifica la
// configuracion del tenant (hay que activar usar_clasificacion_producto y
// tener "Urbano" en rubros_producto desde la pantalla de Configuracion).
//
// Idempotente: solo escribe las filas cuyo publico/rubro cambian. Incluye
// productos inactivos. Requiere la migracion 018 (columnas publico/rubro).
//
// Uso:
//   node scripts/clasificar-productos-cliente-4.js            # dry run
//   node scripts/clasificar-productos-cliente-4.js --aplicar  # escribe

require('dotenv').config();

const db = require('../db/conection');
const { Productos, ClienteConfig } = require('../models');

const ID_CLIENTE = 4;
const RUBRO = 'Urbano';
const aplicar = process.argv.includes('--aplicar');

/** Mujer si el nombre empieza con FEM (trim + sin distinguir mayusculas). */
const publicoDe = (nombre) =>
  String(nombre ?? '').trim().toUpperCase().startsWith('FEM')
    ? 'Mujer'
    : 'Hombre';

(async () => {
  try {
    // La clasificacion vive en columnas que agrega la migracion 018.
    const [cols] = await db.query(
      `SELECT COLUMN_NAME AS nombre
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND LOWER(TABLE_NAME) = 'productos'
          AND LOWER(COLUMN_NAME) IN ('publico', 'rubro')`,
    );
    const faltantes = ['publico', 'rubro'].filter(
      (c) => !cols.some((f) => String(f.nombre).toLowerCase() === c),
    );
    if (faltantes.length > 0) {
      console.error(
        `Faltan las columnas ${faltantes.join(', ')} en productos: ` +
          'ejecutá primero "npm run db:migrate" (migracion 018).',
      );
      process.exit(1);
    }

    // Avisos no bloqueantes: que la config del tenant ofrezca el rubro y
    // tenga la opcion activada, si todavia no se seteo desde la pantalla.
    const cfgRubros = await ClienteConfig.findOne({
      where: { id_cliente: ID_CLIENTE, key: 'rubros_producto' },
    });
    let rubros = [];
    try {
      rubros = JSON.parse(cfgRubros?.value ?? '[]');
    } catch (e) {
      rubros = [];
    }
    if (!rubros.includes(RUBRO)) {
      console.log(
        `  ! El cliente ${ID_CLIENTE} no tiene "${RUBRO}" en rubros_producto: ` +
          'agregalo en Configuracion.',
      );
    }
    const cfgActiva = await ClienteConfig.findOne({
      where: { id_cliente: ID_CLIENTE, key: 'usar_clasificacion_producto' },
    });
    if (String(cfgActiva?.value).toLowerCase() !== 'true') {
      console.log(
        `  ! El cliente ${ID_CLIENTE} no tiene usar_clasificacion_producto = true: ` +
          'activalo en Configuracion.',
      );
    }

    const ejecutar = async (t) => {
      const productos = await Productos.findAll({
        where: { id_cliente: ID_CLIENTE },
        order: [['id_producto', 'ASC']],
        transaction: t,
      });

      if (productos.length === 0) {
        console.log(`Cliente ${ID_CLIENTE}: sin productos. No se hace nada.`);
        return;
      }

      let mujeres = 0;
      let hombres = 0;
      let pendientes = 0;
      let sinCambio = 0;

      for (const prod of productos) {
        const publico = publicoDe(prod.nombre);
        if (publico === 'Mujer') mujeres += 1;
        else hombres += 1;

        if (prod.publico === publico && prod.rubro === RUBRO) {
          sinCambio += 1;
          continue;
        }

        pendientes += 1;
        console.log(
          `  id=${prod.id_producto} ${prod.nombre}: ` +
            `${prod.publico ?? 'sin clasificar'} → ${publico}, ` +
            `${prod.rubro ?? 'sin rubro'} → ${RUBRO}`,
        );

        if (aplicar) {
          await prod.update({ publico, rubro: RUBRO }, { transaction: t });
        }
      }

      console.log(
        `\nCliente ${ID_CLIENTE}: ${productos.length} productos — ` +
          `${mujeres} Mujer (FEM), ${hombres} Hombre`,
      );
      console.log(
        `Sin cambios: ${sinCambio} · ` +
          `${aplicar ? 'Actualizados' : 'A actualizar'}: ${pendientes}`,
      );
      if (!aplicar) {
        console.log('DRY RUN: no se escribió nada. Corré con --aplicar para aplicar.');
      }
    };

    if (aplicar) {
      await db.transaction((t) => ejecutar(t));
      console.log('Listo: cambios aplicados.');
    } else {
      await ejecutar(null);
    }

    process.exit(0);
  } catch (error) {
    console.error('Error al clasificar productos:', error.message);
    process.exit(1);
  }
})();

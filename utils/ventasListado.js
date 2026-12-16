/**
 * ventasListado.js — Armado del listado de ventas de los reportes.
 *
 * Los endpoints `/ventas/desdehasta` y `/ventas/sucursal/:id` arman la misma
 * estructura de datos: venta + lineas de detalle + cambios + la venta original
 * que generó a cada venta de diferencia.
 *
 * Antes de este helper eso se resolvía con UNA consulta por venta
 * (`Cambio.findOne` + `Ventas.findByPk`): con 3.800 ventas en el rango eran
 * 3.800 round trips a la base, que en un servidor remoto se pasaban del
 * timeout del frontend (10 s) y la pantalla terminaba en "error de red".
 *
 * Ahora todo se resuelve con DOS consultas masivas (los cambios y las ventas
 * originales) y dos Maps para emparejar.
 */

/**
 * Columnas del producto que usan la UI del listado y el detalle de venta.
 * Traer la ficha completa multiplicaba el tamaño del payload (5,6 MB -> 4,2 MB
 * solo con recortar estas columnas).
 */
const ATRIBUTOS_PRODUCTO = [
  'id_producto',
  'nombre',
  'codigo',
  'marca',
  'modelo',
  'color',
  'talle',
];

/**
 * Columnas de la linea de detalle que usa la UI del listado y del detalle de
 * venta. `id_producto` va aunque a veces sea NULL: con el se distingue la
 * linea de "diferencia por cambio" (sin producto) de una linea sin ficha.
 */
const ATRIBUTOS_DETALLE = [
  'id_detalleventa',
  'id_producto',
  'nombreProducto',
  'cantidad',
  'total',
  'es_cambio',
  'es_reversado',
  'publico',
  'rubro',
];

/**
 * Enriquece las ventas con los importes del cambio y con la venta original
 * asociada (cuando la venta nació de un cambio).
 *
 * @param {Array} ventas - instancias de Ventas con `detalles` y `ventacambio`.
 * @param {boolean} porCorrelativo - si el tenant muestra correlativos.
 * @returns {Promise<Array<object>>} las mismas ventas, ya como objetos planos.
 */
const enriquecerVentas = async (ventas, porCorrelativo) => {
  if (!ventas || ventas.length === 0) return [];

  const { Cambio, Ventas } = require('../models');
  const { Op } = require('sequelize');
  const { calcularDiferencia, round2 } = require('./diferenciasCambio');
  const { numeroVisible } = require('./numeracion');

  const idsVentas = ventas.map((v) => v.id_venta);

  // 1) Cambios que generaron alguna de estas ventas (venta de diferencia).
  //    Una sola consulta para todo el rango en vez de una por venta.
  const cambiosPorVenta = new Map();
  const cambios = await Cambio.findAll({
    where: { id_venta_diferencia: { [Op.in]: idsVentas } },
    // id_venta_diferencia va en los atributos porque es la clave con la que
    // se empareja cada cambio con su venta.
    attributes: ['id_cambio', 'id_venta_original', 'id_venta_diferencia', 'fecha'],
    order: [['id_cambio', 'ASC']],
  });

  for (const cambio of cambios) {
    // Si dos cambios apuntan a la misma venta de diferencia, gana el primero
    // (mismo criterio que el findOne sin orden que se usaba antes).
    if (!cambiosPorVenta.has(cambio.id_venta_diferencia)) {
      cambiosPorVenta.set(cambio.id_venta_diferencia, cambio);
    }
  }

  // 2) Ventas originales de esos cambios: otra consulta única para todas.
  const idsOriginales = [
    ...new Set(
      [...cambiosPorVenta.values()]
        .map((c) => c.id_venta_original)
        .filter((id) => id !== null && id !== undefined),
    ),
  ];

  const originalesPorId = new Map();
  if (idsOriginales.length > 0) {
    const originales = await Ventas.findAll({
      where: { id_venta: { [Op.in]: idsOriginales } },
      attributes: ['id_venta', 'fecha', 'correlativo'],
      order: [['id_venta', 'ASC']],
    });

    for (const original of originales) {
      originalesPorId.set(original.id_venta, original);
    }
  }

  return ventas.map((venta) => {
    // Importes del cambio con la MISMA regla del registro del cambio
    // (utils/diferenciasCambio.js):
    //   - diferenciaACobrar: el cliente paga (hubo venta de diferencia)
    //   - diferenciaFavorComercio: el comercio retiene (ajuste del cambio)
    const {
      totalDevuelto,
      totalRecibido,
      diferenciaACobrar,
      diferenciaFavorComercio,
      totalCompensado,
    } = calcularDiferencia([
      {
        detalles: (venta.ventacambio || []).flatMap((c) => c.cambiodetalles || []),
      },
    ]);

    const diferenciaCambio = round2(totalRecibido - totalDevuelto);
    // Total histórico: la diferencia a cobrar de un cambio ya es una venta
    // propia. La diferencia a favor del comercio NO suma acá: es un ajuste
    // del cambio, no una venta.
    const totalFinal = Number(venta.total);

    // Venta generada por un cambio: se informa la original y el cambio.
    let ventaOriginalAsociada = null;
    const cambioQueGenero = cambiosPorVenta.get(venta.id_venta);

    if (cambioQueGenero) {
      const original = originalesPorId.get(cambioQueGenero.id_venta_original);

      if (original) {
        ventaOriginalAsociada = {
          id_venta: original.id_venta,
          nro: numeroVisible(original, 'id_venta', porCorrelativo),
          fecha: original.fecha,
          esDevolucion: true,
          cambio_asociado: cambioQueGenero.id_cambio,
        };
      }
    }

    return {
      ...venta.toJSON(),
      nro: numeroVisible(venta, 'id_venta', porCorrelativo),
      totalDevuelve: totalDevuelto,
      totalRecibe: totalRecibido,
      diferenciaCambio,
      diferenciaACobrar,
      diferenciaFavorComercio,
      totalCompensado,
      totalFinal,
      ventaOriginalAsociada,
    };
  });
};

module.exports = { enriquecerVentas, ATRIBUTOS_PRODUCTO, ATRIBUTOS_DETALLE };

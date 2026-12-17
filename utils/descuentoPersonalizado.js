'use strict';

/**
 * Descuento personalizado por venta (solo admin).
 *
 * Un administrador puede cargar al vender un % de descuento que REEMPLAZA al
 * % del tipo de venta elegido. La venta lo guarda en
 * `ventas.porcentaje_descuento_personalizado` (NULL = se uso el % del tipo) y
 * `porcentaje_aplicado` queda con el % efectivo. Solo se aplica sobre tipos
 * sin interes: el descuento personalizado siempre es un descuento.
 *
 * Estas son las claves de `cliente_config` que lo habilitan y lo limitan por
 * tenant (se editan en Configuracion). El default es habilitado con tope 50%.
 */

const { Op } = require('sequelize');
const { ClienteConfig } = require('../models');

const CLAVE_USAR = 'usar_descuento_personalizado';
const CLAVE_MAXIMO = 'descuento_maximo_personalizado';

const USAR_DEFAULT = 'true';
const MAXIMO_DEFAULT = '50';

/**
 * Lee la configuracion del descuento personalizado del tenant.
 *
 * @param {number|null} idCliente
 * @param {object} [opciones] - se pasa `transaction` para leer dentro de la
 *   transaccion de la venta.
 * @returns {Promise<{habilitado: boolean, maximo: number}>}
 */
const leerConfigDescuentoPersonalizado = async (idCliente, opciones = {}) => {
  if (!idCliente) return { habilitado: false, maximo: 0 };

  const filas = await ClienteConfig.findAll({
    where: {
      id_cliente: idCliente,
      key: { [Op.in]: [CLAVE_USAR, CLAVE_MAXIMO] },
    },
    attributes: ['key', 'value'],
    transaction: opciones.transaction,
  });

  const valor = (clave) => filas.find((f) => f.key === clave)?.value;

  const usar = valor(CLAVE_USAR) ?? USAR_DEFAULT;
  const maximoCrudo = Number(valor(CLAVE_MAXIMO) ?? MAXIMO_DEFAULT);

  return {
    habilitado: usar === 'true' || usar === true,
    maximo: Number.isFinite(maximoCrudo) ? maximoCrudo : Number(MAXIMO_DEFAULT),
  };
};

module.exports = {
  CLAVE_USAR,
  CLAVE_MAXIMO,
  USAR_DEFAULT,
  MAXIMO_DEFAULT,
  leerConfigDescuentoPersonalizado,
};

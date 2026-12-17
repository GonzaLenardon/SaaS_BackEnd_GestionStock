'use strict';

/**
 * Clasificacion de producto por tenant.
 *
 * Dos ejes independientes que se cruzan:
 *   - publico: fijo para todo el SaaS (Hombre / Mujer)
 *   - rubro:   lista configurable por tenant (Deportivo, Urbano, ...)
 *
 * Los valores viejos "Infantil" y "Unisex" ya no son publicos validos: las
 * fichas y lineas que los tengan se muestran como "Sin clasificar" y un alta
 * o edicion con esos valores se rechaza.
 *
 * El tenant activa o no la clasificacion con la clave de configuracion
 * `usar_clasificacion_producto`; los rubros viven en `rubros_producto`
 * (JSON array de strings).
 */

const { Op } = require('sequelize');
const { ClienteConfig } = require('../models');

const CLAVE_ACTIVO = 'usar_clasificacion_producto';
const CLAVE_RUBROS = 'rubros_producto';

/** Publicos posibles. Sin clasificar = NULL en la base. */
const PUBLICOS = ['Hombre', 'Mujer'];

/** Etiqueta que se muestra en los reportes para una linea sin clasificar. */
const SIN_CLASIFICAR = 'Sin clasificar';
const SIN_RUBRO = 'Sin rubro';

const MAX_RUBROS = 50;
const LARGO_MAX_RUBRO = 60;

/**
 * Valida el publico enviado.
 *
 * @param {*} valorCrudo
 * @returns {{ok: true, valor: string|null} | {ok: false, mensaje: string}}
 *   valor null = sin clasificar (vacio o null).
 */
const validarPublico = (valorCrudo) => {
  if (valorCrudo === null || valorCrudo === undefined) {
    return { ok: true, valor: null };
  }

  const texto = String(valorCrudo).trim();
  if (!texto || texto === 'null' || texto === 'undefined') {
    return { ok: true, valor: null };
  }

  const encontrado = PUBLICOS.find(
    (p) => p.toLowerCase() === texto.toLowerCase(),
  );

  if (!encontrado) {
    return {
      ok: false,
      mensaje: `El publico "${texto}" no es valido. Opciones: ${PUBLICOS.join(', ')}.`,
    };
  }

  return { ok: true, valor: encontrado };
};

/**
 * Publico valido para los reportes.
 *
 * Los valores que ya no son publicos (Infantil / Unisex, guardados en datos
 * viejos) caen a SIN_CLASIFICAR: el enum vigente es PUBLICOS.
 *
 * @param {*} publico
 * @returns {string}
 */
const publicoReporte = (publico) => {
  const texto = String(publico ?? '').trim();
  if (!texto) return SIN_CLASIFICAR;
  const encontrado = PUBLICOS.find((p) => p.toLowerCase() === texto.toLowerCase());
  return encontrado || SIN_CLASIFICAR;
};

/**
 * Valida el rubro enviado.
 *
 * Es texto libre del tenant (la lista de `rubros_producto` es la que ofrece
 * el formulario): solo se controla largo y se normalizan los espacios. Se
 * acepta aunque el rubro ya no este en la lista, para no bloquear la edicion
 * de productos antiguos cuando el tenant quita un rubro.
 *
 * @param {*} valorCrudo
 * @returns {{ok: true, valor: string|null} | {ok: false, mensaje: string}}
 */
const validarRubro = (valorCrudo) => {
  if (valorCrudo === null || valorCrudo === undefined) {
    return { ok: true, valor: null };
  }

  const texto = String(valorCrudo).trim().replace(/\s+/g, ' ');
  if (!texto || texto === 'null' || texto === 'undefined') {
    return { ok: true, valor: null };
  }

  if (texto.length > LARGO_MAX_RUBRO) {
    return {
      ok: false,
      mensaje: `El rubro no puede superar ${LARGO_MAX_RUBRO} caracteres.`,
    };
  }

  return { ok: true, valor: texto };
};

/**
 * Normaliza la lista de rubros del tenant.
 *
 * Acepta el array o el string JSON que guarda `cliente_config`. Devuelve la
 * lista limpia (trim, espacios simples, sin repetidos, maximo MAX_RUBROS) o
 * `null` si la entrada no es una lista de textos valida.
 *
 * @param {*} valorCrudo
 * @returns {string[]|null}
 */
const parsearRubros = (valorCrudo) => {
  let lista;

  if (Array.isArray(valorCrudo)) {
    lista = valorCrudo;
  } else if (typeof valorCrudo === 'string') {
    const texto = valorCrudo.trim();
    if (!texto) return [];

    try {
      const parseado = JSON.parse(texto);
      if (!Array.isArray(parseado)) return null;
      lista = parseado;
    } catch {
      return null;
    }
  } else {
    return null;
  }

  const salida = [];
  const vistos = new Set();

  for (const item of lista) {
    if (typeof item !== 'string') return null;

    const limpio = item.trim().replace(/\s+/g, ' ');
    if (!limpio) continue;
    if (limpio.length > LARGO_MAX_RUBRO) return null;

    const clave = limpio.toLowerCase();
    if (vistos.has(clave)) continue;

    vistos.add(clave);
    salida.push(limpio);

    if (salida.length > MAX_RUBROS) return null;
  }

  return salida;
};

/**
 * Lee la clasificacion configurada por un tenant.
 *
 * @param {number|null} idCliente
 * @returns {Promise<{activo: boolean, rubros: string[]}>}
 */
const leerConfigClasificacion = async (idCliente) => {
  if (!idCliente) return { activo: false, rubros: [] };

  const filas = await ClienteConfig.findAll({
    where: {
      id_cliente: idCliente,
      key: { [Op.in]: [CLAVE_ACTIVO, CLAVE_RUBROS] },
    },
  });

  const valor = (clave) => filas.find((f) => f.key === clave)?.value;

  return {
    activo: valor(CLAVE_ACTIVO) === 'true',
    rubros: parsearRubros(valor(CLAVE_RUBROS) ?? '[]') || [],
  };
};

module.exports = {
  CLAVE_ACTIVO,
  CLAVE_RUBROS,
  PUBLICOS,
  SIN_CLASIFICAR,
  SIN_RUBRO,
  MAX_RUBROS,
  LARGO_MAX_RUBRO,
  validarPublico,
  publicoReporte,
  validarRubro,
  parsearRubros,
  leerConfigClasificacion,
};

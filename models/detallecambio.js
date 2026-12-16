const { Model, DataTypes } = require('sequelize');
const db = require('../db/conection');

class Detallecambio extends Model {}

Detallecambio.init(
  {
    id_detalle_cambio: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    id_cambio: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    producto_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    cantidad: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },

    tipo: {
      type: DataTypes.ENUM('devuelve', 'recibe'),
      allowNull: false,
    },

    precio_unitario: {
      type: DataTypes.DECIMAL,
      allowNull: false,
    },

    reemplazado: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    id_detalle_compra: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    publico: {
      type: DataTypes.STRING,
      allowNull: true,
      comment:
        'Snapshot del publico del producto al momento del cambio. En "devuelve" copia el de la venta original; en "recibe", el vigente del producto',
    },
    rubro: {
      type: DataTypes.STRING,
      allowNull: true,
      comment: 'Snapshot del rubro del producto al momento del cambio',
    },
    id_cliente: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    correlativo: {
      type: DataTypes.INTEGER,
      allowNull: true,
      comment: 'Numero correlativo per-tenant para display',
    },
  },
  {
    sequelize: db,
    modelName: 'detallecambio',
  }
);

module.exports = Detallecambio;

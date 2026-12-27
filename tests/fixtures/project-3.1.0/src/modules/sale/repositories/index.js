const { handleRepositoryError } = require("../../../core");
const { saleModel } = require("../models/saleModel");
const makeSaleRepository = require("./saleRepository");

const saleRepository = makeSaleRepository({
  model: saleModel,
  handleRepositoryError,
});

module.exports = { saleRepository, makeSaleRepository };

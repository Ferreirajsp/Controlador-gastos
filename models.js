const mongoose = require('mongoose');

const TransactionSchema = new mongoose.Schema({
  userId: { type: Number, required: true, index: true },
  type: { type: String, enum: ['payment','purchase'], default: 'payment' },
  amount: { type: Number, required: true },
  category: { type: String },
  description: { type: String },
  date: { type: Date, default: Date.now },
  createdAt: { type: Date, default: Date.now },
});

module.exports = {
  Transaction: mongoose.model('Transaction', TransactionSchema)
};
const mongoose = require('mongoose');

const attachmentSchema = new mongoose.Schema({
  fileId: { type: mongoose.Schema.Types.ObjectId, required: true },
  filename: { type: String, required: true },
  originalName: { type: String, required: true },
  mimeType: { type: String, default: 'application/octet-stream' },
  size: { type: Number, default: 0 },
  url: { type: String, required: true }
}, { _id: false });

const mailSchema = new mongoose.Schema({
  from: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  to: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  externalFrom: { type: String, trim: true, lowercase: true, default: null },
  externalFromName: { type: String, trim: true, default: '' },
  externalTo: { type: String, trim: true, lowercase: true, default: null },
  isExternal: { type: Boolean, default: false },
  resendId: { type: String, default: null },
  subject: { type: String, required: true, trim: true },
  body: { type: String, required: true },
  html: { type: String, default: '' },
  attachments: { type: [attachmentSchema], default: [] },
  read: { type: Boolean, default: false },
  deletedBySender: { type: Boolean, default: false },
  deletedByRecipient: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});

mailSchema.index({ to: 1, createdAt: -1 });
mailSchema.index({ from: 1, createdAt: -1 });

module.exports = mongoose.model('Mail', mailSchema);

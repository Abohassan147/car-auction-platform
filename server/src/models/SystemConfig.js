import mongoose from 'mongoose';

/**
 * SystemConfig holds global, runtime-adjustable platform settings as a single document.
 * Key fields: auctionsPaused and maintenanceMode toggles, a free-form settings object,
 * and updatedBy (the admin who last changed it).
 */
const systemConfigSchema = new mongoose.Schema(
  {
    auctionsPaused: { type: Boolean, default: false },
    maintenanceMode: { type: Boolean, default: false },
    settings: { type: Object, default: {} },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

/**
 * Loads the single SystemConfig document, creating an empty one if none exists yet.
 * @returns {Promise<Document>} The singleton SystemConfig document.
 */
systemConfigSchema.statics.loadSingleton = async function loadSingleton() {
  const existing = await this.findOne();
  if (existing) return existing;
  return this.create({});
};

const SystemConfig = mongoose.model('SystemConfig', systemConfigSchema);
export default SystemConfig;

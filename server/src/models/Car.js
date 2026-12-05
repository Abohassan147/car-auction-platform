import mongoose from 'mongoose';
import { CAR_STATUSES } from '../constants/enums.js';

/**
 * Car represents a vehicle listing available for auction. Key fields: identification
 * (plateNumber, vin), specifications (make, model, year, mileage, hand, color), images
 * and description, categoryId, availability status, damage flag, the ownership and
 * licence facts copied from the government registry, when the plate was verified, and
 * createdBy.
 */
const carSchema = new mongoose.Schema(
  {
    plateNumber: { type: String, required: true, unique: true },
    vin: { type: String },
    make: { type: String, required: true },
    model: { type: String, required: true },
    year: { type: Number, required: true },
    mileage: { type: Number, default: 0 },
    hand: { type: Number },
    color: { type: String },
    fuelType: { type: String },
    kinuyMishari: { type: String },
    images: [{ type: String }],
    description: { type: String, default: '' },
    categoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', required: true },
    status: { type: String, enum: CAR_STATUSES, default: 'available' },
    isDamaged: { type: Boolean, default: false },
    // The two registry facts the listing page shows. The raw registry record is not
    // stored: everything the app displays is copied into the car's own fields.
    governmentalMeta: {
      ownership: String,
      licenseValidUntil: String,
    },
    governmentVerified: { type: Boolean, default: false },
    governmentVerifiedAt: { type: Date },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

carSchema.index({ categoryId: 1 });
carSchema.index(
  { make: 'text', model: 'text', description: 'text', plateNumber: 'text' },
  { weights: { make: 10, model: 8, plateNumber: 6, description: 2 } }
);

const Car = mongoose.model('Car', carSchema);
export default Car;

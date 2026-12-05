import mongoose from 'mongoose';
import { config } from './env.js';
import Category from '../models/Category.js';
import User from '../models/User.js';
import Car from '../models/Car.js';
import Auction from '../models/Auction.js';

mongoose.set('strictQuery', true);

/**
 * connectDb — تربط التطبيق بقاعدة بيانات MongoDB.
 * - تتحقق من وجود MONGO_URI.
 * - تتصل بالقاعدة (الاسم من MONGO_DB_NAME أو car_auction).
 * - ترفض الاتصال بقاعدة "test" الافتراضية.
 * - فشل الاتصال الأول يغلق العملية (process.exit(1)). الأخطاء اللاحقة تُسجَّل فقط:
 *   Mongoose يعيد الاتصال تلقائياً، والخروج كان يحوّل أي انقطاع شبكة عابر إلى توقف كامل.
 * @returns {Promise<void>}
 */
export async function connectDb() {
  try {
    if (!config.mongoUri) throw new Error('MONGO_URI is not defined');

    const targetDbName = process.env.MONGO_DB_NAME ;
    const conn = await mongoose.connect(config.mongoUri, { dbName: targetDbName });
    const { host, port, name: dbName } = conn.connection;
    if (!dbName) throw new Error('Connected but database name is unknown');
    if (dbName === 'test') {
      throw new Error('Refusing to connect to default "test" database. Use car_auction instead.');
    }
    console.log(`MongoDB connected to DB: ${dbName}`);

    // Post-connect errors are transient (network blip, primary step-down). The driver
    // reconnects on its own; exiting here would turn each blip into downtime and
    // delay auction finalization until the process is restarted.
    mongoose.connection.on('error', (err) => {
      console.error('Mongo connection error (driver will retry)', err);
    });
    mongoose.connection.on('disconnected', () => {
      console.warn('MongoDB disconnected; waiting for the driver to reconnect');
    });
    mongoose.connection.on('reconnected', () => {
      console.log('MongoDB reconnected');
    });
  } catch (err) {
    console.error('Mongo connection error', err);
    process.exit(1);
  }
}

/**
 * Returns diagnostics about the connected database. Throws if the connection is not
 * active, then reports the database name, per-collection document counts, and counts
 * of users, categories, cars, and auctions, plus a `seeded` flag (true when at least
 * one category exists).
 * @returns {Promise<Object>} Diagnostics including dbName, collections, entity counts, and seeded.
 */
/**
 * getDbDiagnostics — ترجع تشخيصات عن قاعدة البيانات بعد الاتصال.
 * - ترمي خطأ إذا لم يكن الاتصال نشطاً (readyState !== 1).
 * - ترجع: اسم القاعدة، عدد المستندات في كل collection، وأعداد User/Category/Car/Auction.
 * - seeded = true إذا كان هناك تصنيف واحد على الأقل (يعني البيانات الأساسية موجودة).
 */
export async function getDbDiagnostics() {
  if (mongoose.connection.readyState !== 1) throw new Error('Database not connected');
  const dbName = mongoose.connection.name;
  const collections = await mongoose.connection.db.listCollections().toArray();
  const counts = {};
  for (const coll of collections) {
    counts[coll.name] = await mongoose.connection.db.collection(coll.name).countDocuments();
  }

  const users = await User.countDocuments();
  const categories = await Category.countDocuments();
  const cars = await Car.countDocuments();
  const auctions = await Auction.countDocuments();
  return {
    dbName,
    collections: counts,
    users,
    categories,
    cars,
    auctions,
    seeded: categories > 0,
  };
}

export default connectDb;

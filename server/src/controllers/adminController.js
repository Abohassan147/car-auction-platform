import createError from 'http-errors';
import mongoose from 'mongoose';
import { stripHtml } from '../utils/sanitize.js';

import Auction from '../models/Auction.js';
import Bid from '../models/Bid.js';
import Car from '../models/Car.js';
import Category from '../models/Category.js';
import User from '../models/User.js';
import AdminAuditLog from '../models/AdminAuditLog.js';
import ApiLog from '../models/ApiLog.js';
import { recordAdminAction } from '../services/audit.js';
import { refreshAuctionLifecycle } from '../services/auctionFinalization.js';
import { effectiveAuctionStatus } from '../services/auctionStatus.js';
import { loadSystemConfig, saveSystemConfig } from '../services/systemConfig.js';
import { ADMIN_LIST_LIMIT } from '../constants/adminPolicy.js';
import { ADMIN_USER_FIELDS, USER_REF_FIELDS, adminList, toAdminUser } from '../utils/presenters.js';
import { withCache } from '../utils/responseCache.js';
import { config as env } from '../config/env.js';

/**
 * Blocks a moderation action when the target is the acting admin or another
 * admin account. Without this an admin can lock themselves out of the system,
 * or two admins can suspend each other and leave the platform unmanaged.
 *
 * @param {Object} actor - The authenticated admin performing the action.
 * @param {Object} target - The user document being moderated.
 * @returns {void}
 * @throws {HttpError} 400 when moderating own account, 403 when the target is an admin.
 */
function ensureModeratable(actor, target) {
  if (String(actor?._id) === String(target._id)) {
    throw createError(400, 'You cannot change the role or status of your own account.');
  }
  if (target.role === 'admin') {
    throw createError(403, 'An administrator account cannot be moderated by another administrator.');
  }
}

/**
 * Records an admin action against the system configuration document.
 * @param {import('express').Request} req
 * @param {string} action
 * @param {object} config
 * @param {object} [metadata]
 */
function auditConfigChange(req, action, config, metadata) {
  return recordAdminAction({
    actorId: req.user?._id,
    action,
    targetType: 'SystemConfig',
    targetId: config._id.toString(),
    metadata,
    ip: req.ip,
  });
}

/**
 * Express handler (GET /api/admin/stats) that returns aggregated dashboard
 * metrics, including entity totals, live auction count, daily new visitors,
 * and the global auction pause flag. Results are cached for 15 seconds.
 */
export async function getStats(_req, res) {
  const stats = await withCache('admin:stats', 15 * 1000, async () => {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const now = new Date();
    // Use estimatedDocumentCount for total counts (faster, less accurate)
    // Use countDocuments for filtered queries (more accurate)
    const [cars, auctions, users, bids, categories, liveAuctions, newUsersToday, config] = await Promise.all([
      Car.estimatedDocumentCount().catch(() => Car.countDocuments()),
      Auction.estimatedDocumentCount().catch(() => Auction.countDocuments()),
      User.estimatedDocumentCount().catch(() => User.countDocuments()),
      Bid.estimatedDocumentCount().catch(() => Bid.countDocuments()),
      Category.estimatedDocumentCount().catch(() => Category.countDocuments()),
      Auction.countDocuments({ status: 'live', endsAt: { $gt: now } }),
      User.countDocuments({ createdAt: { $gte: startOfDay } }),
      loadSystemConfig(),
    ]);
    return {
      totals: { cars, auctions, users, bids, categories },
      liveAuctions,
      newUsersToday,
      auctionsPaused: config.auctionsPaused,
    };
  });
  res.json(stats);
}

/**
 * Express handler (GET /api/admin/users) that returns the newest accounts (capped
 * at ADMIN_LIST_LIMIT) in the admin presentation: identity, moderation state and
 * verification flags only. Responds with { items, total }.
 */
export async function listUsers(_req, res) {
  const [users, total] = await Promise.all([
    User.find({}).select(ADMIN_USER_FIELDS).sort({ createdAt: -1 }).limit(ADMIN_LIST_LIMIT).lean(),
    User.estimatedDocumentCount(),
  ]);
  res.json(adminList(users.map(toAdminUser), total));
}

/**
 * Express handler (PUT /api/admin/users/:id) that updates a user's editable fields
 * from the validated body (role, status, statusReason, name, phone), enforcing the
 * privilege guards. Records an audit entry and responds with the updated user.
 */
export async function updateUser(req, res) {
  const { id } = req.params;
  const { role, status, statusReason, name, phone } = req.body;
  const user = await User.findById(id);
  if (!user) throw createError(404, 'User not found');

  // Both guards run before any field is touched. Otherwise a single request
  // carrying { role: 'user', status: 'BANNED' } would demote the target first
  // and then pass the admin check against the already-lowered role.
  if (status && status !== user.status) ensureModeratable(req.user, user);
  if (role && role !== user.role) ensureModeratable(req.user, user);

  if (role) user.role = role;
  if (status) user.status = status;
  if (statusReason !== undefined) user.statusReason = stripHtml(statusReason);
  if (name) user.name = stripHtml(name);
  if (phone !== undefined && (phone || undefined) !== user.phone) {
    // A number typed by an admin was never confirmed by its owner, so it does not
    // count as verified (and it must not unlock phone login) until they verify it.
    user.phone = phone || undefined;
    user.isPhoneVerified = false;
  }

  await user.save();
  await recordAdminAction({
    actorId: req.user?._id,
    action: 'update_user',
    targetType: 'User',
    targetId: user._id.toString(),
    metadata: { role, status },
    ip: req.ip,
  });
  res.json(toAdminUser(user));
}

/**
 * Express handler (DELETE /api/admin/users/:id) that deletes a user after the
 * privilege guard, records an audit entry, and responds with `{ ok: true }`.
 */
export async function deleteUser(req, res) {
  const { id } = req.params;
  const user = await User.findById(id);
  if (!user) throw createError(404, 'User not found');
  // Deleting an admin is a stricter version of banning one, so it goes through
  // the same guard — otherwise the ban protection is trivially bypassed.
  ensureModeratable(req.user, user);
  await user.deleteOne();
  await recordAdminAction({
    actorId: req.user?._id,
    action: 'delete_user',
    targetType: 'User',
    targetId: id,
    ip: req.ip,
  });
  res.json({ ok: true });
}

/** What the admin auction table and the live-auctions report read per row. */
const ADMIN_AUCTION_FIELDS = 'carId status isSuspended suspensionReason startPrice currentPrice bidsCount startsAt endsAt createdAt';

/**
 * Express handler (GET /api/admin/auctions) that returns the newest auctions
 * (capped at ADMIN_LIST_LIMIT) with their car's identity and category. Responds
 * with { items, total }.
 * Read-only: `status` is the effective lifecycle status computed for the response
 * (the cron and the public reads persist transitions), and no media is re-signed,
 * because the admin table shows no pictures. The old version refreshed the
 * lifecycle, re-signed the media and hydrated every car image for all 200 rows on
 * each dashboard load.
 */
export async function listAuctionsAdmin(_req, res) {
  const now = Date.now();
  const [auctions, total] = await Promise.all([
    Auction.find({})
      .select(ADMIN_AUCTION_FIELDS)
      .populate({
        path: 'carId',
        select: 'make model year plateNumber categoryId createdBy',
        populate: { path: 'categoryId', select: 'name slug' },
      })
      .sort({ createdAt: -1 })
      .limit(ADMIN_LIST_LIMIT)
      .lean(),
    Auction.estimatedDocumentCount(),
  ]);
  const items = auctions.map((a) => ({ ...a, status: effectiveAuctionStatus(a, now) }));
  res.json(adminList(items, total));
}

/**
 * Express handler (POST /api/admin/auctions/:id/suspend) that suspends or resumes
 * an auction from the validated body { isSuspended, reason }: toggles the flag,
 * sanitizes the reason, and adjusts status (paused when suspended, restored to
 * upcoming/draft on resume). Records an audit entry and responds with the auction.
 */
export async function toggleAuctionSuspension(req, res) {
  const { isSuspended, reason } = req.body;
  const auction = await Auction.findById(req.params.id).populate('carId');
  if (!auction) throw createError(404, 'Auction not found');
  auction.isSuspended = isSuspended;
  auction.suspensionReason = isSuspended && reason ? stripHtml(reason) : undefined;
  if (auction.isSuspended) {
    auction.status = 'paused';
  } else if (auction.status === 'paused') {
    auction.status = auction.startsAt > new Date() ? 'upcoming' : 'draft';
    await refreshAuctionLifecycle(auction);
  }
  await auction.save();
  await recordAdminAction({
    actorId: req.user?._id,
    action: isSuspended ? 'suspend_auction' : 'resume_auction',
    targetType: 'Auction',
    targetId: auction._id.toString(),
    metadata: { reason },
    ip: req.ip,
  });
  res.json(auction);
}

/**
 * Sets the global auction pause flag, records the action and answers
 * `{ ok: true, auctionsPaused }`.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {boolean} paused
 */
async function setAuctionsPaused(req, res, paused) {
  const config = await loadSystemConfig();
  config.auctionsPaused = paused;
  config.updatedBy = req.user?._id;
  await saveSystemConfig(config);
  await auditConfigChange(req, paused ? 'pause_all_auctions' : 'resume_all_auctions', config);
  res.json({ ok: true, auctionsPaused: paused });
}

/** Express handler (POST /api/admin/auctions/pause-all): globally pauses auctions. */
export function pauseAllAuctions(req, res) {
  return setAuctionsPaused(req, res, true);
}

/** Express handler (POST /api/admin/auctions/resume-all): lifts the global pause. */
export function resumeAllAuctions(req, res) {
  return setAuctionsPaused(req, res, false);
}

/**
 * Express handler (GET /api/admin/logs/audit) that returns the newest audit entries
 * (capped at ADMIN_LIST_LIMIT) with the actor reduced to name/email/role.
 * Responds with { items, total }.
 */
export async function getAuditLogs(_req, res) {
  const [logs, total] = await Promise.all([
    AdminAuditLog.find({}).sort({ createdAt: -1 }).limit(ADMIN_LIST_LIMIT).populate('actorId', USER_REF_FIELDS).lean(),
    AdminAuditLog.estimatedDocumentCount(),
  ]);
  res.json(adminList(logs, total));
}

/**
 * Express handler (GET /api/admin/logs/api) that returns the newest outbound API log
 * entries (capped at ADMIN_LIST_LIMIT). Responds with { items, total }.
 */
export async function getApiLogs(_req, res) {
  const [logs, total] = await Promise.all([
    ApiLog.find({}).sort({ createdAt: -1 }).limit(ADMIN_LIST_LIMIT).lean(),
    ApiLog.estimatedDocumentCount(),
  ]);
  res.json(adminList(logs, total));
}

/**
 * Express handler (GET /api/admin/server-status) that reports the health of
 * core services. Every status is derived from a real signal: the Mongo connection
 * state, the global auction pause flag, and whether the email/SMS providers are
 * configured through environment variables.
 */
export async function getServerStatus(_req, res) {
  const config = await loadSystemConfig();
  const dbConnected = mongoose.connection.readyState === 1;
  const smsConfigured = Boolean(env.sms.accountSid && env.sms.authToken && env.sms.fromNumber);
  const services = [
    {
      key: 'database',
      name: 'Database',
      status: dbConnected ? 'healthy' : 'degraded',
      detail: dbConnected ? 'Connected' : 'Check Mongo connection',
    },
    {
      key: 'auctionEngine',
      name: 'Auction Engine',
      status: config.auctionsPaused ? 'paused' : 'running',
      detail: config.auctionsPaused ? 'Globally paused' : 'Cron + bid endpoints active',
    },
    {
      // Chat is persisted in Mongo, so it is only usable while the database is reachable.
      key: 'chat',
      name: 'Chat',
      status: dbConnected ? 'online' : 'degraded',
      detail: dbConnected ? 'Messages API reachable' : 'Unavailable while the database is down',
    },
    {
      key: 'email',
      name: 'Email',
      status: env.email.enabled ? 'online' : 'offline',
      detail: env.email.enabled ? `SendGrid, sending as ${env.email.fromEmail}` : 'SENDGRID_API_KEY not configured',
    },
    {
      key: 'sms',
      name: 'SMS',
      status: smsConfigured ? 'online' : 'offline',
      detail: smsConfigured ? `Twilio, sending from ${env.sms.fromNumber}` : 'Twilio credentials not configured',
    },
  ];
  res.json({
    services,
    auctionsPaused: config.auctionsPaused,
    maintenanceMode: config.maintenanceMode,
    checkedAt: new Date().toISOString(),
  });
}

/** Express handler (GET /api/admin/config): the current system configuration. */
export async function getSystemConfig(_req, res) {
  res.json(await loadSystemConfig());
}

/**
 * Express handler (PUT /api/admin/config) that updates the system configuration
 * from the validated body (auctionsPaused, maintenanceMode, settings merged into the
 * existing object). Records an audit entry and responds with the updated config.
 */
export async function updateSystemConfig(req, res) {
  const config = await loadSystemConfig();
  const { auctionsPaused, maintenanceMode, settings } = req.body;
  if (auctionsPaused !== undefined) config.auctionsPaused = auctionsPaused;
  if (maintenanceMode !== undefined) config.maintenanceMode = maintenanceMode;
  if (settings) config.settings = { ...(config.settings || {}), ...settings };
  config.updatedBy = req.user?._id;
  await saveSystemConfig(config);
  await auditConfigChange(req, 'update_system_config', config, req.body);
  res.json(config);
}

import createError from 'http-errors';
import mongoose from 'mongoose';

import Auction from '../models/Auction.js';
import Car from '../models/Car.js';
import Message from '../models/Message.js';
import User from '../models/User.js';
import { refreshAuctionLifecycle } from '../services/auctionFinalization.js';
import { isAuctionOver } from '../services/auctionStatus.js';
import { resolveProfilePictureUrl } from '../services/profilePicture.js';
import { withDbTiming } from '../utils/observability.js';
import { toObjectId } from '../utils/objectId.js';
import { stripHtml } from '../utils/sanitize.js';
import { toChatContact } from '../utils/presenters.js';
import { resolveAuctionParties } from '../services/auctionParties.js';

/** What a message carries about its sender/receiver. Never the whole user. */
const PARTICIPANT_FIELDS = 'name email';

/** The chat panel polls this endpoint; keep the most recent messages only. */
const MESSAGE_LIST_LIMIT = 500;

/**
 * Authorizes a user to participate in an auction's post-auction chat, ensuring the
 * auction has ended and the user is either the seller or the winner.
 * @param {import('express').Request} req - Request used for DB timing instrumentation.
 * @param {*} userId - The id of the user requesting chat access.
 * @param {*} auctionId - The id of the auction whose chat is being accessed.
 * @returns {Promise<{sellerId: *, winnerId: *}>} The resolved seller and winner ids.
 * @throws {HttpError} 404 if the auction is missing, 403 if the auction has not ended
 *   or the user is neither seller nor winner.
 */
async function canAccessAuctionChat(req, userId, auctionId) {
  const auction = await withDbTiming(req, 'auction.chat', () =>
    Auction.findById(auctionId).populate({ path: 'carId', select: 'createdBy' })
  );
  if (!auction) throw createError(404, 'Auction not found for messages');
  await refreshAuctionLifecycle(auction);
  if (!isAuctionOver(auction)) throw createError(403, 'Chat available only after auction ends');

  const { sellerId, winnerId } = await resolveAuctionParties(auction, {
    run: (label, fn) => withDbTiming(req, `chat.${label}`, fn),
  });

  if (sellerId && String(sellerId) === String(userId)) return { sellerId, winnerId };
  if (winnerId && String(winnerId) === String(userId)) return { sellerId, winnerId };

  throw createError(403, 'Only the auction winner or seller can chat after the auction ends');
}

/**
 * Resolves the auction a new message belongs to from the identifiers the client may
 * send (auctionId, context, or a carId whose value is really an auction id).
 * Every id is validated as an ObjectId before it reaches findById: a raw body value
 * such as { "$ne": null } would otherwise be cast into a query operator.
 * @param {import('express').Request} req
 * @param {{carId?: *, auctionId?: *, context?: *}} ids
 * @returns {Promise<{auction: object|null, car: object|null}>}
 */
async function resolveMessageAuction(req, { carId, auctionId, context }) {
  // The client often sends the same id under two names (context = auctionId); each
  // distinct id is looked up once.
  const seen = new Set();
  const candidates = [
    toObjectId(auctionId, 'Invalid auction id'),
    toObjectId(context, 'Invalid context id'),
    toObjectId(carId, 'Invalid car id'),
  ].filter((id) => id && !seen.has(String(id)) && seen.add(String(id)));
  for (const id of candidates) {
    const auction = await withDbTiming(req, 'auction.context', () =>
      Auction.findById(id).populate({ path: 'carId', select: 'createdBy' })
    );
    if (auction) return { auction, car: auction.carId };
  }
  const carObjectId = toObjectId(carId, 'Invalid car id');
  if (carObjectId) {
    const car = await withDbTiming(req, 'car.context', () => Car.findById(carObjectId).select('createdBy'));
    if (car) return { auction: null, car };
  }
  throw createError(400, 'Message context is required');
}

/**
 * Determines the auction id that gates buyer/seller messaging from the supplied query
 * parameters, falling back to verifying that a candidate context id refers to an auction.
 * @param {{carId?: *, auctionId?: *, context?: *}} params - The query identifiers.
 * @returns {Promise<import('mongoose').Types.ObjectId>} The gating auction id.
 * @throws {HttpError} 400 on a malformed id, 403 when no auction can be resolved.
 */
async function resolveGateAuctionId({ carId, auctionId, context }) {
  let gateAuctionId = auctionId || context || null;
  const ctxId = context || auctionId || carId;
  if (!gateAuctionId && ctxId && mongoose.Types.ObjectId.isValid(String(ctxId))) {
    const exists = await Auction.exists({ _id: ctxId });
    if (exists) gateAuctionId = ctxId;
  }
  if (!gateAuctionId) throw createError(403, 'Buyer/seller messaging requires a finished auction.');
  // Validate before the access check hits the database, so a malformed id is a
  // clean 400 rather than a Mongoose CastError surfacing as a 500.
  return toObjectId(gateAuctionId, 'Invalid auction id');
}

/**
 * Express handler (GET /messages) that lists chat messages for the authenticated user
 * within a finished auction. Reads carId, auctionId, context, and withUserId from
 * req.query, enforces post-auction chat access, optionally filters to a peer, and
 * responds with { items } sorted chronologically.
 */
export async function listMessages(req, res) {
  const { carId, auctionId, context, withUserId } = req.query;
  const userId = req.user._id;

  const gateObjectId = await resolveGateAuctionId({ carId, auctionId, context });
  await canAccessAuctionChat(req, userId, gateObjectId);

  const filter = { auctionId: gateObjectId };
  if (withUserId) {
    if (!mongoose.Types.ObjectId.isValid(withUserId)) throw createError(400, 'Invalid peer id');
    const peerId = new mongoose.Types.ObjectId(withUserId);
    filter.$or = [
      { senderId: userId, receiverId: peerId },
      { senderId: peerId, receiverId: userId },
    ];
  } else {
    filter.$or = [{ senderId: userId }, { receiverId: userId }];
  }

  const messages = await withDbTiming(req, 'message.list', () =>
    Message.find(filter)
      .select('text createdAt senderId receiverId carId auctionId')
      .sort({ createdAt: -1 })
      .limit(MESSAGE_LIST_LIMIT)
      .populate({ path: 'senderId', select: PARTICIPANT_FIELDS })
      .populate({ path: 'receiverId', select: PARTICIPANT_FIELDS })
      .lean()
  );
  messages.reverse();
  res.json({ items: messages });
}

/**
 * Express handler (POST /messages) that creates a chat message between the auction
 * seller and winner after an auction ends. Reads text, carId, auctionId, and context
 * from the validated body, checks chat access, determines the receiver, sanitizes the
 * text, and responds 201 with the created message (participants as name/email).
 */
export async function createMessage(req, res) {
  const { text, carId, auctionId, context } = req.body;
  const senderId = req.user._id;

  const { auction, car } = await resolveMessageAuction(req, { carId, auctionId, context });
  if (!auction) throw createError(403, 'Buyer/seller chat is only available after an auction ends.');

  const { sellerId, winnerId } = await canAccessAuctionChat(req, senderId, auction._id);
  const receiverId = String(senderId) === String(sellerId) ? winnerId : sellerId;
  if (!receiverId) throw createError(400, 'Unable to determine receiver for this message');

  const message = await Message.create({
    senderId,
    receiverId,
    carId: car?._id,
    auctionId: auction._id,
    text: stripHtml(text),
  });

  const populated = await message.populate([
    { path: 'senderId', select: PARTICIPANT_FIELDS },
    { path: 'receiverId', select: PARTICIPANT_FIELDS },
  ]);
  res.status(201).json(populated);
}

/**
 * Express handler (GET /messages/threads) that lists the authenticated user's chat
 * threads for a finished auction, grouped by the other participant with last-message
 * details and counts. Responds with { items }.
 */
export async function listThreads(req, res) {
  const { carId, auctionId, context } = req.query;
  if (!(context || auctionId || carId)) throw createError(400, 'Context id is required');
  const userId = req.user._id;

  const gateObjectId = await resolveGateAuctionId({ carId, auctionId, context });
  await canAccessAuctionChat(req, userId, gateObjectId);

  const threads = await withDbTiming(req, 'message.threads', () =>
    Message.aggregate([
      { $match: { auctionId: gateObjectId, $or: [{ senderId: userId }, { receiverId: userId }] } },
      { $sort: { createdAt: 1 } },
      {
        $addFields: {
          otherUserId: { $cond: [{ $eq: ['$senderId', userId] }, '$receiverId', '$senderId'] },
        },
      },
      {
        $group: {
          _id: '$otherUserId',
          lastMessageAt: { $last: '$createdAt' },
          lastMessageText: { $last: '$text' },
          lastSenderId: { $last: '$senderId' },
          count: { $sum: 1 },
        },
      },
      { $sort: { lastMessageAt: -1 } },
      { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
      { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          _id: 1,
          lastMessageAt: 1,
          lastMessageText: 1,
          lastSenderId: 1,
          count: 1,
          user: { _id: '$user._id', name: '$user.name', email: '$user.email' },
        },
      },
    ])
  );

  res.json({ items: threads });
}

/**
 * Express handler (GET /messages/contact) that returns the counterpart contact for a
 * finished auction chat: verifies chat access, selects the seller or winner as the
 * target, refreshes the profile picture URL, and responds with { role, contact }.
 */
export async function getChatContact(req, res) {
  const { auctionId } = req.query;
  if (!auctionId) throw createError(400, 'Auction id is required');
  const userId = req.user._id;

  const { sellerId, winnerId } = await canAccessAuctionChat(req, userId, toObjectId(auctionId, 'Invalid auction id'));
  const isSeller = sellerId && String(sellerId) === String(userId);
  const role = isSeller ? 'seller' : 'winner';
  const targetId = isSeller ? winnerId : sellerId;
  if (!targetId) return res.json({ role, contact: null });

  const contact = await withDbTiming(req, 'user.contact', () =>
    User.findById(targetId).select('name email phone isPhoneVerified profilePicture').lean()
  );
  if (!contact) return res.json({ role, contact: null });

  const profilePictureUrl = await resolveProfilePictureUrl(contact);
  return res.json({ role, contact: toChatContact(contact, profilePictureUrl) });
}

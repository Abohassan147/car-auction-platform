import createError from 'http-errors';

import { generateSignedUrl, isCdnConfigured } from '../services/cdn.js';
import ServiceTicket from '../models/ServiceTicket.js';
import TicketMessage from '../models/TicketMessage.js';
import Auction from '../models/Auction.js';
import Car from '../models/Car.js';
import { recordAdminAction } from '../services/audit.js';
import { isAdmin } from '../middlewares/ownership.js';
import { OWNER_AUCTION_SELF_CANCEL_WINDOW_MS } from '../constants/auctionPolicy.js';
import { ADMIN_LIST_LIMIT } from '../constants/adminPolicy.js';
import {
  AUCTION_CANCELLING_TICKET_TYPES,
  OWNER_ONLY_TICKET_TYPES,
  TICKET_ACTIVE_STATUSES,
  TICKET_CLOSED_STATUSES,
} from '../constants/enums.js';
import { getPagination, paginate } from '../utils/pagination.js';
import { toObjectId } from '../utils/objectId.js';
import { toPlainText } from '../utils/sanitize.js';
import { adminList, USER_REF_FIELDS } from '../utils/presenters.js';
import { resolveAuctionParties } from '../services/auctionParties.js';
import { isAuctionOver } from '../services/auctionStatus.js';

const ATTACHMENT_KEY_REGEX = /^ticket-attachments\/[A-Za-z0-9_-]{1,80}$/;
const MAX_ATTACHMENTS = 5;

/** What a ticket carries when it is returned on its own (user view). */
const TICKET_REFS = ['auctionId', 'carId'];
/** What a ticket carries in the admin views: the user refs stripped to name/email/role. */
const ADMIN_TICKET_REFS = [
  { path: 'userId', select: USER_REF_FIELDS },
  { path: 'resolvedBy', select: USER_REF_FIELDS },
  { path: 'lastMessageBy', select: USER_REF_FIELDS },
  'auctionId',
  'carId',
];

/**
 * Asserts that the ticket exists and is owned by the given user.
 * @param {*} ticket - The ticket document to verify.
 * @param {{_id: *}} user - The user expected to own the ticket.
 * @returns {void}
 * @throws {HttpError} 404 when the ticket is missing, 403 when the user is not the owner.
 */
function assertTicketOwner(ticket, user) {
  if (!ticket) throw createError(404, 'Ticket not found');
  if (!user || String(ticket.userId) !== String(user._id)) {
    throw createError(403, 'You can only view your own tickets');
  }
}

/**
 * Loads a ticket by route id with the given populates, or 404.
 * @param {string} rawId
 * @param {Array} refs - Populate spec.
 * @returns {Promise<import('mongoose').Document>}
 */
async function loadTicket(rawId, refs) {
  const ticket = await ServiceTicket.findById(toObjectId(rawId, 'Invalid ticket id')).populate(refs);
  if (!ticket) throw createError(404, 'Ticket not found');
  return ticket;
}

/**
 * Validates the attachment references sent with a new ticket. Only object keys under the
 * ticket-attachments prefix are accepted; signed URLs, data URIs, or foreign hosts are rejected.
 * @param {unknown} raw - `attachments` from the request body.
 * @returns {string[]} Unique, validated object keys.
 * @throws {HttpError} 400 on malformed input or too many attachments.
 */
function parseAttachmentKeys(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw createError(400, 'attachments must be an array');
  if (raw.length > MAX_ATTACHMENTS) throw createError(400, `At most ${MAX_ATTACHMENTS} attachments are allowed`);
  const keys = [];
  for (const item of raw) {
    const key = typeof item === 'string' ? item.trim() : item?.key;
    if (typeof key !== 'string' || !ATTACHMENT_KEY_REGEX.test(key)) {
      throw createError(400, 'Invalid attachment reference');
    }
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

/**
 * Converts a ticket document into a plain object whose `attachments` carry fresh signed
 * URLs. Keys stay in the payload so the client can echo them back if needed.
 * @param {import('mongoose').Document|Object|null} ticket - Ticket document or plain object.
 * @returns {Promise<Object|null>} The ticket with `attachments: [{ key, url, expiresAt }]`.
 */
async function withSignedAttachments(ticket) {
  if (!ticket) return ticket;
  const plain = typeof ticket.toObject === 'function' ? ticket.toObject() : { ...ticket };
  const keys = Array.isArray(plain.attachments) ? plain.attachments : [];
  const cdnReady = isCdnConfigured();
  plain.attachments = await Promise.all(
    keys.map(async (key) => {
      if (!cdnReady) return { key, url: null, expiresAt: null };
      try {
        const signed = await generateSignedUrl(key);
        return { key, url: signed.url, expiresAt: signed.expiresAt };
      } catch (err) {
        console.error('[tickets] Failed to sign attachment', { key, message: err?.message });
        return { key, url: null, expiresAt: null };
      }
    })
  );
  return plain;
}

/**
 * Sanitizes and appends a message to a ticket, updating the ticket's last-message
 * metadata and auto-progressing its status for active conversations.
 * @param {Object} params - The message parameters.
 * @param {*} params.ticket - The ticket document to append to and save.
 * @param {*} params.senderId - The id of the message author.
 * @param {string} params.body - The raw message body (sanitized before storage).
 * @param {boolean} [params.internal=false] - Whether the message is an internal note.
 * @param {boolean} [params.fromUser=false] - Whether the message comes from the ticket owner.
 * @returns {Promise<*>} The created TicketMessage populated with sender details.
 * @throws {HttpError} 400 when the sanitized body is empty.
 */
async function appendMessage({ ticket, senderId, body, internal = false, fromUser = false }) {
  const trimmed = toPlainText(body);
  if (!trimmed) throw createError(400, 'Message is required');

  const message = await TicketMessage.create({
    ticketId: ticket._id,
    senderId,
    body: trimmed,
    internal,
  });

  ticket.lastMessageAt = message.createdAt;
  ticket.lastMessageBy = senderId;
  ticket.lastMessageSnippet = trimmed.slice(0, 280);
  ticket.lastMessageInternal = internal;

  // Auto-progress status for active conversations
  if (fromUser && ticket.status === 'waiting_for_user') {
    ticket.status = 'in_review';
  } else if (!fromUser && ticket.status === 'open') {
    ticket.status = 'in_review';
  }

  await ticket.save();
  return message.populate('senderId', USER_REF_FIELDS);
}

/**
 * Loads the auction and car a new ticket refers to (either may be absent).
 * @param {{auctionId?: string, carId?: string}} body
 * @returns {Promise<{auction: object|null, car: object|null}>}
 */
async function loadTicketSubjects({ auctionId, carId }) {
  let auction = null;
  let car = null;
  if (auctionId) {
    auction = await Auction.findById(toObjectId(auctionId, 'Invalid auction id')).populate('carId');
    if (!auction) throw createError(404, 'Auction not found');
  }
  if (carId) {
    car = await Car.findById(toObjectId(carId, 'Invalid car id'));
    if (!car) throw createError(404, 'Car not found');
  }
  return { auction, car };
}

/**
 * Rules for a no-completion report: the auction must be over, the reporter must be
 * its seller or winner, and only one such report per reporter and auction.
 * @param {object} auction - Populated auction.
 * @param {*} reporterId
 * @returns {Promise<{targetUserId: *}>} The counterparty being reported.
 */
async function resolveNoCompletionTarget(auction, reporterId) {
  if (!auction) throw createError(400, 'Auction is required');
  if (!isAuctionOver(auction)) throw createError(400, 'Auction must be ended to report no completion');
  const { sellerId, winnerId } = await resolveAuctionParties(auction);
  if (!winnerId || !sellerId) throw createError(400, 'Auction has no verified winner and seller');

  const isSeller = String(sellerId) === String(reporterId);
  const isWinner = String(winnerId) === String(reporterId);
  if (!isSeller && !isWinner) throw createError(403, 'Only the winner or seller can report no completion');

  const existing = await ServiceTicket.exists({ userId: reporterId, auctionId: auction._id, type: 'no_completion_of_deal' });
  if (existing) throw createError(409, 'You already reported this auction for no completion');

  return { targetUserId: isSeller ? winnerId : sellerId };
}

/**
 * Rules for every other ticket type: owner-only types must come from the car's
 * seller (and an auction stop inside the self-cancel window needs no ticket),
 * corrections tied to a car must come from its owner, and a user may have only one
 * active ticket of a type per auction.
 * @param {{type: string, auction: object|null, car: object|null, user: object}} params
 * @returns {Promise<void>}
 */
async function assertStandardTicketAllowed({ type, auction, car, user }) {
  if (OWNER_ONLY_TICKET_TYPES.includes(type)) {
    const ownerId = auction?.carId?.createdBy || car?.createdBy;
    if (!ownerId || String(ownerId) !== String(user._id)) {
      throw createError(403, 'Only the owner can request this action');
    }
    if (type === 'request_auction_stop') {
      if (!auction) throw createError(400, 'Auction is required');
      const withinWindow = Date.now() - new Date(auction.createdAt).getTime() <= OWNER_AUCTION_SELF_CANCEL_WINDOW_MS;
      if (withinWindow && !isAdmin(user)) {
        throw createError(400, 'Cancellation still allowed directly; no ticket needed');
      }
    }
  } else if (type === 'incorrect_car_details' && car && String(car.createdBy) !== String(user._id)) {
    throw createError(403, 'Only the owner can request corrections for this car');
  }

  const existing = await ServiceTicket.exists({
    userId: user._id,
    auctionId: auction?._id || null,
    type,
    status: { $in: TICKET_ACTIVE_STATUSES },
  });
  if (existing) throw createError(409, 'You already have an active ticket of this type for this auction');
}

/**
 * Express handler (POST /tickets, and POST /auctions/:id/reports/no-completion) that
 * creates a service ticket for the authenticated user from the validated body
 * (auctionId, carId, reason, type, attachments). The rules per type live in
 * resolveNoCompletionTarget and assertStandardTicketAllowed. Creates the ticket with
 * its initial message and responds 201 with the ticket.
 */
export async function createTicket(req, res) {
  const { auctionId, carId, reason, type, attachments } = req.body;
  const attachmentKeys = parseAttachmentKeys(attachments);
  const sanitizedReason = toPlainText(reason);
  if (!sanitizedReason) throw createError(400, 'reason is required');
  const { auction, car } = await loadTicketSubjects({ auctionId, carId });

  if (isAuctionOver(auction) && type !== 'no_completion_of_deal') {
    throw createError(403, 'Only no completion reports are allowed for ended auctions');
  }

  let targetUserId;
  if (type === 'no_completion_of_deal') {
    ({ targetUserId } = await resolveNoCompletionTarget(auction, req.user._id));
  } else {
    await assertStandardTicketAllowed({ type, auction, car, user: req.user });
  }

  const ticket = await ServiceTicket.create({
    userId: req.user._id,
    targetUserId,
    auctionId: auction?._id || null,
    carId: auction?.carId?._id || car?._id || null,
    reason: sanitizedReason,
    attachments: attachmentKeys,
    type,
    status: 'open',
  });
  await appendMessage({ ticket, senderId: req.user._id, body: sanitizedReason, fromUser: true });
  res.status(201).json(await withSignedAttachments(ticket));
}

/**
 * Express handler (GET /tickets/me) that lists the authenticated user's own tickets
 * with pagination. Responds with { items, total, page, pages }.
 */
export async function listMyTickets(req, res) {
  const { limit, skip, page } = getPagination(req.query);
  const [tickets, total] = await Promise.all([
    ServiceTicket.find({ userId: req.user._id })
      .sort({ lastMessageAt: -1, updatedAt: -1 })
      .populate(TICKET_REFS)
      .skip(skip)
      .limit(limit),
    ServiceTicket.countDocuments({ userId: req.user._id }),
  ]);
  res.json(paginate(tickets, total, { page, limit }));
}

/**
 * Express handler (GET /tickets/:id) that returns a single ticket owned by the
 * authenticated user along with its non-internal messages as { ticket, messages }.
 */
export async function getTicket(req, res) {
  const ticket = await loadTicket(req.params.id, TICKET_REFS);
  assertTicketOwner(ticket, req.user);

  const messages = await TicketMessage.find({ ticketId: ticket._id, internal: { $ne: true } })
    .sort({ createdAt: 1 })
    .populate('senderId', USER_REF_FIELDS);

  res.json({ ticket: await withSignedAttachments(ticket), messages });
}

/**
 * Express handler (POST /tickets/:id/reply) that lets the ticket owner add a reply.
 * Rejects closed tickets, appends the validated message, and responds 201 with
 * { message, ticket } (the ticket carries the same refs as getTicket).
 */
export async function replyToTicket(req, res) {
  const ticket = await loadTicket(req.params.id, TICKET_REFS);
  assertTicketOwner(ticket, req.user);
  if (TICKET_CLOSED_STATUSES.includes(ticket.status)) {
    throw createError(400, 'This ticket is closed');
  }

  const message = await appendMessage({
    ticket,
    senderId: req.user._id,
    body: req.body.message,
    fromUser: true,
  });

  res.status(201).json({ message, ticket: await withSignedAttachments(ticket) });
}

/**
 * Express handler (GET /admin/tickets) that lists the newest tickets for staff with
 * their denormalized last message (written by appendMessage), so no aggregation over
 * every thread is needed. Responds with { items, total }.
 */
export async function adminListTickets(_req, res) {
  const [tickets, total] = await Promise.all([
    ServiceTicket.find({})
      .sort({ lastMessageAt: -1, updatedAt: -1 })
      .limit(ADMIN_LIST_LIMIT)
      .populate(ADMIN_TICKET_REFS)
      .lean(),
    ServiceTicket.countDocuments({}),
  ]);

  const items = tickets.map((t) => ({
    ...t,
    lastMessage: t.lastMessageAt
      ? { createdAt: t.lastMessageAt, body: t.lastMessageSnippet || '', internal: t.lastMessageInternal === true, by: t.lastMessageBy || null }
      : null,
  }));

  res.json(adminList(items, total));
}

/**
 * Express handler (GET /admin/tickets/:id) that returns a single ticket for staff
 * along with all of its messages (including internal notes) as { ticket, messages }.
 */
export async function adminGetTicket(req, res) {
  const ticket = await loadTicket(req.params.id, ADMIN_TICKET_REFS);
  const messages = await TicketMessage.find({ ticketId: ticket._id })
    .sort({ createdAt: 1 })
    .populate('senderId', USER_REF_FIELDS);

  res.json({ ticket: await withSignedAttachments(ticket), messages });
}

/**
 * Express handler (POST /admin/tickets/:id/reply) that lets staff reply to a ticket
 * and/or add an internal note. Appends the provided entries, records an admin audit
 * action, and responds 201 with { messages, ticket }.
 */
export async function adminReplyToTicket(req, res) {
  const message = req.body.message?.trim();
  const internalNote = req.body.internalNote?.trim();
  if (!message && !internalNote) throw createError(400, 'Message or internal note is required');

  const ticket = await loadTicket(req.params.id, ADMIN_TICKET_REFS);

  const created = [];
  if (message) {
    created.push(await appendMessage({ ticket, senderId: req.user._id, body: message, internal: false }));
  }
  if (internalNote) {
    created.push(await appendMessage({ ticket, senderId: req.user._id, body: internalNote, internal: true }));
  }

  await recordAdminAction({
    actorId: req.user._id,
    action: 'reply_service_ticket',
    targetType: 'ServiceTicket',
    targetId: ticket._id.toString(),
    metadata: { hasReply: Boolean(message), hasInternalNote: Boolean(internalNote) },
    ip: req.ip,
  });

  res.status(201).json({ messages: created, ticket: await withSignedAttachments(ticket) });
}

/**
 * Express handler (PATCH /admin/tickets/:id/status) that lets staff change a ticket's
 * status. Normalizes 'approved' to 'resolved', applies side effects on resolution
 * (cancelling the auction, marking failed deals, deleting the car), records an audit
 * action, and responds with the updated ticket.
 */
export async function updateTicketStatus(req, res) {
  const status = req.body.status === 'approved' ? 'resolved' : req.body.status;
  const { resolutionNote } = req.body;

  const ticket = await loadTicket(req.params.id, ADMIN_TICKET_REFS);

  ticket.status = status;
  if (typeof resolutionNote === 'string') ticket.resolutionNote = toPlainText(resolutionNote);
  ticket.resolvedBy = ['resolved', 'rejected'].includes(status) ? req.user._id : undefined;

  if (status === 'resolved') {
    // Destructive side effects are strictly gated by ticket type. Resolving an
    // informational ticket (incorrect_car_details, fraud_or_scam, other) must
    // never cancel the linked auction or delete the linked car.
    if (ticket.auctionId && AUCTION_CANCELLING_TICKET_TYPES.includes(ticket.type)) {
      if (ticket.type === 'no_completion_of_deal') ticket.auctionId.dealStatus = 'failed';
      ticket.auctionId.status = 'cancelled';
      await ticket.auctionId.save();
    }
    if (ticket.carId && ticket.type === 'request_car_removal') {
      await ticket.carId.deleteOne();
    }
  }

  // A status change is not a message: lastMessage* stay with the real last message
  // (the list would otherwise show the old text under a fresh "last reply" time).
  await ticket.save();

  await recordAdminAction({
    actorId: req.user._id,
    action: 'update_ticket_status',
    targetType: 'ServiceTicket',
    targetId: ticket._id.toString(),
    metadata: { status, resolutionNote },
    ip: req.ip,
  });

  res.json(await withSignedAttachments(ticket));
}

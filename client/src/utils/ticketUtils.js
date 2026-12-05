/**
 * Ticket labels and options, localized through the i18next `t` function.
 */

/** Ticket states that end the conversation; mirrors the server enum. */
export const TICKET_CLOSED_STATUSES = ['resolved', 'rejected', 'approved'];

/**
 * Localized labels for every ticket type.
 * @param {Function} t
 * @returns {Record<string, string>}
 */
export function getTicketTypeLabels(t) {
  return {
    incorrect_car_details: t('tickets.incorrectCarDetails'),
    fraud_or_scam: t('tickets.fraudOrScam'),
    request_auction_stop: t('tickets.requestAuctionStop'),
    request_car_removal: t('tickets.requestCarRemoval'),
    no_completion_of_deal: t('tickets.noCompletionOfDeal'),
    other: t('tickets.other'),
  };
}

/**
 * Localized labels for every ticket status. 'approved' is the legacy spelling of
 * resolved and shares its label.
 * @param {Function} t
 * @returns {Record<string, string>}
 */
export function getTicketStatusLabels(t) {
  return {
    open: t('tickets.open'),
    in_review: t('tickets.inReview'),
    waiting_for_user: t('tickets.waitingForUser'),
    resolved: t('tickets.resolved'),
    rejected: t('tickets.rejected'),
    approved: t('tickets.resolved'),
  };
}

/**
 * Status options an admin may set, as {value, label}.
 * @param {Function} t
 * @returns {Array<{value: string, label: string}>}
 */
export function getTicketStatusOptions(t) {
  const labels = getTicketStatusLabels(t);
  return ['open', 'in_review', 'waiting_for_user', 'resolved', 'rejected'].map((value) => ({ value, label: labels[value] }));
}

/**
 * Localized label for a ticket type code.
 * @param {string} type
 * @param {Function} t
 * @returns {string}
 */
export function formatTicketType(type, t) {
  return getTicketTypeLabels(t)[type] || type;
}

/**
 * Localized label for a ticket status code.
 * @param {string} status
 * @param {Function} t
 * @returns {string}
 */
export function formatTicketStatus(status, t) {
  return getTicketStatusLabels(t)[status] || status;
}

/**
 * True when the ticket no longer accepts replies.
 * @param {{status?: string}|null} ticket
 * @returns {boolean}
 */
export function isTicketClosed(ticket) {
  return Boolean(ticket) && TICKET_CLOSED_STATUSES.includes(ticket.status);
}

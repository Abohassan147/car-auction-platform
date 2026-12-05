/**
 * The parts of live updates that need no server: what each recorded event tells whom,
 * the viewer count across instances, and the timing rule of the lifecycle job.
 */
import type { IncomingMessage } from 'node:http';
import { describe, expect, test } from 'vitest';
import { pauseBeforeNextRun } from '../src/jobs/scheduler.ts';
import { bidderTag } from '../src/modules/auctions/present.ts';
import { LIST_ROOM, auctionRoom, toMessages, userRoom, type RealtimeMessage } from '../src/realtime/events.ts';
import { chunkMessages } from '../src/realtime/outboxPublisher.ts';
import { createPresence, type PresenceAnnouncement } from '../src/realtime/presence.ts';
import { clientAddress } from '../src/realtime/sockets.ts';

const SECRET = 'test-secret-test-secret-test-secret-0123';
const AUCTION = '11111111-1111-4111-8111-111111111111';
const SELLER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ALICE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BOB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PEOPLE = [SELLER, ALICE, BOB];

const to = (messages: RealtimeMessage[], room: string) => messages.filter((message) => message.room === room);
const isPublic = (message: RealtimeMessage) => !message.room.startsWith('user:');

/** No account id may appear in anything sent to a public room. */
function expectNoAccountIds(messages: RealtimeMessage[]) {
  const text = JSON.stringify(messages.filter(isPublic));
  for (const person of PEOPLE) expect(text).not.toContain(person);
}

const bidRow = (id: string, userId: string, amountAgorot: number, source = 'manual') => ({
  id,
  userId,
  amountAgorot,
  source,
  createdAt: '2026-11-16T10:00:00.000Z',
});

describe('what a recorded event tells whom', () => {
  test('a bid: the price and the labelled bids go to the auction, the standing to the people involved', () => {
    const messages = toMessages(
      'bid.placed',
      {
        auctionId: AUCTION,
        bidId: 'b2',
        bidderUserId: BOB,
        previousBidderUserId: ALICE,
        leaderUserId: ALICE,
        amountAgorot: 153_000,
        bidsCount: 3,
        automaticBids: 1,
        bids: [bidRow('b2', BOB, 150_000), bidRow('b3', ALICE, 153_000, 'proxy')],
        reserveMet: true,
        buyNowPrice: 5000,
        endsAt: '2026-11-16T11:00:00.000Z',
        extended: true,
      },
      SECRET
    );

    expect(to(messages, auctionRoom(AUCTION))).toEqual([
      {
        room: auctionRoom(AUCTION),
        event: 'auction:bid',
        data: {
          auctionId: AUCTION,
          currentPrice: 1530,
          bidsCount: 3,
          endsAt: '2026-11-16T11:00:00.000Z',
          extended: true,
          reserveMet: true,
          buyNowPrice: 5000,
          bids: [
            {
              _id: 'b2',
              id: 'b2',
              amount: 1500,
              createdAt: '2026-11-16T10:00:00.000Z',
              automatic: false,
              bidderTag: bidderTag(SECRET, AUCTION, BOB),
            },
            {
              _id: 'b3',
              id: 'b3',
              amount: 1530,
              createdAt: '2026-11-16T10:00:00.000Z',
              automatic: true,
              bidderTag: bidderTag(SECRET, AUCTION, ALICE),
            },
          ],
        },
      },
    ]);
    expect(to(messages, LIST_ROOM)).toEqual([
      {
        room: LIST_ROOM,
        event: 'list:update',
        data: { auctionId: AUCTION, currentPrice: 1530, bidsCount: 3, endsAt: '2026-11-16T11:00:00.000Z' },
      },
    ]);
    expect(to(messages, userRoom(ALICE))).toEqual([
      { room: userRoom(ALICE), event: 'me:activity', data: { auctionId: AUCTION, kind: 'leading' } },
    ]);
    expect(to(messages, userRoom(BOB))).toEqual([
      { room: userRoom(BOB), event: 'me:activity', data: { auctionId: AUCTION, kind: 'outbid' } },
    ]);
    expect(messages).toHaveLength(4);
    expectNoAccountIds(messages);
  });

  test('a first bid tells only the bidder, once', () => {
    const messages = toMessages(
      'bid.placed',
      {
        auctionId: AUCTION,
        bidderUserId: BOB,
        previousBidderUserId: null,
        leaderUserId: BOB,
        amountAgorot: 102_000,
        bidsCount: 1,
        endsAt: '2026-11-16T11:00:00.000Z',
      },
      SECRET
    );
    expect(messages.filter((message) => !isPublic(message))).toEqual([
      { room: userRoom(BOB), event: 'me:activity', data: { auctionId: AUCTION, kind: 'leading' } },
    ]);
    // An event recorded before the bids were part of it still produces a valid message.
    expect(to(messages, auctionRoom(AUCTION))[0]!.data).toMatchObject({ bids: [], extended: false });
    expect(to(messages, auctionRoom(AUCTION))[0]!.data).not.toHaveProperty('buyNowPrice');
  });

  test('a sale: the outcome is public, who won is not', () => {
    const messages = toMessages(
      'auction.closed',
      {
        auctionId: AUCTION,
        status: 'sold',
        winnerUserId: BOB,
        sellerUserId: SELLER,
        finalPriceAgorot: 150_000,
        reserveMet: true,
        bidsCount: 4,
        endsAt: '2026-11-16T11:00:00.000Z',
      },
      SECRET
    );
    expect(to(messages, auctionRoom(AUCTION))[0]).toMatchObject({
      event: 'auction:state',
      data: {
        auctionId: AUCTION,
        status: 'sold',
        hasWinner: true,
        currentPrice: 1500,
        bidsCount: 4,
        buyNowPrice: null,
      },
    });
    expect(to(messages, LIST_ROOM)[0]).toMatchObject({
      event: 'list:update',
      data: { status: 'sold', currentPrice: 1500 },
    });
    expect(to(messages, userRoom(BOB))[0]!.data).toEqual({ auctionId: AUCTION, kind: 'won' });
    expect(to(messages, userRoom(SELLER))[0]!.data).toEqual({ auctionId: AUCTION, kind: 'sold' });
    expectNoAccountIds(messages);
  });

  test('an auction that ends unsold says so, with no price', () => {
    const messages = toMessages(
      'auction.closed',
      {
        auctionId: AUCTION,
        status: 'ended',
        winnerUserId: null,
        sellerUserId: SELLER,
        finalPriceAgorot: null,
        reserveMet: false,
        bidsCount: 2,
      },
      SECRET
    );
    const [state] = to(messages, auctionRoom(AUCTION));
    expect(state!.data).toMatchObject({ status: 'ended', hasWinner: false, reserveMet: false });
    expect(state!.data).not.toHaveProperty('currentPrice');
    expect(to(messages, userRoom(SELLER))[0]!.data).toEqual({ auctionId: AUCTION, kind: 'unsold' });
    expect(messages.filter((message) => !isPublic(message))).toHaveLength(1);
  });

  test('a car bought outright: the purchase joins the public history and the former leader is told', () => {
    const messages = toMessages(
      'auction.closed',
      {
        auctionId: AUCTION,
        status: 'sold',
        winnerUserId: BOB,
        sellerUserId: SELLER,
        previousBidderUserId: ALICE,
        finalPriceAgorot: 500_000,
        reserveMet: true,
        buyNow: true,
        bidsCount: 2,
        endsAt: '2026-11-16T10:00:00.000Z',
        bid: bidRow('b9', BOB, 500_000, 'buy_now'),
      },
      SECRET
    );
    expect(to(messages, auctionRoom(AUCTION))[0]!.data).toMatchObject({
      status: 'sold',
      currentPrice: 5000,
      endsAt: '2026-11-16T10:00:00.000Z',
      bids: [{ id: 'b9', amount: 5000, automatic: false, bidderTag: bidderTag(SECRET, AUCTION, BOB) }],
    });
    expect(to(messages, userRoom(ALICE))[0]!.data).toEqual({ auctionId: AUCTION, kind: 'lost' });
    expect(to(messages, userRoom(BOB))[0]!.data).toEqual({ auctionId: AUCTION, kind: 'won' });
    expectNoAccountIds(messages);
  });

  test('opening, cancelling and creating', () => {
    const live = toMessages('auction.live', { auctionId: AUCTION, endsAt: '2026-11-16T11:00:00.000Z' }, SECRET);
    expect(live.map((message) => [message.room, message.event, message.data.status])).toEqual([
      [auctionRoom(AUCTION), 'auction:state', 'live'],
      [LIST_ROOM, 'list:update', 'live'],
    ]);

    const cancelled = toMessages(
      'auction.cancelled',
      { auctionId: AUCTION, sellerUserId: SELLER, bidsCount: 0 },
      SECRET
    );
    expect(cancelled.map((message) => [message.room, message.event])).toEqual([
      [auctionRoom(AUCTION), 'auction:state'],
      [LIST_ROOM, 'list:update'],
      [userRoom(SELLER), 'me:activity'],
    ]);
    expect(cancelled[0]!.data).toMatchObject({ status: 'cancelled' });
    expectNoAccountIds(cancelled);

    const created = toMessages(
      'auction.created',
      { auctionId: AUCTION, sellerUserId: SELLER, status: 'upcoming' },
      SECRET
    );
    expect(created).toEqual([{ room: LIST_ROOM, event: 'list:new', data: { auctionId: AUCTION, status: 'upcoming' } }]);
  });

  test('an unknown or malformed event tells nobody anything', () => {
    expect(toMessages('something.else', { auctionId: AUCTION }, SECRET)).toEqual([]);
    expect(toMessages('bid.placed', { auctionId: AUCTION }, SECRET)).toEqual([]);
    expect(toMessages('auction.closed', null, SECRET)).toEqual([]);
    expect(toMessages('auction.live', 'nonsense', SECRET)).toEqual([]);
  });

  test('messages are split so that each notification stays small', () => {
    const message = (n: number): RealtimeMessage => ({ room: 'r', event: 'e', data: { text: 'x'.repeat(n) } });
    expect(chunkMessages([])).toEqual([]);
    expect(chunkMessages([message(10), message(10)], 200)).toHaveLength(1);
    const chunks = chunkMessages([message(100), message(100), message(100)], 200);
    expect(chunks).toHaveLength(3);
    expect(chunks.every((chunk) => chunk.length <= 200)).toBe(true);
    // Nothing is lost or reordered.
    expect(chunks.flatMap((chunk) => JSON.parse(chunk) as RealtimeMessage[])).toHaveLength(3);
    // A single oversized message still goes out, alone.
    expect(chunkMessages([message(10), message(500), message(10)], 200)).toHaveLength(3);
  });
});

describe('viewer count across instances', () => {
  function setup(instanceId = 'one') {
    const announced: PresenceAnnouncement[] = [];
    const changes: [string, number][] = [];
    let clock = 1_000_000;
    const presence = createPresence({
      instanceId,
      ttlMs: 1_000,
      now: () => clock,
      announce: (item) => announced.push(item),
      onChange: (auctionId, total) => changes.push([auctionId, total]),
    });
    return { presence, announced, changes, advance: (ms: number) => (clock += ms) };
  }

  test('own connections are counted and announced', () => {
    const { presence, announced, changes } = setup();
    presence.join('a');
    presence.join('a');
    presence.leave('a');
    expect(presence.total('a')).toBe(1);
    expect(announced).toEqual([
      { i: 'one', a: 'a', n: 1 },
      { i: 'one', a: 'a', n: 2 },
      { i: 'one', a: 'a', n: 1 },
    ]);
    expect(changes.map(([, total]) => total)).toEqual([1, 2, 1]);
    presence.leave('a');
    presence.leave('a');
    expect(presence.total('a')).toBe(0);
  });

  test('other instances add to the total; an instance does not count itself twice', () => {
    const { presence, changes } = setup();
    presence.join('a');
    presence.receive({ i: 'one', a: 'a', n: 1 });
    expect(presence.total('a')).toBe(1);

    presence.receive({ i: 'two', a: 'a', n: 3 });
    presence.receive({ i: 'three', a: 'a', n: 2 });
    expect(presence.total('a')).toBe(6);
    presence.receive({ i: 'two', a: 'a', n: 1 });
    expect(presence.total('a')).toBe(4);
    presence.receive({ i: 'two', a: 'a', n: 0 });
    expect(presence.total('a')).toBe(3);
    // A repeat of what is already known changes nothing and says nothing.
    const before = changes.length;
    presence.receive({ i: 'three', a: 'a', n: 2 });
    expect(changes).toHaveLength(before);
  });

  test('an instance that goes quiet stops counting', () => {
    const { presence, announced, changes, advance } = setup();
    presence.join('a');
    presence.receive({ i: 'two', a: 'a', n: 5 });
    expect(presence.total('a')).toBe(6);

    advance(600);
    presence.receive({ i: 'three', a: 'a', n: 1 });
    advance(600);
    // "two" was last heard 1200 ms ago, "three" 600 ms ago.
    expect(presence.total('a')).toBe(2);

    announced.length = 0;
    presence.heartbeat();
    expect(announced).toEqual([{ i: 'one', a: 'a', n: 1 }]);
    expect(changes.at(-1)).toEqual(['a', 2]);
  });
});

describe('timing', () => {
  test('the lifecycle job sleeps until the next deadline, at most its usual pause', () => {
    expect(pauseBeforeNextRun(1000, null)).toBe(1000);
    expect(pauseBeforeNextRun(1000, 60_000)).toBe(1000);
    expect(pauseBeforeNextRun(1000, 340)).toBe(340);
    expect(pauseBeforeNextRun(1000, 12.2)).toBe(13);
    // Never a busy loop, even when the deadline is this instant.
    expect(pauseBeforeNextRun(1000, 0)).toBe(5);
    expect(pauseBeforeNextRun(1000, -50)).toBe(5);
  });

  test('a connection address is taken from exactly the trusted number of proxies', () => {
    const request = (forwarded?: string) =>
      ({
        socket: { remoteAddress: '10.0.0.1' },
        headers: forwarded ? { 'x-forwarded-for': forwarded } : {},
      }) as unknown as IncomingMessage;
    // Nothing trusted: the header is whatever the client wrote and is ignored.
    expect(clientAddress(request('6.6.6.6'), 0)).toBe('10.0.0.1');
    // One proxy: the last entry is what that proxy saw.
    expect(clientAddress(request('6.6.6.6, 203.0.113.9'), 1)).toBe('203.0.113.9');
    expect(clientAddress(request('6.6.6.6, 203.0.113.9, 198.51.100.2'), 2)).toBe('203.0.113.9');
    // Fewer entries than trusted hops: the furthest one known.
    expect(clientAddress(request('203.0.113.9'), 3)).toBe('203.0.113.9');
    expect(clientAddress(request(), 2)).toBe('10.0.0.1');
  });
});

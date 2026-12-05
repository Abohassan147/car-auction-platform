import React from 'react';
import LegalPage from './LegalPage';

/** Paragraphs, one per key. */
const p = (...keys) => keys.map((key) => ({ type: 'p', key }));
/** Wording that only the site's legal counsel can supply. */
const counsel = (key) => ({ type: 'pending', key });

/**
 * The sections of the privacy policy, in order. The wording of each block is
 * `legal.privacy.<section>.<key>`. The table lists every kind of personal data the
 * server holds; a row whose retention nobody has decided yet carries the marker.
 */
const SECTIONS = [
  {
    id: 'controller',
    blocks: [
      ...p('intro'),
      { type: 'details', rows: ['operatorName', 'operatorId', 'address', 'email', 'phone'] },
      counsel('registration'),
    ],
  },
  {
    id: 'collected',
    blocks: [
      ...p('intro', 'source'),
      {
        type: 'table',
        key: 'table',
        columns: ['data', 'purpose', 'access', 'retention'],
        rows: [
          'account',
          'verification',
          'traces',
          { id: 'auctions', pending: ['retention'] },
          { id: 'payments', pending: ['retention'] },
          { id: 'messages', pending: ['retention'] },
          { id: 'support', pending: ['retention'] },
          'photos',
        ],
      },
      counsel('businessRecords'),
    ],
  },
  { id: 'notifications', blocks: p('what', 'off', 'noMarketing') },
  { id: 'automated', blocks: p('engine', 'restrict', 'review', 'strikes', 'ask') },
  {
    id: 'processors',
    blocks: [
      ...p('intro'),
      {
        type: 'list',
        items: [
          'list.email',
          'list.sms',
          // Neither provider has been chosen yet: the sentence ends in the marker.
          { key: 'list.payment', pending: true },
          { key: 'list.storage', pending: true },
          'list.cloudflare',
          'list.registry',
        ],
      },
      counsel('abroad'),
    ],
  },
  { id: 'cookies', blocks: p('session', 'local', 'none') },
  {
    id: 'security',
    blocks: [
      ...p('intro'),
      {
        type: 'list',
        items: ['list.passwords', 'list.session', 'list.twoStep', 'list.documents', 'list.cards', 'list.photos'],
      },
    ],
  },
  {
    id: 'rights',
    blocks: [
      ...p('self', 'requests'),
      { type: 'details', rows: ['email', 'phone'] },
      ...p('deletion'),
      counsel('legal'),
    ],
  },
  { id: 'legalBasis', blocks: [counsel('pending')] },
  { id: 'changes', blocks: p('text') },
];

/**
 * Privacy policy (route: /privacy, public). A draft that says what personal data the
 * site holds, why, who sees it and for how long, as the server really behaves. What
 * needs a lawyer's wording is left as a marked placeholder.
 */
export default function Privacy() {
  return <LegalPage page="privacy" sections={SECTIONS} />;
}

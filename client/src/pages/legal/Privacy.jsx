import React from 'react';
import LegalPage from './LegalPage';

/** Paragraphs, one per key. */
const p = (...keys) => keys.map((key) => ({ type: 'p', key }));

/**
 * The sections of the privacy policy, in order. The wording of each block is
 * `legal.privacy.<section>.<key>`. The table lists every kind of personal data the
 * server holds.
 */
const SECTIONS = [
  {
    id: 'controller',
    blocks: [
      ...p('intro'),
      { type: 'details', rows: ['operatorName', 'operatorId', 'address', 'email', 'phone'] },
      ...p('registration'),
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
          'auctions',
          'payments',
          'messages',
          'support',
          'photos',
        ],
      },
      ...p('businessRecords'),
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
          'list.payment',
          'list.storage',
          'list.cloudflare',
          'list.registry',
        ],
      },
      ...p('abroad'),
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
      ...p('deletion', 'legal'),
    ],
  },
  { id: 'legalBasis', blocks: p('duty', 'use') },
  { id: 'changes', blocks: p('text') },
];

/**
 * Privacy policy (route: /privacy, public). A draft that says what personal data the
 * site holds, why, who sees it and for how long, as the server really behaves. The
 * text was not written by a lawyer: the page says so until VITE_LEGAL_REVIEWED is set.
 */
export default function Privacy() {
  return <LegalPage page="privacy" sections={SECTIONS} />;
}

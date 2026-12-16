import React from 'react';
import LegalPage from './LegalPage';

/** Paragraphs, one per key. */
const p = (...keys) => keys.map((key) => ({ type: 'p', key }));

/** Amounts are never written into the terms: this is where the current ones are shown. */
const FEES_LINK = { type: 'link', to: '/how-it-works', label: 'legal.common.feesLink' };
const PRIVACY_LINK = { type: 'link', to: '/privacy', label: 'legal.common.privacyLink' };
const SUPPORT_LINK = { type: 'link', to: '/contact-support', label: 'legal.common.supportLink' };

/**
 * The sections of the terms, in order. The wording of each block is
 * `legal.terms.<section>.<key>`.
 */
const SECTIONS = [
  {
    id: 'operator',
    blocks: [...p('intro'), { type: 'details', rows: ['operatorName', 'operatorId', 'address', 'email', 'phone'] }],
  },
  {
    id: 'service',
    blocks: p('marketplace', 'notParty', 'price', 'income', 'registry', 'noInspection', 'noWarranty', 'inspect'),
  },
  {
    id: 'accounts',
    blocks: p('register', 'verify', 'signIn', 'session', 'yourDuties', 'eligibility'),
  },
  {
    id: 'listing',
    blocks: [
      ...p('who', 'card', 'registry', 'dutiesIntro'),
      { type: 'list', items: ['duties.right', 'duties.accurate', 'duties.material', 'duties.complete'] },
      ...p('prices', 'cancel', 'ownBid', 'dealerName', 'featured'),
    ],
  },
  {
    id: 'bidding',
    blocks: p('who', 'binding', 'largeBid', 'auto', 'extension', 'reserve', 'buyNow', 'pause', 'label', 'win'),
  },
  {
    id: 'fees',
    blocks: [
      ...p('schedule'),
      FEES_LINK,
      ...p(
        'scheduleWhen',
        'off',
        'deposit',
        'release',
        'buyerCommission',
        'sellerCommission',
        'expired',
        'featured',
        'dealerPlan',
        'cards',
        'receipts',
        'unpaid'
      ),
    ],
  },
  {
    id: 'deal',
    blocks: [
      ...p('open', 'deadline'),
      FEES_LINK,
      ...p(
        'payment',
        'confirm',
        'oneConfirm',
        'buyerBacksOut',
        'sellerBacksOut',
        'strikes',
        'secondChance',
        'report',
        'fault'
      ),
    ],
  },
  {
    id: 'conduct',
    blocks: [
      ...p('intro'),
      { type: 'list', items: ['list.shill', 'list.accounts', 'list.false', 'list.fees'] },
      ...p('detection'),
      PRIVACY_LINK,
      ...p('measures'),
    ],
  },
  {
    id: 'content',
    blocks: p('what', 'public', 'private', 'duties', 'removal', 'licence'),
  },
  { id: 'changes', blocks: p('text', 'notice') },
  { id: 'liability', blocks: p('platform', 'cars', 'service', 'cap', 'keep') },
  { id: 'consumer', blocks: p('free', 'fees', 'how', 'dealer', 'keep') },
  { id: 'law', blocks: p('law', 'courts') },
  { id: 'licence', blocks: p('marketplace', 'dealers') },
  {
    id: 'contact',
    blocks: [...p('intro'), { type: 'details', rows: ['email', 'phone'] }, ...p('support'), SUPPORT_LINK],
  },
];

/**
 * Terms of use (route: /terms, public). A draft that describes what the site does:
 * the auction, the deposit and the fees, the deal after an auction and what happens
 * when a side backs out, liability, cancellation and the governing law. The text was
 * not written by a lawyer: the page says so until VITE_LEGAL_REVIEWED is set.
 */
export default function Terms() {
  return <LegalPage page="terms" sections={SECTIONS} />;
}

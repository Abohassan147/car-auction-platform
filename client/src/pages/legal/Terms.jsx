import React from 'react';
import LegalPage from './LegalPage';

/** Paragraphs, one per key. */
const p = (...keys) => keys.map((key) => ({ type: 'p', key }));
/** Wording that only the site's legal counsel can supply. */
const counsel = (key) => ({ type: 'pending', key });

/** Amounts are never written into the terms: this is where the current ones are shown. */
const FEES_LINK = { type: 'link', to: '/how-it-works', label: 'legal.common.feesLink' };
const PRIVACY_LINK = { type: 'link', to: '/privacy', label: 'legal.common.privacyLink' };
const SUPPORT_LINK = { type: 'link', to: '/contact-support', label: 'legal.common.supportLink' };

/**
 * The sections of the terms, in order. The wording of each block is
 * `legal.terms.<section>.<key>`. The last sections before the contact details hold
 * nothing but a placeholder: their content is legal counsel's to write.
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
    blocks: [...p('register', 'verify', 'signIn', 'session', 'yourDuties'), counsel('eligibility')],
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
    blocks: [...p('what', 'public', 'private', 'duties', 'removal'), counsel('licence')],
  },
  { id: 'changes', blocks: [...p('text'), counsel('notice')] },
  { id: 'liability', blocks: [counsel('pending')] },
  { id: 'consumer', blocks: [counsel('pending')] },
  { id: 'law', blocks: [counsel('pending')] },
  { id: 'licence', blocks: [counsel('pending')] },
  {
    id: 'contact',
    blocks: [...p('intro'), { type: 'details', rows: ['email', 'phone'] }, ...p('support'), SUPPORT_LINK],
  },
];

/**
 * Terms of use (route: /terms, public). A draft that describes what the site does:
 * the auction, the deposit and the fees, the deal after an auction and what happens
 * when a side backs out. What needs a lawyer's wording is left as a marked placeholder.
 */
export default function Terms() {
  return <LegalPage page="terms" sections={SECTIONS} />;
}

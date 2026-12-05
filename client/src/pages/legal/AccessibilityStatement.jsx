import React from 'react';
import LegalPage from './LegalPage';

/** Paragraphs, one per key. */
const p = (...keys) => keys.map((key) => ({ type: 'p', key }));
/** What only the owner of the site can supply. */
const owner = (key) => ({ type: 'pending', key, by: 'owner' });

/**
 * The sections of the accessibility statement, in order. The wording of each block is
 * `legal.accessibility.<section>.<key>`. The limitations are listed as they are: the
 * statement does not claim more than was done.
 */
const SECTIONS = [
  { id: 'standard', blocks: p('text', 'status') },
  {
    id: 'done',
    blocks: [
      {
        type: 'list',
        items: [
          'list.keyboard',
          'list.dialogs',
          'list.forms',
          'list.headings',
          'list.live',
          'list.direction',
          'list.motion',
          'list.contrast',
          'list.targets',
          'list.images',
        ],
      },
    ],
  },
  {
    id: 'limits',
    blocks: [
      ...p('intro'),
      { type: 'list', items: ['list.photos', 'list.pdf', 'list.overlay', 'list.audit', 'list.admin'] },
    ],
  },
  {
    id: 'contact',
    blocks: [
      ...p('intro'),
      { type: 'details', rows: ['coordinatorName', 'coordinatorPhone', 'coordinatorEmail'] },
      ...p('include', 'answer'),
      owner('responseTime'),
      ...p('support'),
      { type: 'link', to: '/contact-support', label: 'legal.common.supportLink' },
    ],
  },
  { id: 'premises', blocks: [owner('pending')] },
  { id: 'date', blocks: [...p('text'), { type: 'details', rows: ['statementDate'] }] },
];

/**
 * Accessibility statement (route: /accessibility, public). A draft: the standard the
 * site aims at, what was done, what is still limited, and how to reach the
 * accessibility coordinator.
 */
export default function AccessibilityStatement() {
  return <LegalPage page="accessibility" sections={SECTIONS} />;
}

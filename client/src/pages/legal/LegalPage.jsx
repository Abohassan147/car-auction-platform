import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import usePageTitle from '../../hooks/usePageTitle';
import siteDetails from './siteDetails';

const LINK = 'inline-flex min-h-tap items-center font-semibold text-brand hover:text-brand-soft hover:underline';
const MARKER = 'inline-block rounded border border-warning/50 bg-warning/10 px-1.5 py-0.5 text-sm font-semibold text-warning-soft';
/** Unicode isolates (FSI, PDI): what is between them keeps its own direction inside right-to-left text. */
const ISOLATE = String.fromCharCode(0x2068);
const END_ISOLATE = String.fromCharCode(0x2069);

/** The owner's details a page can show, by the name of their label (`legal.common.details.<name>`). */
const DETAILS = {
  operatorName: { value: siteDetails.operatorName },
  operatorId: { value: siteDetails.operatorId },
  address: { value: siteDetails.address },
  email: { value: siteDetails.contactEmail, kind: 'email' },
  phone: { value: siteDetails.contactPhone, kind: 'phone' },
  coordinatorName: { value: siteDetails.coordinatorName },
  coordinatorPhone: { value: siteDetails.coordinatorPhone, kind: 'phone' },
  coordinatorEmail: { value: siteDetails.coordinatorEmail, kind: 'email' },
  statementDate: { value: siteDetails.lastUpdated },
};

/** Stands where a detail is still missing, so nobody can overlook that it is. */
function Missing() {
  const { t } = useTranslation();
  return <strong className={MARKER}>{t('legal.common.toBeCompleted')}</strong>;
}

/** One of the owner's details: a link for an address or a number, the marker when empty. */
function DetailValue({ value, kind }) {
  if (!value) return <Missing />;
  if (kind === 'email') {
    return (
      <a href={`mailto:${value}`} className={LINK}>
        <bdi dir="ltr" className="break-all">{value}</bdi>
      </a>
    );
  }
  if (kind === 'phone') {
    return (
      <a href={`tel:${value.replace(/[^\d+]/g, '')}`} className={LINK}>
        <bdi dir="ltr">{value}</bdi>
      </a>
    );
  }
  return <bdi className="break-words">{value}</bdi>;
}

/**
 * A table that is a table from the `md` width up and a stack of cards below it: each
 * row becomes a card and each cell is preceded by the name of its column. The roles
 * are spelled out because a table shown as blocks otherwise stops being announced as one.
 *
 * @param {Object} props
 * @param {string} props.base - Key of the table (`<base>.caption`, `.columns.<col>`, `.rows.<row>.<col>`).
 * @param {string[]} props.columns - Column ids; the first is the row's heading (`.name` above its text).
 * @param {Array<string|{id: string, pending: string[]}>} props.rows - Row ids; `pending` lists
 *   the columns whose value is still to be decided.
 */
function DataTable({ base, columns, rows }) {
  const { t } = useTranslation();
  const [first, ...others] = columns;
  return (
    <table role="table" className="block w-full md:table md:border-collapse">
      <caption className="sr-only">{t(`${base}.caption`)}</caption>
      <thead role="rowgroup" className="hidden md:table-header-group">
        <tr role="row" className="border-b border-white/10 text-xs text-ink-faint">
          {columns.map((column) => (
            <th key={column} role="columnheader" scope="col" className="py-2 pe-4 text-start align-bottom font-medium last:pe-0">
              {t(`${base}.columns.${column}`)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="block space-y-3 md:table-row-group md:space-y-0">
        {rows.map((entry) => {
          const row = typeof entry === 'string' ? { id: entry, pending: [] } : entry;
          const key = `${base}.rows.${row.id}`;
          return (
            <tr
              key={row.id}
              role="row"
              className="block space-y-2 rounded-xl border border-white/10 p-3 md:table-row md:space-y-0 md:rounded-none md:border-0 md:border-b md:p-0"
            >
              <th role="rowheader" scope="row" className="block text-start align-top font-normal md:table-cell md:w-[28%] md:py-3 md:pe-4">
                <span className="block font-semibold text-ink">{t(`${key}.name`)}</span>
                <span className="block break-words">{t(`${key}.${first}`)}</span>
              </th>
              {others.map((column) => (
                <td key={column} role="cell" className="block align-top md:table-cell md:py-3 md:pe-4 md:last:pe-0">
                  <span className="block text-xs font-semibold text-ink-faint md:hidden">{t(`${base}.columns.${column}`)}</span>
                  <span className="block break-words">{t(`${key}.${column}`)}</span>
                  {row.pending.includes(column) && <Missing />}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * One piece of a section. `base` is the section's key; a block's `key` is under it.
 *
 * - `{ type: 'p', key }`: a paragraph.
 * - `{ type: 'list', items }`: bullet points; an item is a key, or `{ key, pending: true }`
 *   for a sentence that ends in a detail nobody has supplied yet.
 * - `{ type: 'pending', key, by }`: wording that only legal counsel (`by: 'counsel'`, the
 *   default) or the owner (`by: 'owner'`) can supply, in a box that says so.
 * - `{ type: 'details', rows }`: the owner's details, by name (see DETAILS).
 * - `{ type: 'link', to, label }`: a link to another page; `label` is a full key.
 * - `{ type: 'table', key, columns, rows }`: see DataTable.
 */
function Block({ block, base }) {
  const { t } = useTranslation();
  switch (block.type) {
    case 'list':
      return (
        <ul className="list-disc space-y-2 ps-5">
          {block.items.map((entry) => {
            const item = typeof entry === 'string' ? { key: entry } : entry;
            return (
              <li key={item.key} className="break-words">
                {t(`${base}.${item.key}`)}
                {item.pending && (
                  <>
                    {' '}
                    <Missing />
                  </>
                )}
              </li>
            );
          })}
        </ul>
      );
    case 'pending':
      return (
        <div role="note" className="space-y-1 rounded-xl border border-dashed border-warning/50 bg-warning/5 p-3">
          <p className="text-xs font-semibold text-warning-soft">
            {t(block.by === 'owner' ? 'legal.common.pendingOwner' : 'legal.common.pendingCounsel')}
          </p>
          <p className="break-words">{t(`${base}.${block.key}`)}</p>
        </div>
      );
    case 'details':
      return (
        <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)] sm:gap-y-2">
          {block.rows.map((name) => (
            <React.Fragment key={name}>
              <dt className="font-semibold text-ink">{t(`legal.common.details.${name}`)}</dt>
              <dd className="min-w-0 pb-2 sm:pb-0">
                <DetailValue {...DETAILS[name]} />
              </dd>
            </React.Fragment>
          ))}
        </dl>
      );
    case 'link':
      return (
        <p>
          <Link to={block.to} className={LINK}>
            {t(block.label)}
          </Link>
        </p>
      );
    case 'table':
      return <DataTable base={`${base}.${block.key}`} columns={block.columns} rows={block.rows} />;
    default:
      return <p className="break-words">{t(`${base}.${block.key}`)}</p>;
  }
}

/**
 * The layout the legal pages share (terms of use, privacy policy, accessibility
 * statement): the title, when the text was last updated, a notice while the text is
 * still a draft, the list of sections with links into the page, and the numbered
 * sections themselves. All wording comes from `legal.<page>.*`; the owner's details
 * come from siteDetails.
 *
 * @param {Object} props
 * @param {string} props.page - 'terms' | 'privacy' | 'accessibility'.
 * @param {Array<{id: string, blocks: Object[]}>} props.sections - In order; a section's
 *   title is `legal.<page>.<id>.title` and its DOM id `<page>-<id>`.
 */
export default function LegalPage({ page, sections }) {
  const { t } = useTranslation();
  usePageTitle(t(`legal.${page}.pageTitle`));

  return (
    <div className="mx-auto w-full min-w-0 max-w-full space-y-6 px-4 py-10 sm:px-6 lg:max-w-4xl">
      <header className="space-y-3">
        <h1 className="break-words text-3xl font-bold text-ink sm:text-4xl">{t(`legal.${page}.title`)}</h1>
        <p className="break-words text-base text-ink-muted">{t(`legal.${page}.lead`)}</p>
        {siteDetails.lastUpdated && (
          <p className="ui-muted">
            {/* The date is isolated so that it reads the same inside right-to-left text. */}
            {t('legal.common.lastUpdated', { date: `${ISOLATE}${siteDetails.lastUpdated}${END_ISOLATE}` })}
          </p>
        )}
        {!siteDetails.reviewed && (
          <p role="note" className="rounded-xl border border-warning/50 bg-warning/10 p-3 text-sm font-semibold text-warning-soft">
            {t('legal.common.draftNotice')}
          </p>
        )}
      </header>

      <nav aria-labelledby={`${page}-contents-title`} className="ui-card ui-card-pad min-w-0 space-y-2">
        <h2 id={`${page}-contents-title`} className="ui-title">{t('legal.common.onThisPage')}</h2>
        <ol className="list-decimal gap-x-8 ps-5 text-sm text-ink-muted sm:columns-2">
          {sections.map((section) => (
            <li key={section.id} className="break-inside-avoid">
              <a href={`#${page}-${section.id}`} className="inline-flex min-h-tap items-center break-words text-brand hover:text-brand-soft hover:underline">
                {t(`legal.${page}.${section.id}.title`)}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      {sections.map((section, index) => {
        const base = `legal.${page}.${section.id}`;
        const domId = `${page}-${section.id}`;
        return (
          <section
            key={section.id}
            id={domId}
            aria-labelledby={`${domId}-title`}
            className="ui-card ui-card-pad min-w-0 scroll-mt-24 space-y-3 text-sm leading-relaxed text-ink-muted"
          >
            <h2 id={`${domId}-title`} className="ui-title break-words text-xl">
              {index + 1}. {t(`${base}.title`)}
            </h2>
            {section.blocks.map((block, position) => (
              <Block key={`${block.type}-${block.key || position}`} block={block} base={base} />
            ))}
          </section>
        );
      })}
    </div>
  );
}

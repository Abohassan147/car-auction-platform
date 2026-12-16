import { useEffect } from 'react';

const SITE_NAME = 'Market Auction';

/** Finds a tag in the document head by a selector, creating it when it is not there. */
function headTag(selector, create) {
  let tag = document.head.querySelector(selector);
  if (!tag) {
    tag = create();
    document.head.appendChild(tag);
  }
  return tag;
}
const metaTag = (attribute, name) =>
  headTag(`meta[${attribute}="${name}"]`, () => {
    const tag = document.createElement('meta');
    tag.setAttribute(attribute, name);
    return tag;
  });

/**
 * Names the page in the browser tab, the history and to a screen reader, which reads
 * the title out when the page changes. The site's name always follows. The title a
 * shared link shows and the page's canonical address follow along, so each page is
 * its own page to a search engine and not a copy of the home page.
 * @param {string|null|undefined} title - What this page is; nothing while it loads.
 * @returns {void}
 */
export default function usePageTitle(title) {
  useEffect(() => {
    const full = title ? `${title} | ${SITE_NAME}` : SITE_NAME;
    document.title = full;
    metaTag('property', 'og:title').setAttribute('content', full);
    const address = `${window.location.origin}${window.location.pathname}`;
    metaTag('property', 'og:url').setAttribute('content', address);
    headTag('link[rel="canonical"]', () => {
      const link = document.createElement('link');
      link.rel = 'canonical';
      return link;
    }).href = address;
  }, [title]);
}

const JSON_LD_ID = 'page-structured-data';

/**
 * Describes the page to search engines and link previews: the one-line description,
 * a picture when the page has one, and structured data when it is about a thing with
 * a price. Everything is put back when the visitor moves on, so the next page never
 * shows the previous page's description.
 *
 * @param {string|null|undefined} description - Nothing while the page loads.
 * @param {Object} [options]
 * @param {string|null} [options.image] - An absolute address of a picture.
 * @param {Object|null} [options.structuredData] - A schema.org object.
 * @returns {void}
 */
export function usePageDescription(description, { image = null, structuredData = null } = {}) {
  const data = structuredData ? JSON.stringify(structuredData) : '';
  useEffect(() => {
    if (!description) return undefined;
    const tags = [metaTag('name', 'description'), metaTag('property', 'og:description')];
    const before = tags.map((tag) => tag.getAttribute('content'));
    tags.forEach((tag) => tag.setAttribute('content', description));

    let picture = null;
    if (image) {
      picture = metaTag('property', 'og:image');
      picture.setAttribute('content', image);
    }
    let script = null;
    if (data) {
      script = document.createElement('script');
      script.type = 'application/ld+json';
      script.id = JSON_LD_ID;
      script.textContent = data;
      document.head.appendChild(script);
    }
    return () => {
      tags.forEach((tag, i) => (before[i] === null ? tag.remove() : tag.setAttribute('content', before[i])));
      picture?.remove();
      script?.remove();
    };
  }, [description, image, data]);
}

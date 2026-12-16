import React from 'react';
import { useLocation } from 'react-router-dom';
import { withTranslation } from 'react-i18next';

/**
 * Catches an error thrown while a page renders, so one broken page shows a message
 * with a way out instead of leaving the whole site blank. The header and footer sit
 * outside it and keep working.
 *
 * `resetKey` is the current path: moving to another page clears the error.
 */
class Boundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error, info) {
    // The browser console is the only place this is recorded for now.
    console.error('Page failed to render', error, info?.componentStack);
  }

  componentDidUpdate(previous) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render() {
    const { t, children } = this.props;
    if (!this.state.failed) return children;
    return (
      <div role="alert" className="max-w-xl mx-auto px-4 py-16 text-center">
        <h1 className="text-xl font-semibold text-slate-900">{t('common.pageErrorTitle')}</h1>
        <p className="mt-2 text-sm text-slate-600">{t('common.pageErrorBody')}</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-6 min-h-tap px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700"
        >
          {t('common.reloadPage')}
        </button>
      </div>
    );
  }
}

const TranslatedBoundary = withTranslation()(Boundary);

/** The boundary around the pages, cleared when the visitor moves to another page. */
export default function ErrorBoundary({ children }) {
  const { pathname } = useLocation();
  return <TranslatedBoundary resetKey={pathname}>{children}</TranslatedBoundary>;
}

import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import TicketTable from '../../components/TicketTable';
import { backend } from '../../services/backend';
import { getErrorMessage } from '../../utils/errorHandler';

/**
 * The signed-in user's support tickets, with a refresh button.
 */
export default function AccountTickets() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    setLoading(true);
    try {
      const res = await backend.myTickets();
      setTickets(Array.isArray(res?.items) ? res.items : []);
    } catch (err) {
      setError(getErrorMessage(err, t('account.somethingWentWrong')));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold text-gray-900">{t('account.mySupportTickets')}</h2>
        <button onClick={load} className="min-h-tap sm:min-h-0 text-xs font-semibold text-blue-600 hover:text-blue-700" type="button">
          {t('common.refresh')}
        </button>
      </div>
      {loading && <div role="status" className="text-sm text-gray-600">{t('common.loading')}</div>}
      {error && <div role="alert" className="text-sm text-red-600">{error}</div>}
      {!loading && !error && (
        <TicketTable
          tickets={tickets}
          onOpen={(ticket) => navigate(`/account/tickets/${ticket._id}`)}
          onViewAuction={(id) => navigate(`/auctions/${id}`)}
          emptyText={t('account.noTickets')}
        />
      )}
    </div>
  );
}

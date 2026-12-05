import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend } from '../services/backend';
import { useAuth } from '../context/AuthContext';
import { useLiveRefresh, useRealtimeEvent } from '../hooks/useRealtime';
import ContactCard from './chat/ContactCard';
import ThreadPicker from './chat/ThreadPicker';
import MessageList from './chat/MessageList';
import { getErrorMessage } from '../utils/errorHandler';
import { idOf, sameId } from '../utils/ids';

/**
 * Loads the counterpart's contact card for an auction chat.
 * @param {string} auctionId
 * @param {object|null} user
 * @returns {{contact: object|null, role: string|null, loading: boolean}}
 */
function useChatContact(auctionId, user) {
  const [state, setState] = useState({ contact: null, role: null, loading: false });
  useEffect(() => {
    if (!user || !auctionId) {
      setState({ contact: null, role: null, loading: false });
      return undefined;
    }
    let active = true;
    setState((prev) => ({ ...prev, loading: true }));
    backend
      .messageContact({ auctionId })
      .then((res) => active && setState({ contact: res?.contact || null, role: res?.role || null, loading: false }))
      .catch(() => active && setState({ contact: null, role: null, loading: false }));
    return () => {
      active = false;
    };
  }, [auctionId, user]);
  return state;
}

/**
 * Real-time messaging panel for an auction between buyer and seller. Sellers see a
 * list of buyer threads to switch between; buyers talk directly to the seller. Loads
 * the messages, reloads them when the server says there is a new one, shows the
 * counterpart's contact card, and provides a send form.
 *
 * @param {Object} props
 * @param {string} props.carId
 * @param {string} props.auctionId
 * @param {string} [props.title] - Optional heading; otherwise derived from the viewer's role.
 * @param {string} [props.sellerId]
 * @param {string} [props.defaultPeerId] - Preselected conversation peer (for sellers).
 * @param {string} [props.defaultPeerName] - Display name for the default peer when not yet in the thread list.
 */
export default function ChatPanel({ carId, auctionId, title, sellerId, defaultPeerId, defaultPeerName }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [threads, setThreads] = useState([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [selectedPeerId, setSelectedPeerId] = useState(null);
  // False once the sale fell through: the conversation can be read, not added to.
  const [canSend, setCanSend] = useState(true);
  // True once the conversation on screen has been fetched: from then on the message
  // list announces what is added to it (see chat/MessageList.jsx).
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const headingId = useId();
  const contactState = useChatContact(auctionId, user);

  const isSeller = Boolean(user && sellerId && sameId(user.id, sellerId));
  const heading = title || (isSeller ? t('messages.chatWithWinner') : t('messages.chatWithSeller'));
  const chatPeerId = isSeller ? selectedPeerId : sellerId || defaultPeerId || null;
  // A default peer that is the seller themself is never a conversation partner.
  const defaultCandidate = defaultPeerId && !sameId(defaultPeerId, sellerId) ? defaultPeerId : null;

  const visibleThreads = useMemo(() => {
    if (!isSeller) return [];
    const list = Array.isArray(threads) ? threads : [];
    const wanted = selectedPeerId || defaultCandidate;
    const exists = wanted && list.some((th) => sameId(idOf(th) || idOf(th.user), wanted));
    if (defaultCandidate && !exists) {
      return [{ _id: defaultCandidate, user: defaultPeerName ? { _id: defaultCandidate, name: defaultPeerName } : null, count: 0 }, ...list];
    }
    return list;
  }, [defaultCandidate, defaultPeerName, isSeller, selectedPeerId, threads]);

  /** Fetches the message history for the current car/auction and active peer. */
  const load = useCallback(async () => {
    if (!user) return;
    if (isSeller && !chatPeerId) {
      setMessages([]);
      return;
    }
    try {
      const params = { carId, auctionId };
      if (chatPeerId) params.withUserId = chatPeerId;
      const data = await backend.messages(params);
      setMessages(Array.isArray(data?.items) ? data.items : []);
      setCanSend(data?.canSend !== false);
      setHistoryLoaded(true);
      setError('');
    } catch (e) {
      setError(getErrorMessage(e, t('messages.failedToLoad')));
    }
  }, [auctionId, carId, chatPeerId, isSeller, user, t]);

  /** Loads the seller's buyer threads and selects an initial one if none is active. */
  const loadThreads = useCallback(async () => {
    if (!user || !isSeller) return;
    setLoadingThreads(true);
    try {
      const data = await backend.messageThreads({ carId, auctionId });
      const items = Array.isArray(data?.items) ? data.items : [];
      setThreads(items);
      if (!selectedPeerId) {
        const first = defaultCandidate || idOf(items[0]) || idOf(items[0]?.user);
        if (first) setSelectedPeerId(first);
      }
      setError('');
    } catch (e) {
      setError(getErrorMessage(e, t('messages.failedToLoadConversations')));
    } finally {
      setLoadingThreads(false);
    }
  }, [auctionId, carId, defaultCandidate, isSeller, selectedPeerId, user, t]);

  useEffect(() => {
    load();
  }, [load]);

  // The server says when a message arrives; the timer only runs while the live
  // connection is down.
  const canPoll = Boolean(user && (!isSeller || chatPeerId));
  useLiveRefresh(load, 8000, { enabled: canPoll });
  useRealtimeEvent('me:message', (data) => {
    if (!sameId(data?.auctionId, auctionId)) return;
    load();
    if (isSeller) loadThreads();
  });

  useEffect(() => {
    loadThreads();
  }, [loadThreads]);

  useEffect(() => {
    if (defaultCandidate && !selectedPeerId) setSelectedPeerId(defaultCandidate);
  }, [defaultCandidate, selectedPeerId]);

  const selectPeer = (peerId) => {
    setSelectedPeerId(peerId);
    setMessages([]);
    setHistoryLoaded(false);
  };

  /** Validates input and sends a new message, then refreshes messages (and threads for sellers). */
  const send = async (e) => {
    e.preventDefault();
    if (!user) {
      setError(t('messages.pleaseLogIn'));
      return;
    }
    if (isSeller && !chatPeerId) {
      setError(t('messages.selectConversation'));
      return;
    }
    if (!text.trim()) return;
    setSending(true);
    try {
      const payload = { text, carId, auctionId };
      if (chatPeerId) payload.receiverId = chatPeerId;
      await backend.sendMessage(payload);
      setText('');
      setError('');
      await Promise.all([load(), isSeller ? loadThreads() : Promise.resolve()]);
    } catch (err) {
      setError(getErrorMessage(err, t('messages.failedToSend')));
    } finally {
      setSending(false);
    }
  };

  const inputDisabled = !user || !canSend || (isSeller && !chatPeerId);

  return (
    <section aria-labelledby={headingId} className="ui-card bg-surface-card p-4 space-y-3 min-w-0">
      <div className="flex items-center justify-between gap-3">
        <h2 id={headingId} className="font-semibold text-ink">{heading}</h2>
        <span className="text-xs text-ink-faint">{t('messages.messageCount', { count: messages.length })}</span>
      </div>
      <ContactCard contact={contactState.contact} role={contactState.role} loading={contactState.loading} />
      {!user && <div className="text-sm text-ink-muted">{t('messages.pleaseLogInToChat')}</div>}
      {error && <div role="alert" className="ui-alert-error">{error}</div>}
      {isSeller && <ThreadPicker threads={visibleThreads} activeId={chatPeerId} loading={loadingThreads} onSelect={selectPeer} />}
      <MessageList
        messages={messages}
        selfId={user?.id}
        placeholder={isSeller && !chatPeerId ? t('messages.selectBuyerConversation') : null}
        historyLoaded={historyLoaded}
      />
      <form onSubmit={send} className="flex gap-2">
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={isSeller && !chatPeerId ? t('messages.selectConversationToReply') : t('messages.typeMessage')}
          aria-label={t('messages.typeMessage')}
          className="flex-1 min-w-0 min-h-tap border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
          disabled={inputDisabled}
        />
        <button type="submit" disabled={inputDisabled || sending} className="ui-btn-primary shrink-0">
          {sending ? t('messages.sending') : t('messages.send')}
        </button>
      </form>
      <p className="text-xs text-ink-faint">{canSend ? t('messages.autoRefresh') : t('messages.closed')}</p>
    </section>
  );
}

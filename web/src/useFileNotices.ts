import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { FileNotice } from './types';
import type { ChatSocket } from './ws';

export function useFileNotices(socket: ChatSocket | null, online: boolean) {
  const [items, setItems] = useState<FileNotice[]>([]);
  const [alerts, setAlerts] = useState<number[]>([]);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const latest = useRef<number>();
  const load = useCallback(() => setRevision(n => n + 1), []);
  const dismiss = useCallback(() => setAlerts(queue => queue.slice(1)), []);
  const clearAlerts = useCallback(() => setAlerts([]), []);

  useEffect(() => {
    let timer: number | undefined;
    // Regrouper les étapes synchrones et la création du TXT ou du rapport.
    const unsubscribe = socket?.onMessage(event => {
      if (!['fileNotificationsChanged', 'docsChanged', 'agendaChanged'].includes(event.type) || timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; load(); }, 90);
    });
    return () => { unsubscribe?.(); window.clearTimeout(timer); };
  }, [socket, load]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    void api.fileNotifications(controller.signal).then(({ items }) => {
      if (controller.signal.aborted) return;
      const previous = latest.current;
      latest.current = Math.max(previous ?? 0, ...items.map(item => item.id));
      const finished = items.filter(item => item.state !== 'running' && !item.readAt);
      // Pas de cascade d'alertes anciennes lors de la première connexion.
      setAlerts(queue => [
        ...queue.filter(id => finished.some(item => item.id === id)),
        ...finished.filter(item => previous !== undefined && item.id > previous).map(item => item.id).reverse(),
      ]);
      setItems(items);
      setError(false);
      if (items.some(item => item.state === 'running')) timer = window.setTimeout(load, 8000);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setError(true);
      if (online) timer = window.setTimeout(load, 15000);
    });
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [online, revision, load]);

  const read = useCallback(async (ids: number[]) => {
    if (!ids.length) return;
    try {
      await api.readFileNotifications(ids);
      load();
    } catch { setError(true); }
  }, [load]);
  const unread = items.filter(item => !item.readAt);
  return { items, error, load, read, count: unread.length,
    readable: unread.filter(item => item.state !== 'running').map(item => item.id),
    toast: items.find(item => item.id === alerts[0]), dismiss, clearAlerts };
}

export type FileFeed = ReturnType<typeof useFileNotices>;

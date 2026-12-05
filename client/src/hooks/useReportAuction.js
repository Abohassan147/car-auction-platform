import { useCallback, useState } from 'react';

/**
 * Open/closed state of the report modal and which report it is for. The card and the
 * detail page each used to keep four useState calls for this.
 * @returns {{ report: {open: boolean, type: string}, openReport: (type: string) => void, closeReport: Function }}
 */
export default function useReportAuction() {
  const [report, setReport] = useState({ open: false, type: 'incorrect_car_details' });
  const openReport = useCallback((type) => setReport({ open: true, type }), []);
  const closeReport = useCallback(() => setReport((prev) => ({ ...prev, open: false })), []);
  return { report, openReport, closeReport };
}

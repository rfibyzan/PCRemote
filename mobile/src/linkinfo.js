/** Link and stream status for the header and the sheet, in one hook. */
import { useConnectionStatus } from "./connection";
import { useRtt, useStreamSummary } from "./controls";
import { statusView } from "./statusview";

export function useLinkInfo() {
  const st = useConnectionStatus();
  const stream = useStreamSummary();
  const rtt = useRtt();
  const view = statusView({ connected: st.connected, status: st.status, link: st.link, rtt, why: stream.why });
  return { st, stream, rtt, view };
}

/** Height of the control area on this screen (tablayout.js). */
import { useSafeAreaFrame, useSafeAreaInsets } from "react-native-safe-area-context";
import { controlHeight } from "./tablayout";

export function useControlHeight() {
  const frame = useSafeAreaFrame();
  const insets = useSafeAreaInsets();
  return controlHeight(Math.max(frame.height, frame.width), insets.top + insets.bottom);
}

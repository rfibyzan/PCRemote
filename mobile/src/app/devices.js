import { useRouter } from "expo-router";
import DevicesScreen from "../screens/DevicesScreen";

export default function DevicesRoute() {
  const router = useRouter();
  return (
    <DevicesScreen
      onBack={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/Pad"))}
      // The tabs are still mounted below: go back to them. Replacing this
      // screen with a new (tabs) would leave two viewers on one stream.
      onConnected={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/Pad"))}
      onLoggedOut={() => router.replace("/connect")}
    />
  );
}

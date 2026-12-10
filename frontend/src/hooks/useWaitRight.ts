import { deviceChoice } from "./useDeviceChoice";

const store = deviceChoice<boolean>("chorus-wait-right", (raw) => raw === "1", (v) => (v ? "1" : "0"));

/** Settings > Game > Wait for the right answer (guide section 27): off by default, remembered on this device. */
export function useWaitRight(): { on: boolean; setOn: (v: boolean) => void } {
  return { on: store.use(), setOn: store.set };
}

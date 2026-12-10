/* The "I use Chorus on another device" path (design guide section 32): the sync sign-in, the sync password, then the restore runs by itself. */
import { en } from "../../i18n/en";
import { Head } from "../../pages/SetupPage";
import { DriveConnect } from "./DriveConnect";

const t = en.setup.restore;

export function RestoreStep({ onReady, onRestoring }: { onReady: (v: boolean) => void; onRestoring: () => void }) {
  return (
    <>
      <Head title={t.title} lead={t.lead} />
      <DriveConnect restore onReady={onReady} onOn={onRestoring} />
    </>
  );
}

/* "Add your music" (design guide section 32): the same ways in as Add music on the Home page, without leaving the guide. */
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { en } from "../../i18n/en";
import { api, ApiError } from "../../services/api";
import type { ScanDto } from "../../services/api";
import { ANDROID } from "../../lib/platform";
import { requestAudioAccess } from "../../lib/setup-platform";
import { notify } from "../../lib/notice";
import { FolderBrowser } from "../FolderBrowser";
import { YouTubeAdd } from "../YouTubeAdd";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import type { IconName } from "../Icon";
import { Head } from "../../pages/SetupPage";
import { DriveConnect } from "./DriveConnect";

const t = en.setup.music;
const AUDIO_RE = /\.(mp3|m4a|flac|ogg|opus|wav)$/i;
const msg = (e: unknown) => (e instanceof ApiError ? e.message : en.errors.generic);

export type Music = { kind: "idle" } | { kind: "adding"; done: number; total: number | null } | { kind: "done"; count: number };

export function MusicStep({ eyebrow, admin, youtube, music, setMusic, synced, onSynced }: {
  eyebrow: string; admin: boolean; youtube: boolean; music: Music; setMusic: (m: Music) => void; synced: boolean; onSynced: () => void;
}) {
  const [browsing, setBrowsing] = useState<"import" | "folder" | null>(null);
  const [link, setLink] = useState(false);
  const [syncOpen, setSyncOpen] = useState(synced);
  const drive = useRef<HTMLDivElement>(null);
  useEffect(() => { // the sign-in opens under the card: bring it into view (a moment later, once it knows what to show)
    if (!syncOpen) return;
    const id = setTimeout(() => drive.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }), 350);
    return () => clearTimeout(id);
  }, [syncOpen]);
  const [uploadOpen, setUploadOpen] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const added = useRef(music.kind === "done" ? music.count : 0);
  useEffect(() => { folder.current?.setAttribute("webkitdirectory", ""); }, [uploadOpen]);

  const done = (n: number, errors: string[] = []) => {
    added.current += n;
    setMusic(added.current > 0 ? { kind: "done", count: added.current } : { kind: "idle" });
    if (errors.length) notify({ kind: "error", text: errors.slice(0, 3).join(" ") });
  };
  const fail = (e: unknown) => { notify({ kind: "error", text: msg(e) }); done(0); };

  const upload = async (list: FileList | File[] | null) => {
    const picked = Array.from(list ?? []).filter((f) => AUDIO_RE.test(f.name));
    if (picked.length === 0) return;
    let n = 0;
    const problems: string[] = [];
    for (const [i, f] of picked.entries()) {
      setMusic({ kind: "adding", done: i, total: picked.length });
      try { await api.uploadSong(f); n++; } catch (e) { problems.push(`${f.name}: ${msg(e)}`); }
    }
    for (const ref of [files, folder]) if (ref.current) ref.current.value = "";
    done(n, problems);
  };
  const drop = useRef(upload);
  drop.current = upload;
  useEffect(() => { // web: files dropped anywhere on the page are uploaded
    if (ANDROID) return;
    const has = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
    const over = (e: DragEvent) => { if (has(e)) e.preventDefault(); };
    const on = (e: DragEvent) => { if (!has(e)) return; e.preventDefault(); void drop.current(e.dataTransfer!.files); };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", on);
    return () => { window.removeEventListener("dragover", over); window.removeEventListener("drop", on); };
  }, []);

  const importing = async (job: () => Promise<ScanDto>) => {
    setMusic({ kind: "adding", done: 0, total: null });
    try { const r = await job(); done(r.added, r.errors); } catch (e) { fail(e); }
  };
  const addAll = async () => {
    if (!(await requestAudioAccess())) { notify({ kind: "error", text: t.denied }); return; }
    void importing(async () => api.importMany({ paths: (await api.listFolder()).roots.map((r) => r.path), recursive: true, copyFiles: false }));
  };

  const row = (icon: IconName, title: string, help: string, onClick: () => void, extra?: ReactNode) => (
    <div className="su-actrow">
      <button type="button" className="su-act" onClick={onClick}>
        <span className="su-ic soft" aria-hidden="true"><Icon name={icon} /></span>
        <span><b>{title}</b><small>{help}</small></span>
        <Icon name="chevronRight" />
      </button>
      {extra}
    </div>
  );

  return (
    <>
      <Head eyebrow={eyebrow} title={t.title} lead={ANDROID ? t.leadPhone : t.leadWeb} />
      {music.kind === "idle" ? (
        <div className="su-card su-gap">
          {ANDROID ? (
            <>
              {row("phone", t.all, t.allHelp, () => void addAll())}
              {row("folder", t.choose, t.chooseHelp, () => setBrowsing("import"))}
            </>
          ) : (
            <>
              {row("upload", t.upload, t.uploadHelp, () => setUploadOpen((v) => !v), uploadOpen && (
                <div className="su-actsub">
                  <button type="button" className="btn secondary small" onClick={() => files.current?.click()}>{t.files}</button>
                  <button type="button" className="btn secondary small" onClick={() => folder.current?.click()}>{t.folder}</button>
                </div>
              ))}
              {admin && row("folder", t.path, t.pathHelp, () => setBrowsing("folder"))}
            </>
          )}
          {youtube && row("link", t.youtube, t.youtubeHelp, () => setLink(true))}
        </div>
      ) : (
        <div className="su-card su-gap su-progress" role="status">
          <div className="su-rowline">
            <b>{music.kind === "done" ? t.added(music.count) : music.total === null ? t.addingUnknown : t.adding(music.total)}</b>
            {music.kind === "adding" && music.total !== null && <span>{t.count(music.done, music.total)}</span>}
          </div>
          <div className="su-bar" data-busy={music.kind === "adding" && music.total === null || undefined}>
            <i style={{ width: music.kind === "done" ? "100%" : music.total ? `${(music.done / music.total) * 100}%` : undefined }} />
          </div>
          <p className="su-help">{t.carryOn}</p>
          {music.kind === "done" && <button type="button" className="btn quiet small su-more" onClick={() => setMusic({ kind: "idle" })}>{t.more}</button>}
        </div>
      )}
      <div className="su-lab">{t.sync}</div>
      <div className="su-card">
        <div className="su-row center">
          <span className="su-st"><b>{t.syncTitle}</b><small>{t.syncHelp}</small></span>
          {!synced && <button type="button" className="btn secondary small" aria-expanded={syncOpen} onClick={() => setSyncOpen((v) => !v)}>{syncOpen ? t.hide : t.setUp}</button>}
        </div>
      </div>
      {syncOpen && <div className="su-drive" ref={drive}><DriveConnect onOn={onSynced} /></div>}
      <input ref={files} type="file" accept=".mp3,.m4a,.flac,.ogg,.opus,.wav,audio/*" multiple hidden aria-label={t.files} onChange={(e) => void upload(e.target.files)} />
      <input ref={folder} type="file" multiple hidden aria-label={t.folder} onChange={(e) => void upload(e.target.files)} />
      {browsing === "import" && <FolderBrowser mode="import" onClose={() => setBrowsing(null)} onImported={(r) => done(r.added, r.errors)} />}
      {browsing === "folder" && <FolderBrowser mode="folder" onClose={() => setBrowsing(null)} onPickFolder={(p) => void importing(() => api.importPath(p, true, false))} />}
      {link && (
        <Dialog title={t.youtube} onClose={() => setLink(false)}>
          <div className="su-yt"><YouTubeAdd phone={document.documentElement.dataset.layout === "phone"} onAdded={() => { done(1); setLink(false); }} onShow={() => setLink(false)} /></div>
        </Dialog>
      )}
    </>
  );
}

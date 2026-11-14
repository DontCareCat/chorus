import { useId, useState } from "react";
import { en } from "../i18n/en";
import { Icon } from "./Icon";

/** The text field of the design guide (section 5, Password field): label above, a show/hide button at its right end, help or an error under it. */
export function PasswordField({ label, value, onChange, help, error, autoComplete, autoFocus, onEnter }: {
  label: string; value: string; onChange: (v: string) => void; help?: string; error?: string | null; autoComplete: "new-password" | "current-password"; autoFocus?: boolean; onEnter?: () => void;
}) {
  const [shown, setShown] = useState(false);
  const id = useId();
  return (
    <div className="pwfield" data-error={error ? "true" : undefined}>
      <label htmlFor={id}>{label}</label>
      <div className="pwbox">
        <input
          id={id} type={shown ? "text" : "password"} value={value} autoComplete={autoComplete} autoFocus={autoFocus} spellCheck={false} aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-d`} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); } }}
        />
        <button type="button" className="pw-eye" aria-label={shown ? en.sync.password.hide : en.sync.password.show} aria-pressed={shown} onClick={() => setShown(!shown)}><Icon name={shown ? "eyeOff" : "eye"} /></button>
      </div>
      <small id={`${id}-d`} className={error ? "pw-error" : undefined} role={error ? "alert" : undefined}>{error ? <><Icon name="warning" />{error}</> : help}</small>
    </div>
  );
}

"use client";

import { type FormEvent, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import {
  type StarAwardPreset,
  starAwardPresetInput,
  starAwardPresetListResponse,
  starAwardPresetResponse,
} from "@/server/star-award-presets/contract";

type Scope = { householdId: string; childProfileId: string };
type PickerProps = {
  draftRevision: { readonly current: number };
  onSelect: (preset: StarAwardPreset) => void;
};

function presetPath({ householdId, childProfileId }: Scope) {
  return `/api/v1/households/${encodeURIComponent(householdId)}/child-profiles/${encodeURIComponent(childProfileId)}/star-award-presets`;
}

function subscribeToConnection(notify: () => void) {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}

function useOnline() {
  return useSyncExternalStore(subscribeToConnection, () => navigator.onLine, () => false);
}

async function fetchPresets(path: string, signal: AbortSignal) {
  const response = await fetch(path, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Presets could not be loaded.");
  const body: unknown = await response.json();
  return starAwardPresetListResponse.parse(body).data.presets;
}

type PresetList =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; presets: StarAwardPreset[] };

function usePresetList(path: string, online = true) {
  const [list, setList] = useState<PresetList>({ status: "loading" });
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    void fetchPresets(path, controller.signal).then(
      (presets) => { if (!controller.signal.aborted) setList({ status: "ready", presets }); },
      () => { if (!controller.signal.aborted) setList({ status: "failed" }); },
    );
    return () => controller.abort();
  }, [online, path]);
  return [list, setList] as const;
}

export function StarAwardPresets({
  draftRevision,
  onSelect,
  ...scope
}: Scope & PickerProps) {
  const online = useOnline();
  return online ? (
    <OnlinePicker path={presetPath(scope)} draftRevision={draftRevision} onSelect={onSelect} />
  ) : null;
}

function OnlinePicker({
  path,
  draftRevision,
  onSelect,
}: { path: string } & PickerProps) {
  const [list, setList] = usePresetList(path);
  const [announcement, setAnnouncement] = useState("");
  const [error, setError] = useState("");
  const selection = useRef<AbortController | null>(null);
  const title = useId();
  useEffect(() => () => selection.current?.abort(), []);

  async function selectPreset(id: string) {
    if (!navigator.onLine || selection.current) return;
    const revision = draftRevision.current;
    const controller = new AbortController();
    selection.current = controller;
    setError("");
    setAnnouncement("");
    try {
      const presets = await fetchPresets(path, controller.signal);
      if (controller.signal.aborted || !navigator.onLine) return;
      setList({ status: "ready", presets });
      if (revision !== draftRevision.current) return;
      const preset = presets.find((item) => item.id === id);
      if (!preset) {
        setError("That preset is no longer available.");
        return;
      }
      onSelect(preset);
      setAnnouncement(`Filled ${preset.amount} Stars and the note for this award.`);
    } catch {
      if (!controller.signal.aborted && revision === draftRevision.current) {
        setError("Preset unavailable. You can still enter the award manually.");
      }
    } finally {
      selection.current = null;
    }
  }

  if (list.status === "loading") return null;
  const presets = list.status === "ready" ? list.presets : [];

  return (
    <div className="star-award-presets award-sheet-presets">
      {list.status === "failed" ? <p className="field-help" role="status">Presets could not be loaded.</p> : null}
      {presets.length ? (
        <section aria-labelledby={title} className="star-award-presets">
          <h3 id={title}>Star Award presets</h3>
          {presets.map(({ id, amount, note }) => (
            <button
              aria-label={`${note} · ${amount} Stars`}
              className="secondary-button preset-picker-button"
              key={id}
              onClick={() => void selectPreset(id)}
              type="button"
            >
              <span>{note}</span>
              <span className="preset-stars">{amount} Stars</span>
            </button>
          ))}
          <p className="visually-hidden" role="status">{announcement}</p>
        </section>
      ) : null}
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <CreatePreset path={path} onSaved={(saved) => {
        selection.current?.abort();
        setList((current) => ({
          status: "ready",
          presets: current.status === "ready"
            ? [...current.presets.filter((preset) => preset.id !== saved.id), saved]
            : [saved],
        }));
      }} />
    </div>
  );
}

export function BankDayPresetEditor(scope: Scope) {
  const online = useOnline();
  return <ReviewPresets path={presetPath(scope)} online={online} />;
}

function CreatePreset({
  path,
  onSaved,
}: { path: string; onSaved: (preset: StarAwardPreset) => void }) {
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);

  function close() {
    setEditing(false);
    trigger.current?.focus();
  }

  return (
    <div className="star-award-presets">
      <button
        aria-expanded={editing}
        className="secondary-button"
        ref={trigger}
        onClick={() => {
          setEditing(!editing);
          setMessage("");
        }}
        type="button"
      >
        Add Star Award preset
      </button>
      {editing ? (
        <PresetForm path={path} online onCancel={close} onSaved={(preset) => {
          onSaved(preset);
          close();
          setMessage("Preset saved.");
        }} />
      ) : null}
      <p className={message ? "field-help" : "visually-hidden"} role="status">{message}</p>
    </div>
  );
}

function ReviewPresets({ path, online }: { path: string; online: boolean }) {
  const [list, setList] = usePresetList(path, online);
  const [editing, setEditing] = useState<string>();
  const [message, setMessage] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useId();

  function close() {
    setEditing(undefined);
    trigger.current?.focus();
  }

  return (
    <section aria-labelledby={title} className="star-award-presets" hidden={!online}>
      <h3 id={title}>Star Award presets</h3>
      {list.status === "loading" ? <p role="status">Loading presets…</p> : null}
      {list.status === "failed" ? <p role="status">Presets could not be loaded.</p> : null}
      {list.status === "ready" && !list.presets.length ? <p>No presets for this child.</p> : null}
      {list.status === "ready" ? list.presets.map((preset) => (
        <div className="star-award-presets" key={preset.id}>
          <div className="preset-review-row">
            <div>
              <div>{preset.note}</div>
              <span className="preset-stars">{preset.amount} Stars</span>
            </div>
            <button
              aria-expanded={editing === preset.id}
              aria-label={`Edit ${preset.note}`}
              className="secondary-button"
              onClick={(event) => {
                trigger.current = event.currentTarget;
                setEditing(editing === preset.id ? undefined : preset.id);
                setMessage("");
              }}
              type="button"
            >
              Edit
            </button>
          </div>
          {editing === preset.id ? (
            <PresetForm path={`${path}/${preset.id}`} initial={preset} online={online} onCancel={close} onSaved={(saved) => {
              setList({ status: "ready", presets: list.presets.map((item) => item.id === saved.id ? saved : item) });
              close();
              setMessage("Preset saved.");
            }} />
          ) : null}
        </div>
      )) : null}
      <p className={message ? "field-help" : "visually-hidden"} role="status">{message}</p>
    </section>
  );
}

function PresetForm({
  path,
  initial,
  online,
  onCancel,
  onSaved,
}: {
  path: string;
  initial?: StarAwardPreset;
  online: boolean;
  onCancel: () => void;
  onSaved: (preset: StarAwardPreset) => void;
}) {
  const [amount, setAmount] = useState(initial ? String(initial.amount) : "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const amountField = useRef<HTMLInputElement>(null);
  const fields = useId();
  const request = useRef<AbortController>(null);
  const creationId = useRef<string>(null);
  useEffect(() => {
    amountField.current?.focus();
    return () => request.current?.abort();
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!navigator.onLine || request.current) return;
    const input = starAwardPresetInput.safeParse({ amount: Number(amount), note });
    if (!input.success) {
      setError("Enter a positive whole-star amount and a short note.");
      return;
    }

    setError("");
    setSaving(true);
    const controller = new AbortController();
    request.current = controller;
    try {
      const id = initial ? undefined : (creationId.current ??= crypto.randomUUID());
      const response = await fetch(path, {
        method: initial ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...input.data, id }),
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("Preset save failed.");
      const body: unknown = await response.json();
      const { data: { preset } } = starAwardPresetResponse.parse(body);
      if (!controller.signal.aborted) onSaved(preset);
    } catch {
      if (!controller.signal.aborted) setError("Could not save the preset. Try again when online.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <form aria-label={initial ? undefined : "Add Star Award preset"} className="star-award-presets" onSubmit={save}>
      <div className="field">
        <label htmlFor={`${fields}-amount`}>Star amount</label>
        <input disabled={!online || saving} id={`${fields}-amount`} inputMode="numeric" max="2147483647" min="1"
          onChange={(event) => setAmount(event.target.value)} ref={amountField} required step="1" type="number" value={amount} />
      </div>
      <div className="field">
        <label htmlFor={`${fields}-note`}>Short note</label>
        <input disabled={!online || saving} id={`${fields}-note`} maxLength={120}
          onChange={(event) => setNote(event.target.value)} required value={note} />
      </div>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="preset-form-actions">
        <button className="text-button" disabled={saving} onClick={onCancel} type="button">Cancel</button>
        <button className="primary-button" disabled={!online || saving} type="submit">
          {saving ? "Saving…" : "Save preset"}
        </button>
      </div>
    </form>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";

import { trapDialogFocus } from "./home/dialog-focus";

type InstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export function PwaInstall() {
  const [installed, setInstalled] = useState(false);
  const [message, setMessage] = useState("");
  const prompt = useRef<InstallPrompt | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const installButton = useRef<HTMLButtonElement>(null);
  const doneButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const standalone = window.matchMedia("(display-mode: standalone)");
    const updateInstalled = () => setInstalled(standalone.matches ||
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
    const capturePrompt = (event: Event) => {
      event.preventDefault();
      prompt.current = event as InstallPrompt;
    };
    const onInstalled = () => {
      prompt.current = null;
      setInstalled(true);
      setMessage("Thrive Bank is installed.");
    };
    updateInstalled();
    standalone.addEventListener("change", updateInstalled);
    window.addEventListener("beforeinstallprompt", capturePrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      standalone.removeEventListener("change", updateInstalled);
      window.removeEventListener("beforeinstallprompt", capturePrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  async function install() {
    const availablePrompt = prompt.current;
    if (availablePrompt) {
      prompt.current = null;
      try {
        await availablePrompt.prompt();
        const choice = await availablePrompt.userChoice;
        if (choice.outcome === "accepted") {
          setMessage("Installation requested. Follow your browser’s instructions.");
          return;
        }
      } catch {
        setMessage("Automatic installation is unavailable. Use your browser’s menu.");
      }
    }
    dialog.current?.showModal();
    doneButton.current?.focus();
  }

  function close() {
    dialog.current?.close();
    installButton.current?.focus();
  }

  return (
    <>
      {installed ? null : (
        <button className="text-button" type="button" ref={installButton} onClick={() => void install()}>
          Install app
        </button>
      )}
      {message ? <p role="status">{message}</p> : null}
      <dialog
        className="pwa-dialog"
        ref={dialog}
        aria-labelledby="pwa-install-title"
        onCancel={(event) => { event.preventDefault(); close(); }}
        onKeyDown={(event) => trapDialogFocus(event, close)}
      >
        <h2 id="pwa-install-title">Install Thrive Bank</h2>
        <p>Keep your Guardian Star Ledger on your Home Screen. No app store is needed.</p>
        <ul>
          <li>On iPhone or iPad, open Safari, choose Share, then Add to Home Screen.</li>
          <li>On Android, open the Chrome menu and choose Install app or Add to Home screen.</li>
        </ul>
        <p>If installation is not offered, you can keep using Thrive Bank in this browser.</p>
        <p>Open your Household online first to save its last authorized view for offline use.
          Offline writes remain Tentative Actions, not Available Stars, until accepted.
          Synchronization runs when you reopen the app, return to it, or reconnect.</p>
        <button className="primary-button" type="button" ref={doneButton} onClick={close}>
          Done
        </button>
      </dialog>
    </>
  );
}

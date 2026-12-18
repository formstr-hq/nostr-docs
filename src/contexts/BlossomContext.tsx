import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useUser } from "./UserContext";
import { useRelays } from "./RelayContext";
import {
  BUILD_SERVERS,
  COMMUNITY_SERVER,
  OFFERED_SERVERS,
  normalizeServer,
  sanitizeServers,
  setKnownServers,
} from "../blossom/servers";
import {
  checkEncryptedUploads,
  type ServerCheckResult,
} from "../blossom/serverCheck";
import {
  fetchServerList,
  fetchUploadPrefs,
  publishServerList,
  publishUploadPrefs,
  type UploadPrefs,
} from "../nostr/blossomServerList";
import ChooseStorageServerDialog from "../components/ChooseStorageServerDialog";

/** Servers added on this device before the list moved to the profile. */
const LEGACY_LIST_KEY = "formstr:blossom-servers";
/** This device's copy of each account's choice, so a reload needs no relay round trip. */
const CHOICE_KEY = "formstr-pages:upload-server";

export type CheckState = ServerCheckResult | "checking";

interface BlossomContextType {
  /**
   * Where uploads go: the chosen server, or [] until one is chosen. Kept as an
   * array so callers can pass it straight to the upload helpers.
   */
  servers: string[];
  selectedServer: string | null;
  /** Servers to offer: the two Formstr suggestions plus the profile list. */
  listedServers: string[];
  /** Every server a blob may be on (reads and deletes). */
  allServers: string[];
  loading: boolean;
  /** Signed in, profile read, and no server chosen yet. */
  needsServerChoice: boolean;
  checks: Record<string, CheckState>;
  selectServer: (url: string) => Promise<void>;
  /** Checks the server; adds it to the profile list only if it accepts encrypted files. */
  addServer: (url: string) => Promise<ServerCheckResult>;
  removeServer: (url: string) => Promise<void>;
  /**
   * Check a server for encrypted uploads. `asUser` allows one signer prompt for
   * servers that only take known accounts (used when choosing or adding one).
   */
  checkServer: (
    url: string,
    options?: { force?: boolean; asUser?: boolean },
  ) => Promise<ServerCheckResult>;
  openChooser: () => void;
  /**
   * The upload servers, asking the user to choose one first if needed. Rejects
   * if the chooser is closed without a choice.
   */
  requireUploadServers: () => Promise<string[]>;
}

const fallbackServers = BUILD_SERVERS.length ? BUILD_SERVERS : [COMMUNITY_SERVER];
const unknownResult: ServerCheckResult = { status: "unknown", message: "", checkedAt: 0 };

const BlossomContext = createContext<BlossomContextType>({
  servers: fallbackServers,
  selectedServer: null,
  listedServers: [],
  allServers: [],
  loading: false,
  needsServerChoice: false,
  checks: {},
  selectServer: async () => {},
  addServer: async () => unknownResult,
  removeServer: async () => {},
  checkServer: async () => unknownResult,
  openChooser: () => {},
  requireUploadServers: async () => fallbackServers,
});

function readLegacyList(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(LEGACY_LIST_KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    // blossom.primal.net was the old built-in default, not a choice the user made.
    return sanitizeServers(parsed as string[]).filter(
      (url) => url !== "https://blossom.primal.net",
    );
  } catch {
    return [];
  }
}

function readChoices(): Record<string, UploadPrefs> {
  try {
    return JSON.parse(localStorage.getItem(CHOICE_KEY) ?? "{}") as Record<string, UploadPrefs>;
  } catch {
    return {};
  }
}

function writeChoice(pubkey: string, prefs: UploadPrefs) {
  try {
    const all = readChoices();
    all[pubkey] = prefs;
    localStorage.setItem(CHOICE_KEY, JSON.stringify(all));
  } catch {
    // storage unavailable: the profile copy still applies
  }
}

type Waiter = { resolve: (servers: string[]) => void; reject: (error: Error) => void };

export function BlossomProvider({ children }: { children: ReactNode }) {
  const { activeAccount } = useUser();
  const { relays } = useRelays();
  const pubkey = activeAccount?.pubkey ?? null;

  const [profileList, setProfileList] = useState<string[]>([]);
  const [selectedServer, setSelectedServer] = useState<string | null>(null);
  // Whose settings the state above holds; null while (re)loading.
  const [settingsOwner, setSettingsOwner] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, CheckState>>({});
  const [chooserOpen, setChooserOpen] = useState(false);
  const [chooserDismissed, setChooserDismissed] = useState(false);
  const waiters = useRef<Waiter[]>([]);
  const loadedRef = useRef<Promise<void>>(Promise.resolve());
  const relaysRef = useRef(relays);
  relaysRef.current = relays;

  const buildOverride = BUILD_SERVERS.length > 0;

  // Load this account's list and choice. Everything from the previous account
  // is cleared first, synchronously, so an upload can never go to another
  // account's server.
  useEffect(() => {
    setSettingsOwner(null);
    setProfileList([]);
    setChooserOpen(false);
    setChooserDismissed(false);
    if (!pubkey) {
      setSelectedServer(null);
      loadedRef.current = Promise.resolve();
      return;
    }
    let cancelled = false;
    const local = readChoices()[pubkey] ?? null;
    setSelectedServer(local?.server ?? null);

    loadedRef.current = (async () => {
      const [list, prefs] = await Promise.all([
        fetchServerList(pubkey, relaysRef.current).catch(() => [] as string[]),
        fetchUploadPrefs(pubkey, relaysRef.current).catch(() => null),
      ]);
      if (cancelled) return;
      setProfileList(list);
      // The newer of this device's copy and the profile's wins.
      const best = [local, prefs]
        .filter((p): p is UploadPrefs => !!p)
        .sort((a, b) => b.at - a.at)[0];
      if (best) {
        setSelectedServer(best.server);
        writeChoice(pubkey, best);
      }
      setSettingsOwner(pubkey);
    })();
    return () => {
      cancelled = true;
    };
  }, [pubkey]);

  const loading = !!pubkey && settingsOwner !== pubkey;

  const listedServers = useMemo(
    () =>
      sanitizeServers([
        ...OFFERED_SERVERS.map((s) => s.url),
        ...profileList,
        ...readLegacyList(),
        ...(selectedServer ? [selectedServer] : []),
      ]),
    [profileList, selectedServer],
  );

  const allServers = useMemo(
    () => sanitizeServers([...BUILD_SERVERS, ...listedServers]),
    [listedServers],
  );

  // Reading a blob whose own URL fails falls back to these, by hash: only
  // servers this user chose or listed. Asking the offered servers too would add
  // load to servers the user never picked and tell them what the user reads.
  const readServers = useMemo(
    () =>
      sanitizeServers([
        ...BUILD_SERVERS,
        ...profileList,
        ...readLegacyList(),
        ...(selectedServer ? [selectedServer] : []),
      ]),
    [profileList, selectedServer],
  );

  useEffect(() => {
    setKnownServers(readServers);
  }, [readServers]);

  const uploadServers = useMemo<string[]>(() => {
    if (buildOverride) return BUILD_SERVERS;
    if (!pubkey) return [COMMUNITY_SERVER];
    return selectedServer ? [selectedServer] : [];
  }, [buildOverride, pubkey, selectedServer]);

  const needsServerChoice =
    !buildOverride && !!pubkey && settingsOwner === pubkey && !selectedServer;

  // Ask right after login. Closing it without choosing is allowed; the next
  // upload that needs a server asks again.
  // Waits for the login flow's own dialogs (e.g. "Save your recovery key") to
  // close first, so the chooser never opens on top of them.
  useEffect(() => {
    if (!needsServerChoice || chooserDismissed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tryOpen = () => {
      if (document.querySelector('[role="dialog"]')) {
        timer = setTimeout(tryOpen, 400);
      } else {
        setChooserOpen(true);
      }
    };
    tryOpen();
    return () => clearTimeout(timer);
  }, [needsServerChoice, chooserDismissed]);

  // Settle anyone waiting for a choice.
  useEffect(() => {
    if (uploadServers.length === 0) return;
    const pending = waiters.current;
    waiters.current = [];
    pending.forEach((w) => w.resolve(uploadServers));
  }, [uploadServers]);

  const checkServer = useCallback(
    async (url: string, options: { force?: boolean; asUser?: boolean } = {}) => {
      const clean = normalizeServer(url) ?? url;
      setChecks((prev) => ({ ...prev, [clean]: "checking" }));
      const result = await checkEncryptedUploads(clean, {
        asUser: !!pubkey && !!options.asUser,
        pubkey: pubkey ?? undefined,
        force: options.force,
      });
      setChecks((prev) => ({ ...prev, [clean]: result }));
      return result;
    },
    [pubkey],
  );

  const selectServer = useCallback(
    async (url: string) => {
      const clean = normalizeServer(url);
      if (!clean) throw new Error("Enter a server address that starts with https://");
      if (!pubkey) throw new Error("Sign in first.");
      // Saved on the device at once; the profile copy follows (one signer prompt).
      writeChoice(pubkey, { server: clean, at: Math.floor(Date.now() / 1000) });
      setSelectedServer(clean);
      const published = await publishUploadPrefs(clean, relaysRef.current);
      writeChoice(pubkey, published);
    },
    [pubkey],
  );

  const addServer = useCallback(
    async (url: string): Promise<ServerCheckResult> => {
      const clean = normalizeServer(url);
      if (!clean) {
        return {
          status: "unknown",
          message: "Enter a server address that starts with https://",
          checkedAt: Date.now(),
        };
      }
      const result = await checkServer(clean, { force: true, asUser: true });
      if (result.status !== "accepts" || !pubkey) return result;
      const next = await publishServerList(pubkey, relaysRef.current, [clean], []);
      setProfileList(next);
      return result;
    },
    [checkServer, pubkey],
  );

  const removeServer = useCallback(
    async (url: string) => {
      try {
        const legacy = readLegacyList().filter((item) => item !== url);
        localStorage.setItem(LEGACY_LIST_KEY, JSON.stringify(legacy));
      } catch {
        // ignore
      }
      if (!pubkey) return;
      const next = await publishServerList(pubkey, relaysRef.current, [], [url]);
      setProfileList(next);
    },
    [pubkey],
  );

  const requireUploadServers = useCallback(async () => {
    await loadedRef.current;
    if (uploadServers.length > 0) return uploadServers;
    return new Promise<string[]>((resolve, reject) => {
      waiters.current.push({ resolve, reject });
      setChooserOpen(true);
    });
  }, [uploadServers]);

  const closeChooser = useCallback(() => {
    setChooserOpen(false);
    setChooserDismissed(true);
    if (uploadServers.length > 0) return;
    const pending = waiters.current;
    waiters.current = [];
    pending.forEach((w) =>
      w.reject(new Error("Choose a storage server to save large pages and files.")),
    );
  }, [uploadServers]);

  const openChooser = useCallback(() => setChooserOpen(true), []);

  const value = useMemo<BlossomContextType>(
    () => ({
      servers: uploadServers,
      selectedServer,
      listedServers,
      allServers,
      loading,
      needsServerChoice,
      checks,
      selectServer,
      addServer,
      removeServer,
      checkServer,
      openChooser,
      requireUploadServers,
    }),
    [
      uploadServers,
      selectedServer,
      listedServers,
      allServers,
      loading,
      needsServerChoice,
      checks,
      selectServer,
      addServer,
      removeServer,
      checkServer,
      openChooser,
      requireUploadServers,
    ],
  );

  return (
    <BlossomContext.Provider value={value}>
      {children}
      {pubkey && !buildOverride && (
        <ChooseStorageServerDialog open={chooserOpen} onClose={closeChooser} />
      )}
    </BlossomContext.Provider>
  );
}

export function useBlossomServers() {
  return useContext(BlossomContext);
}

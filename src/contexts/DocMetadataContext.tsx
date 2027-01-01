import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { useUser } from "./UserContext";
import { useRelays } from "./RelayContext";
import { signerManager } from "../signer";
import { fetchAllDocMetadata, saveDocMetadata, saveRoster, saveSharedLayout, metadataEqual, type DocMetadata } from "../nostr/docMetadata";
import { loadAllLocalEvents } from "../lib/localStore";
import { parseRootAddress } from "../nostr/sharedDoc";
import { normalizePageLayout, type PageLayout } from "../lib/docLayout";

interface DocMetadataContextValue {
  docTags: Map<string, string[]>;
  docTitles: Map<string, string>;
  docSharedAs: Map<string, string>;
  docLayouts: Map<string, PageLayout>;
  allTags: string[];
  selectedTag: string | null;
  setSelectedTag: (tag: string | null) => void;
  setDocTags: (address: string, tags: string[]) => Promise<void>;
  setDocTitle: (address: string, title: string) => Promise<void>;
  setDocLayout: (address: string, layout: PageLayout) => Promise<void>;
  setDocSharedAs: (address: string, sharedAs: string) => Promise<void>;
  /** Re-home a document's metadata when its address changes (legacy upgrade). */
  moveDocMetadata: (
    from: string,
    to: string,
    overrides?: Partial<DocMetadata>,
  ) => Promise<void>;
  loading: boolean;
}

const DocMetadataContext = createContext<DocMetadataContextValue | undefined>(
  undefined,
);

export const DocMetadataProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { user } = useUser();
  const { relays } = useRelays();
  // Full metadata kept internally so per-field setters preserve viewKey/editKey/etc.
  const [metadataMap, setMetadataMap] = useState<Map<string, DocMetadata>>(new Map());
  // Changes made one right after another must build on each other, not on what the last render had.
  const metadataRef = useRef(metadataMap);
  const updateMetadata = (change: (prev: Map<string, DocMetadata>) => Map<string, DocMetadata>) => {
    metadataRef.current = change(metadataRef.current);
    setMetadataMap(metadataRef.current);
  };
  const [docTagsState, setDocTagsState] = useState<Map<string, string[]>>(new Map());
  const [docTitles, setDocTitlesState] = useState<Map<string, string>>(new Map());
  const [docSharedAs, setDocSharedAsState] = useState<Map<string, string>>(new Map());
  const [docLayouts, setDocLayoutsState] = useState<Map<string, PageLayout>>(new Map());
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // viewKey per document address, from the local store. Lets us decrypt the
  // owner's shareable v2 roster (encrypted with the viewKey, not the owner key).
  const viewKeysRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    if (!user) {
      updateMetadata(() => new Map());
      setDocTagsState(new Map());
      setDocTitlesState(new Map());
      setDocSharedAsState(new Map());
      setDocLayoutsState(new Map());
      viewKeysRef.current = new Map();
      return;
    }

    (async () => {
      setLoading(true);
      try {
        const signer = await signerManager.getSigner();
        if (!signer) return;
        const pubkey = await signer.getPublicKey();

        // Cache the viewKeys we already hold locally so the owner's v2 roster
        // (viewKey-encrypted) can be decrypted alongside self-encrypted metadata.
        try {
          const entries = await loadAllLocalEvents();
          const viewKeys = new Map<string, string>();
          for (const e of entries) {
            if (e.viewKey) viewKeys.set(e.address, e.viewKey);
          }
          viewKeysRef.current = viewKeys;
        } catch {
          // local store unavailable — proceed with self-encrypted metadata only
        }

        const metadata = await fetchAllDocMetadata(relays, pubkey, viewKeysRef.current);
        updateMetadata(() => metadata);
        const tagsMap = new Map<string, string[]>();
        const titlesMap = new Map<string, string>();
        const sharedAsMap = new Map<string, string>();
        const layoutsMap = new Map<string, PageLayout>();
        for (const [address, meta] of metadata) {
          if (meta.tags && meta.tags.length > 0) {
            tagsMap.set(address, meta.tags);
            const parts = address.split(":");
            if (parts.length >= 3) {
              tagsMap.set(parts.slice(2).join(":"), meta.tags);
            }
            if (meta.sharedAs) {
              tagsMap.set(meta.sharedAs, meta.tags);
              const sharedParts = meta.sharedAs.split(":");
              if (sharedParts.length >= 3) {
                tagsMap.set(sharedParts.slice(2).join(":"), meta.tags);
              }
            }
          }
          if (meta.title) {
            titlesMap.set(address, meta.title);
            const parts = address.split(":");
            if (parts.length >= 3) {
              titlesMap.set(parts.slice(2).join(":"), meta.title);
            }
            if (meta.sharedAs) {
              titlesMap.set(meta.sharedAs, meta.title);
              const sharedParts = meta.sharedAs.split(":");
              if (sharedParts.length >= 3) {
                titlesMap.set(sharedParts.slice(2).join(":"), meta.title);
              }
            }
          }
          if (meta.layout) {
            const layout = normalizePageLayout(meta.layout);
            layoutsMap.set(address, layout);
            const parts = address.split(":");
            if (parts.length >= 3) {
              layoutsMap.set(parts.slice(2).join(":"), layout);
            }
            if (meta.sharedAs) {
              layoutsMap.set(meta.sharedAs, layout);
              const sharedParts = meta.sharedAs.split(":");
              if (sharedParts.length >= 3) {
                layoutsMap.set(sharedParts.slice(2).join(":"), layout);
              }
            }
          }
          if (meta.sharedAs) {
            sharedAsMap.set(address, meta.sharedAs);
            const parts = address.split(":");
            if (parts.length >= 3) {
              sharedAsMap.set(parts.slice(2).join(":"), meta.sharedAs);
            }
          }
        }
        setDocTagsState(tagsMap);
        setDocTitlesState(titlesMap);
        setDocSharedAsState(sharedAsMap);
        setDocLayoutsState(layoutsMap);
      } catch (err) {
        console.error("Failed to fetch doc metadata:", err);
      } finally {
        setLoading(false);
      }
    })();
  }, [user, relays]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const tags of docTagsState.values()) {
      for (const tag of tags) {
        if (tag) set.add(tag.trim().toLowerCase().replace(/^#/, ""));
      }
    }
    return Array.from(set).sort();
  }, [docTagsState]);

  const setDocTags = async (address: string, tags: string[]) => {
    const cleanTags = tags.map((t) => t.trim().toLowerCase().replace(/^#/, "")).filter(Boolean);
    const existing = metadataRef.current.get(address) ?? { tags: [] };
    const newMeta: DocMetadata = { ...existing, tags: cleanTags };
    // Skip the sign+publish (and its signer prompt) when nothing changed.
    if (!metadataEqual(existing, newMeta)) {
      const viewKey = existing.viewKey ?? viewKeysRef.current.get(address);
      const parsed = parseRootAddress(address);
      if (existing.members && viewKey && parsed) {
        // v2 group doc: the owner's metadata IS the shareable roster, so tags
        // must be written viewKey-encrypted with the member list preserved.
        await saveRoster(parsed.owner, parsed.d, viewKey, {
          ...existing,
          v: 2,
          tags: cleanTags,
          members: existing.members,
        }, relays, parsed.kind);
      } else {
        await saveDocMetadata(address, newMeta, relays);
      }
    }
    updateMetadata((prev) => {
      const next = new Map(prev);
      next.set(address, newMeta);
      return next;
    });
    setDocTagsState((prev) => {
      const next = new Map(prev);
      const parts = address.split(":");
      const dTag = parts.length >= 3 ? parts.slice(2).join(":") : null;

      if (cleanTags.length === 0) {
        next.delete(address);
        if (dTag) next.delete(dTag);
      } else {
        next.set(address, cleanTags);
        if (dTag) next.set(dTag, cleanTags);
      }
      return next;
    });
  };

  const setDocTitle = async (address: string, title: string) => {
    const existing = metadataRef.current.get(address) ?? { tags: [] };
    const newMeta: DocMetadata = { ...existing, title: title || undefined };
    if (!metadataEqual(existing, newMeta)) {
      const viewKey = existing.viewKey ?? viewKeysRef.current.get(address);
      const parsed = parseRootAddress(address);
      if (existing.members && viewKey && parsed) {
        await saveRoster(parsed.owner, parsed.d, viewKey, {
          ...existing,
          v: 2,
          title: title || undefined,
          members: existing.members,
        }, relays, parsed.kind);
      } else {
        await saveDocMetadata(address, newMeta, relays);
      }
    }
    updateMetadata((prev) => {
      const next = new Map(prev);
      next.set(address, newMeta);
      return next;
    });
    setDocTitlesState((prev) => {
      const next = new Map(prev);
      if (!title) next.delete(address);
      else next.set(address, title);
      return next;
    });
  };

  const setDocLayout = async (address: string, layout: PageLayout) => {
    const existing = metadataRef.current.get(address) ?? { tags: [] };
    const newMeta: DocMetadata = { ...existing, layout };
    if (!metadataEqual(existing, newMeta)) {
      const viewKey = existing.viewKey ?? viewKeysRef.current.get(address);
      const parsed = parseRootAddress(address);
      const isOwner = !!user?.pubkey && !!parsed && user.pubkey === parsed.owner;
      if (viewKey && parsed && isOwner) {
        await saveSharedLayout(parsed.owner, parsed.d, viewKey, layout, relays, parsed.kind);
      } else {
        await saveDocMetadata(address, newMeta, relays);
      }
    }
    updateMetadata((prev) => {
      const next = new Map(prev);
      next.set(address, newMeta);
      return next;
    });
    setDocLayoutsState((prev) => {
      const next = new Map(prev);
      next.set(address, layout);
      const parts = address.split(":");
      if (parts.length >= 3) next.set(parts.slice(2).join(":"), layout);
      if (existing.sharedAs) {
        next.set(existing.sharedAs, layout);
        const sharedParts = existing.sharedAs.split(":");
        if (sharedParts.length >= 3) {
          next.set(sharedParts.slice(2).join(":"), layout);
        }
      }
      return next;
    });
  };

  const setDocSharedAs = async (address: string, sharedAs: string) => {
    const existing = metadataRef.current.get(address) ?? { tags: [] };
    const newMeta: DocMetadata = { ...existing, sharedAs };
    if (!metadataEqual(existing, newMeta)) await saveDocMetadata(address, newMeta, relays);
    updateMetadata((prev) => {
      const next = new Map(prev);
      next.set(address, newMeta);
      return next;
    });
    setDocSharedAsState((prev) => {
      const next = new Map(prev);
      next.set(address, sharedAs);
      const parts = address.split(":");
      if (parts.length >= 3) {
        next.set(parts.slice(2).join(":"), sharedAs);
      }
      return next;
    });
  };

  const moveDocMetadata = async (
    from: string,
    to: string,
    overrides?: Partial<DocMetadata>,
  ) => {
    const existing = metadataRef.current.get(from);
    if (!existing && !overrides) return;
    // One write with every field: calling the per-field setters back to back
    // would each start from stale state and drop the others' changes.
    const meta: DocMetadata = { ...(existing ?? { tags: [] }), ...overrides };
    await saveDocMetadata(to, meta, relays);
    const copy = <T,>(map: Map<string, T>, value: T | undefined) => {
      const next = new Map(map);
      if (value === undefined) next.delete(to);
      else next.set(to, value);
      return next;
    };
    updateMetadata((prev) => copy(prev, meta));
    setDocTagsState((prev) =>
      copy(prev, meta.tags.length > 0 ? meta.tags : undefined),
    );
    setDocTitlesState((prev) => copy(prev, meta.title));
    setDocLayoutsState((prev) =>
      copy(prev, meta.layout ? normalizePageLayout(meta.layout) : undefined),
    );
    setDocSharedAsState((prev) => copy(prev, meta.sharedAs));
  };

  return (
    <DocMetadataContext.Provider
      value={{
        docTags: docTagsState,
        docTitles,
        docSharedAs,
        docLayouts,
        allTags,
        selectedTag,
        setSelectedTag,
        setDocTags,
        setDocTitle,
        setDocLayout,
        setDocSharedAs,
        moveDocMetadata,
        loading,
      }}
    >
      {children}
    </DocMetadataContext.Provider>
  );
};

export const useDocMetadata = () => {
  const context = useContext(DocMetadataContext);
  if (!context)
    throw new Error("useDocMetadata must be used within a DocMetadataProvider");
  return context;
};

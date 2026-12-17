import { useEffect, useMemo, useState } from "react";
import { Box, Button, Typography, ListItemButton, Chip, alpha } from "@mui/material";
import { useDocumentContext } from "../contexts/DocumentContext.tsx";
import { useSharedPages } from "../contexts/SharedDocsContext.tsx";
import { usePublished } from "../contexts/PublishedContext.tsx";
import { useNavigate, useLocation } from "react-router-dom";
import { loadTrashedEvents } from "../lib/localStore.ts";
import { useDocMetadata } from "../contexts/DocMetadataContext.tsx";
import { getDocumentTags, isDocSharedByMe } from "./AllPagesView.tsx";
import type { DocumentHistory } from "../lib/docSearch";
import FolderOpenIcon from "@mui/icons-material/FolderOpen";
import { useLocalFiles } from "../contexts/LocalFilesContext";
import { isDesktopApp } from "../lib/platform";
import TrashDialog from "./TrashDialog.tsx";
import UserMenu from "./UserMenu";
import PagesLogo from "./PagesLogo";

export default function DocumentList({
  onEdit,
}: {
  onEdit: (docId: string | null) => void;
}) {
  const {
    visibleDocuments,
    visitedDocuments,
    setSelectedDocumentId,
    localOnlyAddresses,
    getDocumentKeys,
  } = useDocumentContext();
  const { sharedDocuments, getKeys } = useSharedPages();
  const { publishedDocuments } = usePublished();
  const { docTags, docSharedAs, selectedTag, setSelectedTag } = useDocMetadata();
  const { openFile } = useLocalFiles();
  const navigate = useNavigate();
  const location = useLocation();
  const isHome = location.pathname === "/";
  const workspaceFilter = new URLSearchParams(location.search).get("workspace") ?? "all";
  const [trashOpen, setTrashOpen] = useState(false);
  const [trashCount, setTrashCount] = useState(0);

  // Tags belonging to currently selected workspace
  const currentWorkspaceTags = useMemo(() => {
    const tagSet = new Set<string>();
    const list: { address: string; history?: DocumentHistory }[] = [];

    if (workspaceFilter === "all") {
      visibleDocuments.forEach((history, address) => list.push({ address, history }));
      sharedDocuments.forEach((history, address) => list.push({ address, history }));
      visitedDocuments.forEach((history, address) => {
        if (!sharedDocuments.has(address)) list.push({ address, history });
      });
      publishedDocuments.forEach((history, address) => list.push({ address, history }));
    } else if (workspaceFilter === "device") {
      visibleDocuments.forEach((history, address) => {
        const isLocal = localOnlyAddresses.has(address) || !history.versions.at(-1)?.event.sig;
        if (isLocal) list.push({ address, history });
      });
    } else if (workspaceFilter === "personal") {
      visibleDocuments.forEach((history, address) => {
        const isLocal = localOnlyAddresses.has(address) || !history.versions.at(-1)?.event.sig;
        if (!isLocal) list.push({ address, history });
      });
    } else if (workspaceFilter === "shared") {
      visibleDocuments.forEach((history, address) => {
        if (isDocSharedByMe(address, docSharedAs, getKeys, getDocumentKeys)) {
          list.push({ address, history });
        }
      });
      sharedDocuments.forEach((history, address) => {
        list.push({ address, history });
      });
    } else if (workspaceFilter === "visited") {
      visitedDocuments.forEach((history, address) => {
        if (!sharedDocuments.has(address)) list.push({ address, history });
      });
    } else if (workspaceFilter === "published") {
      publishedDocuments.forEach((history, address) => list.push({ address, history }));
    }

    for (const item of list) {
      const tags = getDocumentTags(item.address, docTags, item.history);
      for (const t of tags) tagSet.add(t);
    }

    return Array.from(tagSet).filter(Boolean).sort();
  }, [
    workspaceFilter,
    visibleDocuments,
    sharedDocuments,
    visitedDocuments,
    publishedDocuments,
    docTags,
    docSharedAs,
    getKeys,
    getDocumentKeys,
    localOnlyAddresses,
  ]);

  const selectWorkspace = (
    filter: "all" | "device" | "personal" | "shared" | "visited" | "published"
  ) => {
    setSelectedDocumentId(null);
    setSelectedTag(null);
    onEdit(null);
    const nextUrl = filter === "all" ? "/" : `/?workspace=${filter}`;
    navigate(nextUrl);
  };

  const selectTag = (tag: string) => {
    setSelectedDocumentId(null);
    onEdit(null);
    const norm = tag.trim().toLowerCase().replace(/^#/, "");
    const nextTag = selectedTag?.toLowerCase() === norm ? null : norm;
    setSelectedTag(nextTag);
    const params = new URLSearchParams(location.search);
    if (workspaceFilter !== "all") {
      params.set("workspace", workspaceFilter);
    } else {
      params.delete("workspace");
    }
    if (nextTag) {
      params.set("tag", nextTag);
    } else {
      params.delete("tag");
    }
    params.delete("tags");
    const searchStr = params.toString();
    navigate(searchStr ? `/?${searchStr}` : "/");
  };

  const refreshTrashCount = () => {
    loadTrashedEvents().then((items) => setTrashCount(items.length)).catch(() => {});
  };

  useEffect(() => {
    refreshTrashCount();
  }, []);

  return (
    <Box
      sx={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        pt: 3,
        px: 1,
      }}
    >
      <Box
        onClick={() => {
          setSelectedDocumentId(null);
          setSelectedTag(null);
          onEdit(null);
          navigate("/");
        }}
        sx={{
          display: "flex",
          justifyContent: "flex-start",
          alignItems: "center",
          px: 1,
          pt: 1,
          pb: 1.5,
          flexShrink: 0,
          cursor: "pointer",
          userSelect: "none",
        }}
      >
        <PagesLogo size={100} />
      </Box>

      {isDesktopApp() && (
        <Box sx={{ px: 1.5, pb: 1, flexShrink: 0 }}>
          <Button
            fullWidth
            size="small"
            variant="outlined"
            color="secondary"
            startIcon={<FolderOpenIcon />}
            onClick={() => void openFile()}
            sx={{ justifyContent: "flex-start" }}
          >
            Open file
          </Button>
        </Box>
      )}

      <Box sx={{ px: 1.5, pb: 0.5, flexShrink: 0 }}>
        <Typography
          variant="caption"
          sx={{
            display: "block",
            px: 1,
            pt: 0.5,
            pb: 0.75,
            fontSize: "0.68rem",
            fontWeight: 700,
            letterSpacing: "0.08em",
            color: "text.disabled",
            textTransform: "uppercase",
          }}
        >
          Workspace
        </Typography>

        <ListItemButton
          onClick={() => selectWorkspace("all")}
          sx={{
            borderRadius: 1,
            py: 0.65,
            px: 1.25,
            mb: 0.4,
            bgcolor: isHome && workspaceFilter === "all" && !selectedTag ? "secondary.main" : "transparent",
            color: isHome && workspaceFilter === "all" && !selectedTag ? "secondary.contrastText" : "text.primary",
            "&:hover": {
              bgcolor: isHome && workspaceFilter === "all" && !selectedTag ? "secondary.main" : (t) => alpha(t.palette.secondary.main, 0.08),
            },
            transition: "all 0.15s ease",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
            <Box
              sx={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                bgcolor: isHome && !selectedTag ? "currentColor" : "secondary.main",
              }}
            />
            <Typography variant="body2" sx={{ fontWeight: isHome && !selectedTag ? 700 : 500, fontSize: "0.82rem" }}>
              All pages
            </Typography>
          </Box>
        </ListItemButton>

        <ListItemButton
          onClick={() => selectWorkspace("device")}
          sx={{
            borderRadius: 1,
            py: 0.55,
            px: 1.25,
            mb: 0.3,
            bgcolor: workspaceFilter === "device" && !selectedTag ? (t) => alpha(t.palette.secondary.main, 0.18) : "transparent",
            color: workspaceFilter === "device" && !selectedTag ? "secondary.main" : "text.secondary",
            "&:hover": {
              bgcolor: (t) => alpha(t.palette.secondary.main, 0.08),
              color: "text.primary",
            },
            transition: "all 0.15s ease",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
            <Box
              sx={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                bgcolor: workspaceFilter === "device" && !selectedTag ? "secondary.main" : (t) => alpha(t.palette.text.primary, 0.35),
              }}
            />
            <Typography variant="body2" sx={{ fontWeight: workspaceFilter === "device" && !selectedTag ? 700 : 500, fontSize: "0.82rem" }}>
              Device
            </Typography>
          </Box>
        </ListItemButton>

        <ListItemButton
          onClick={() => selectWorkspace("personal")}
          sx={{
            borderRadius: 1,
            py: 0.55,
            px: 1.25,
            mb: 0.3,
            bgcolor: workspaceFilter === "personal" && !selectedTag ? (t) => alpha(t.palette.secondary.main, 0.18) : "transparent",
            color: workspaceFilter === "personal" && !selectedTag ? "secondary.main" : "text.secondary",
            "&:hover": {
              bgcolor: (t) => alpha(t.palette.secondary.main, 0.08),
              color: "text.primary",
            },
            transition: "all 0.15s ease",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
            <Box
              sx={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                bgcolor: workspaceFilter === "personal" && !selectedTag ? "secondary.main" : (t) => alpha(t.palette.text.primary, 0.35),
              }}
            />
            <Typography variant="body2" sx={{ fontWeight: workspaceFilter === "personal" && !selectedTag ? 700 : 500, fontSize: "0.82rem" }}>
              Personal
            </Typography>
          </Box>
        </ListItemButton>

        <ListItemButton
          onClick={() => selectWorkspace("shared")}
          sx={{
            borderRadius: 1,
            py: 0.55,
            px: 1.25,
            mb: 0.3,
            bgcolor: workspaceFilter === "shared" && !selectedTag ? (t) => alpha(t.palette.secondary.main, 0.18) : "transparent",
            color: workspaceFilter === "shared" && !selectedTag ? "secondary.main" : "text.secondary",
            "&:hover": {
              bgcolor: (t) => alpha(t.palette.secondary.main, 0.08),
              color: "text.primary",
            },
            transition: "all 0.15s ease",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
            <Box
              sx={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                bgcolor: workspaceFilter === "shared" && !selectedTag ? "secondary.main" : (t) => alpha(t.palette.text.primary, 0.35),
              }}
            />
            <Typography variant="body2" sx={{ fontWeight: workspaceFilter === "shared" && !selectedTag ? 700 : 500, fontSize: "0.82rem" }}>
              Shared
            </Typography>
          </Box>
        </ListItemButton>

        <ListItemButton
          onClick={() => selectWorkspace("visited")}
          sx={{
            borderRadius: 1,
            py: 0.55,
            px: 1.25,
            mb: 0.3,
            bgcolor: workspaceFilter === "visited" && !selectedTag ? (t) => alpha(t.palette.secondary.main, 0.18) : "transparent",
            color: workspaceFilter === "visited" && !selectedTag ? "secondary.main" : "text.secondary",
            "&:hover": {
              bgcolor: (t) => alpha(t.palette.secondary.main, 0.08),
              color: "text.primary",
            },
            transition: "all 0.15s ease",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
            <Box
              sx={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                bgcolor: workspaceFilter === "visited" && !selectedTag ? "secondary.main" : (t) => alpha(t.palette.text.primary, 0.35),
              }}
            />
            <Typography variant="body2" sx={{ fontWeight: workspaceFilter === "visited" && !selectedTag ? 700 : 500, fontSize: "0.82rem" }}>
              Visited
            </Typography>
          </Box>
        </ListItemButton>

        <ListItemButton
          onClick={() => selectWorkspace("published")}
          sx={{
            borderRadius: 1,
            py: 0.55,
            px: 1.25,
            mb: 0.3,
            bgcolor: workspaceFilter === "published" && !selectedTag ? (t) => alpha(t.palette.secondary.main, 0.18) : "transparent",
            color: workspaceFilter === "published" && !selectedTag ? "secondary.main" : "text.secondary",
            "&:hover": {
              bgcolor: (t) => alpha(t.palette.secondary.main, 0.08),
              color: "text.primary",
            },
            transition: "all 0.15s ease",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
            <Box
              sx={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                bgcolor: workspaceFilter === "published" && !selectedTag ? "secondary.main" : (t) => alpha(t.palette.text.primary, 0.35),
              }}
            />
            <Typography variant="body2" sx={{ fontWeight: workspaceFilter === "published" && !selectedTag ? 700 : 500, fontSize: "0.82rem" }}>
              Published
            </Typography>
          </Box>
        </ListItemButton>

        <ListItemButton
          onClick={() => setTrashOpen(true)}
          sx={{
            borderRadius: 1,
            py: 0.55,
            px: 1.25,
            mb: 0.3,
            color: "text.secondary",
            "&:hover": {
              bgcolor: (t) => alpha(t.palette.secondary.main, 0.08),
              color: "text.primary",
            },
            transition: "all 0.15s ease",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
              <Box
                sx={{
                  width: 6,
                  height: 6,
                  borderRadius: "50%",
                  bgcolor: (t) => alpha(t.palette.text.primary, 0.35),
                }}
              />
              <Typography variant="body2" sx={{ fontWeight: 500, fontSize: "0.82rem" }}>
                Trash
              </Typography>
            </Box>
            {trashCount > 0 && (
              <Chip
                label={trashCount}
                size="small"
                sx={{
                  height: 16,
                  fontSize: "0.62rem",
                  bgcolor: (t) => alpha(t.palette.text.primary, 0.08),
                  color: "text.secondary",
                  fontWeight: 600,
                  "& .MuiChip-label": { px: 0.5 },
                }}
              />
            )}
          </Box>
        </ListItemButton>
      </Box>

      {/* ── Workspace Tags in Sidebar ── */}
      {currentWorkspaceTags.length > 0 && (
        <Box sx={{ px: 1.5, pt: 1, pb: 0.5, flexShrink: 0 }}>
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", px: 1, pt: 0.5, pb: 0.5 }}>
            <Typography
              variant="caption"
              sx={{
                fontSize: "0.68rem",
                fontWeight: 700,
                letterSpacing: "0.08em",
                color: "text.disabled",
                textTransform: "uppercase",
              }}
            >
              Tags ({currentWorkspaceTags.length})
            </Typography>
            {selectedTag && (
              <Typography
                variant="caption"
                onClick={() => {
                  setSelectedTag(null);
                  const params = new URLSearchParams(location.search);
                  params.delete("tag");
                  params.delete("tags");
                  const searchStr = params.toString();
                  navigate(searchStr ? `/?${searchStr}` : "/");
                }}
                sx={{
                  fontSize: "0.68rem",
                  fontWeight: 600,
                  color: "secondary.main",
                  cursor: "pointer",
                  "&:hover": { textDecoration: "underline" },
                }}
              >
                Clear
              </Typography>
            )}
          </Box>
          <Box sx={{ display: "flex", flexDirection: "column", gap: 0.25, maxHeight: 180, overflowY: "auto" }}>
            {currentWorkspaceTags.map((tag) => {
              const normTag = tag.trim().toLowerCase().replace(/^#/, "");
              const isTagActive = selectedTag?.toLowerCase() === normTag;
              return (
                <ListItemButton
                  key={tag}
                  onClick={() => selectTag(tag)}
                  sx={{
                    borderRadius: 1,
                    py: 0.4,
                    px: 1.25,
                    bgcolor: isTagActive ? (t) => alpha(t.palette.secondary.main, 0.18) : "transparent",
                    color: isTagActive ? "secondary.main" : "text.secondary",
                    "&:hover": {
                      bgcolor: (t) => alpha(t.palette.secondary.main, 0.08),
                      color: "text.primary",
                    },
                    transition: "all 0.15s ease",
                  }}
                >
                  <Typography variant="body2" sx={{ fontSize: "0.8rem", fontWeight: isTagActive ? 700 : 500 }}>
                    #{tag}
                  </Typography>
                </ListItemButton>
              );
            })}
          </Box>
        </Box>
      )}

      <Box sx={{ flex: 1 }} />

      <Box
        sx={{
          px: 1.75,
          py: 1.25,
          minHeight: 54,
          boxSizing: "border-box",
          borderTop: "1px solid",
          borderColor: "divider",
          flexShrink: 0,
        }}
      >
        <UserMenu triggerMode="pill" />
      </Box>

      <TrashDialog
        open={trashOpen}
        onClose={() => {
          setTrashOpen(false);
          refreshTrashCount();
        }}
      />
    </Box>
  );
}

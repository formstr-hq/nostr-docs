import { useState } from "react";
import { Box, Chip, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Tooltip, Typography, alpha } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import ComputerOutlinedIcon from "@mui/icons-material/ComputerOutlined";
import FolderOpenIcon from "@mui/icons-material/FolderOpen";
import MoreHorizIcon from "@mui/icons-material/MoreHoriz";
import { useNavigate } from "react-router-dom";
import { forgetLocalFile, updateLocalFile, type LocalFileEntry } from "../lib/localFiles";
import { revealFile } from "../lib/platform";
import { FileSyncIcon, useFileSync } from "./FileSyncButton";

/** When the card's file was last saved or opened here, in seconds (pages sort by their events' times). */
// eslint-disable-next-line react-refresh/only-export-components
export const fileTime = (entry: LocalFileEntry) => Math.floor(Math.max(entry.openedAt, entry.savedAt ?? 0) / 1000);

function ago(ms: number): string {
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(ms).toLocaleDateString();
}

/** Desktop: a document on this computer, in the same grid as pages. */
export default function LocalFileCard({ entry }: { entry: LocalFileEntry }) {
  const navigate = useNavigate();
  const sync = useFileSync(entry);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = () => navigate(`/file/${entry.id}`);
  const folder = entry.path.replace(/[\\/][^\\/]*$/, "");
  const saved = (entry.savedAt ?? 0) > entry.openedAt;

  return (
    <Box
      data-testid="local-file-card"
      role="button"
      tabIndex={0}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target === event.currentTarget) open();
      }}
      sx={{
        borderRadius: 2,
        bgcolor: "background.paper",
        border: "1px solid",
        borderColor: "divider",
        p: { xs: 2.25, sm: 2.5 },
        minHeight: { xs: 160, sm: 190 },
        minWidth: 0,
        maxWidth: "100%",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        cursor: "pointer",
        transition: "transform 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease",
        "&:hover": {
          transform: "translateY(-3px)",
          borderColor: "secondary.main",
          boxShadow: (t) => `0 8px 24px ${alpha(t.palette.common.black, 0.25)}`,
        },
      }}
    >
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Tooltip title={`${entry.format.toUpperCase()} file on this computer`}>
          <Box
            sx={{
              height: 32,
              minWidth: 32,
              px: 0.75,
              borderRadius: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: "0.62rem",
              fontWeight: 800,
              letterSpacing: "0.04em",
              color: "secondary.main",
              bgcolor: (t) => alpha(t.palette.secondary.main, 0.1),
            }}
          >
            {entry.format.toUpperCase()}
          </Box>
        </Tooltip>
        <IconButton
          size="small"
          aria-label={`More for ${entry.name}`}
          onClick={(event) => {
            event.stopPropagation();
            setAnchor(event.currentTarget);
          }}
          sx={{ color: "text.secondary", p: 0.5 }}
        >
          <MoreHorizIcon sx={{ fontSize: 18 }} />
        </IconButton>
      </Box>

      <Box sx={{ my: 1.5, minWidth: 0 }}>
        <Typography
          variant="subtitle1"
          sx={{
            fontWeight: 700,
            fontSize: "1.02rem",
            lineHeight: 1.35,
            color: "text.primary",
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
            overflowWrap: "anywhere",
            mb: 1,
          }}
        >
          {entry.name.replace(/\.[^.]+$/, "")}
        </Typography>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
          <Chip
            icon={<ComputerOutlinedIcon sx={{ fontSize: "14px !important" }} />}
            label="On this computer"
            size="small"
            sx={{
              height: 20,
              fontSize: "0.68rem",
              borderRadius: 0.5,
              flexShrink: 0,
              bgcolor: (t) => alpha(t.palette.text.primary, 0.05),
              color: "text.secondary",
            }}
          />
          <Typography variant="caption" noWrap color="text.disabled" title={entry.path} sx={{ minWidth: 0 }}>
            {folder}
          </Typography>
        </Box>
      </Box>

      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          color: "text.secondary",
          fontSize: "0.72rem",
          pt: 1,
          borderTop: "1px solid",
          borderColor: (t) => alpha(t.palette.text.primary, 0.04),
        }}
      >
        <span>
          {saved ? "Saved" : "Opened"} {ago(Math.max(entry.openedAt, entry.savedAt ?? 0))}
        </span>
        {sync.state !== "off" && (
          <Tooltip title={sync.state === "synced" ? "A copy is kept in your account" : sync.detail}>
            <Box
              sx={{
                display: "inline-flex",
                alignItems: "center",
                gap: 0.5,
                color: sync.state === "failed" ? "error.main" : "secondary.main",
              }}
            >
              <FileSyncIcon state={sync.state} size={15} />
              <span>
                {sync.state === "synced"
                  ? "In your account"
                  : sync.state === "failed"
                    ? "Sync failed"
                    : sync.state === "syncing"
                      ? "Syncing…"
                      : "Not synced yet"}
              </span>
            </Box>
          </Tooltip>
        )}
      </Box>

      <Menu
        anchorEl={anchor}
        open={!!anchor}
        onClose={() => setAnchor(null)}
        onClick={(event) => event.stopPropagation()}
      >
        <MenuItem
          onClick={() => {
            setAnchor(null);
            void revealFile(entry.path);
          }}
        >
          <ListItemIcon>
            <FolderOpenIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Show in folder" />
        </MenuItem>
        <MenuItem
          onClick={() => {
            setAnchor(null);
            if (entry.upload) {
              updateLocalFile(entry.id, { upload: undefined });
            } else {
              // The copy is made from the open document: open it with syncing on.
              updateLocalFile(entry.id, { upload: true });
              open();
            }
          }}
        >
          <ListItemIcon>
            <FileSyncIcon state={entry.upload ? "off" : "synced"} size={20} />
          </ListItemIcon>
          <ListItemText
            primary={entry.upload ? "Stop keeping a copy in my account" : "Keep a copy in my account"}
            secondary={entry.upload ? "The copy already there stays" : "Opens it and uploads it, encrypted"}
          />
        </MenuItem>
        <MenuItem
          onClick={() => {
            setAnchor(null);
            forgetLocalFile(entry.id);
          }}
        >
          <ListItemIcon>
            <CloseIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Remove from this list" secondary="The file stays where it is" />
        </MenuItem>
      </Menu>
    </Box>
  );
}

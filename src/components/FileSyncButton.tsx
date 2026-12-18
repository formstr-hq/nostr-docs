import { useState, useSyncExternalStore } from "react";
import { Box, Button, CircularProgress, Divider, Menu, Switch, Typography } from "@mui/material";
import CloudDoneOutlinedIcon from "@mui/icons-material/CloudDoneOutlined";
import CloudOffOutlinedIcon from "@mui/icons-material/CloudOffOutlined";
import CloudSyncOutlinedIcon from "@mui/icons-material/CloudSyncOutlined";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import { onLocalFiles, setSyncAllFiles, syncAllFiles, type LocalFileEntry } from "../lib/localFiles";
import { cloudSyncStatus, onCloudSyncStatus } from "../lib/storage/cloudSync";
import { useUser } from "../contexts/UserContext";

export type FileSyncState = "off" | "syncing" | "synced" | "waiting" | "failed";

/** Where a file on this computer stands with the user's account. */
// eslint-disable-next-line react-refresh/only-export-components
export function useFileSync(entry: LocalFileEntry): { state: FileSyncState; detail: string; at?: number } {
  const status = useSyncExternalStore(onCloudSyncStatus, () => cloudSyncStatus(entry.id));
  const { user } = useUser();
  if (!entry.upload) return { state: "off", detail: "Only on this computer" };
  if (!user) return { state: "waiting", detail: "Sign in to sync" };
  if (status?.state === "uploading") return { state: "syncing", detail: "Syncing…" };
  if (status?.state === "failed") return { state: "failed", detail: status.error };
  if (status?.state === "uploaded") return { state: "synced", detail: "Synced", at: status.at };
  if (entry.cloud && !entry.cloud.owed) return { state: "synced", detail: "Synced" };
  return { state: "waiting", detail: "Syncs when you open it" };
}

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function FileSyncIcon({ state, size = 16 }: { state: FileSyncState; size?: number }) {
  const sx = { fontSize: size };
  if (state === "syncing") return <CircularProgress size={size - 4} color="inherit" thickness={5} />;
  if (state === "synced") return <CloudDoneOutlinedIcon sx={sx} />;
  if (state === "failed") return <ErrorOutlineIcon sx={sx} />;
  if (state === "waiting") return <CloudSyncOutlinedIcon sx={sx} />;
  return <CloudOffOutlinedIcon sx={sx} />;
}

/**
 * The file's sync with the account, in the file's top bar: what is true now, and a menu that explains it and
 * turns it on or off.
 */
export default function FileSyncButton({
  entry,
  onChange,
  onRetry,
  onOpenPage,
}: {
  entry: LocalFileEntry;
  onChange: (on: boolean) => void;
  onRetry: () => void;
  /** Opens the copy in the account, once there is one. */
  onOpenPage?: () => void;
}) {
  const { state, detail, at } = useFileSync(entry);
  const all = useSyncExternalStore(onLocalFiles, syncAllFiles);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const label =
    state === "synced" && at ? `Synced ${time(at)}` : state === "failed" ? "Sync failed" : detail;

  return (
    <>
      <Button
        size="small"
        data-testid="file-sync"
        onClick={(event) => setAnchor(event.currentTarget)}
        startIcon={<FileSyncIcon state={state} />}
        sx={{
          textTransform: "none",
          fontWeight: 600,
          fontSize: "0.78rem",
          borderRadius: 5,
          px: 1.25,
          whiteSpace: "nowrap",
          color: state === "failed" ? "error.main" : state === "off" ? "text.secondary" : "secondary.main",
          border: "1px solid",
          borderColor: state === "failed" ? "error.main" : "divider",
        }}
      >
        {label}
      </Button>
      <Menu
        anchorEl={anchor}
        open={!!anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{ paper: { sx: { width: 320, p: 2 } } }}
      >
        <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1.5 }}>
          <Box sx={{ flex: 1 }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
              Keep a copy in my account
            </Typography>
            <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5, lineHeight: 1.45 }}>
              Every save also updates an encrypted page in your account, so you can open it on your other devices.
              The file here stays the original.
            </Typography>
          </Box>
          <Switch
            checked={!!entry.upload}
            color="secondary"
            onChange={(_, on) => onChange(on)}
            slotProps={{ input: { "aria-label": "Keep a copy in my account" } }}
          />
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mt: 1.25 }}>
          <Typography variant="caption" color="text.secondary" sx={{ flex: 1, lineHeight: 1.45 }}>
            <Box component="span" sx={{ fontWeight: 700, color: "text.primary" }}>
              For all my files
            </Box>
            <br />
            Every file on your list and every file you open later.
          </Typography>
          <Switch
            size="small"
            checked={all}
            color="secondary"
            onChange={(_, on) => {
              setSyncAllFiles(on);
              onChange(on);
            }}
            slotProps={{ input: { "aria-label": "Keep every file in my account" } }}
          />
        </Box>
        {entry.upload && (
          <>
            <Divider sx={{ my: 1.5 }} />
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 1,
                color: state === "failed" ? "error.main" : "text.secondary",
              }}
            >
              <FileSyncIcon state={state} />
              <Typography variant="caption" sx={{ flex: 1, fontWeight: 600 }}>
                {state === "synced" && at ? `Last synced at ${time(at)}` : detail}
              </Typography>
              {state === "failed" && (
                <Button size="small" color="secondary" onClick={onRetry}>
                  Try again
                </Button>
              )}
              {state !== "failed" && onOpenPage && (
                <Button
                  size="small"
                  color="secondary"
                  onClick={() => {
                    setAnchor(null);
                    onOpenPage();
                  }}
                >
                  Open the copy
                </Button>
              )}
            </Box>
          </>
        )}
      </Menu>
    </>
  );
}
